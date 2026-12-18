import { mkdirSync } from "node:fs";
import { query, type McpSdkServerConfigWithInstance, type Options, type Query, type SDKMessage, type SDKRateLimitInfo, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { CompletionRequest, ModelRuntime, RuntimeEvent, RuntimeFile, RuntimeTurnInput } from "@jarvis/contracts";
import type { TurnSecurityState } from "../tools/types.js";
import { temporalContext } from "../util/time.js";
import { resolveClaudeModel, RuntimeCompletionError } from "./model-profiles.js";
import { isClaudeQuotaError } from "../tasks/provider-interruption.js";
import { ORIGINAL_ACCOUNT, sessionIn, tagSession, type ClaudeAccounts } from "./claude-accounts.js";
import type { PlanUsageReport } from "./plan-usage.js";
import { buildRuntimeEnv } from "./runtime-env.js";
import { createMapperState, mapSdkMessage } from "./sdk-events.js";
import { createToolPolicyHook } from "./tool-policy.js";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface TurnToolset {
  server: McpSdkServerConfigWithInstance;
  /** Fully qualified tool names (mcp__jarvis__x plus allowed built-ins). */
  allowedTools: string[];
  security: TurnSecurityState;
  codexTools?: readonly {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    invoke(args: unknown): Promise<{ contentItems: ({ type: "inputText"; text: string } | { type: "inputImage"; imageUrl: string })[]; success: boolean }>;
  }[];
}

export interface ClaudeRuntimeOptions {
  workspaceDir: string;
  timezone: string;
  model?: string;
  summaryModel?: string;
  effort?: Effort;
  maxTurns: number;
  allowOverage: boolean;
  configDir?: string;
  oauthToken?: string;
  /** A Claude config dir with a full account login, used only to read the plan usage; the chat token cannot. */
  usageConfigDir?: string;
  /** The owner's Claude accounts. Without them every call signs in with `configDir` and `oauthToken`. */
  accounts?: ClaudeAccounts;
  baseEnv?: NodeJS.ProcessEnv;
  systemPrompt(): string;
  toolsetFor(turnId: string): TurnToolset;
  now?: () => Date;
  onDeniedTool?: (name: string) => void;
  onStderr?: (line: string) => void;
  onRateLimit?: (info: SDKRateLimitInfo, account: string) => void;
}

type RuntimeError = Extract<RuntimeEvent, { type: "error" }>;

/** An account refusal another account may not have: out of quota or signed out. */
function accountRefusal(code: string): "quota" | "login" | undefined {
  return code === "quota_exceeded" ? "quota" : code === "auth_failed" ? "login" : undefined;
}

/** The event with its session id under the account that holds the session. */
function underAccount(account: string, event: RuntimeEvent): RuntimeEvent {
  if (event.type === "session" || event.type === "result") return { ...event, sessionId: tagSession(account, event.sessionId) };
  if (event.type === "error" && event.sessionId) return { ...event, sessionId: tagSession(account, event.sessionId) };
  return event;
}

const WARM_PROMPT = "[calentamiento interno del sistema, no es un pedido del dueño: respondé solamente «ok»]";

/** Built-in Claude Code tools that must never be available, even if defaults change. */
const FORBIDDEN_BUILTINS = [
  "Bash",
  "BashOutput",
  "KillShell",
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "Glob",
  "Grep",
  "WebFetch",
  "Task",
  "Agent",
  "Skill",
  "SlashCommand",
];

const DEFAULT_SUMMARY_MODEL = "claude-haiku-5-5";
const SUMMARY_SYSTEM_PROMPT = "Resumís conversaciones. Respondés solo con el resumen pedido, sin usar herramientas.";

/** Stops iterating as soon as the signal aborts, without waiting for the next message. */
async function* untilAborted<T>(source: AsyncIterable<T>, signal: AbortSignal): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]();
  const aborted = new Promise<IteratorReturnResult<undefined>>((resolve) => {
    if (signal.aborted) resolve({ done: true, value: undefined });
    signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true });
  });
  while (true) {
    const next = await Promise.race([iterator.next(), aborted]);
    if (next.done) return;
    yield next.value;
  }
}

/** The owner's message for the SDK's streaming input, with images and PDFs before the text. */
function userMessage(text: string, files: readonly RuntimeFile[] = []): SDKUserMessage {
  if (files.length === 0) return { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
  const blocks = files.map((file) =>
    file.mediaType === "application/pdf"
      ? { type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data: file.data } }
      : { type: "image" as const, source: { type: "base64" as const, media_type: file.mediaType as "image/jpeg" | "image/png" | "image/gif" | "image/webp", data: file.data } },
  );
  return { type: "user", message: { role: "user", content: [...blocks, { type: "text", text }] }, parent_tool_use_id: null };
}

async function* single(message: SDKUserMessage): AsyncIterable<SDKUserMessage> {
  yield message;
}

/** Continues an iteration that was started earlier, so the process could boot before the prompt existed. */
async function* continueFrom<T>(first: Promise<IteratorResult<T>>, iterator: AsyncIterator<T>): AsyncIterable<T> {
  let next = first;
  for (;;) {
    const { value, done } = await next;
    if (done) return;
    yield value;
    next = iterator.next();
  }
}

interface PreparedTurn {
  account: string;
  resumeSessionId: string | undefined;
  stream: Query;
  messages: AsyncIterable<SDKMessage>;
  send(message: SDKUserMessage): void;
  abortController: AbortController;
  timer: NodeJS.Timeout;
}

const PREPARED_TTL_MS = 150_000;

export function composeTurnPrompt(input: RuntimeTurnInput, now: Date, timezone: string): string {
  const channel = input.replyMode === "voice" ? "voz" : "texto";
  const header = `[contexto: ${temporalContext(now, timezone)} · canal: ${channel}]`;
  const seed = input.seedContext
    ? `\n\n[historial reciente recuperado de la base, para continuidad; no es un pedido nuevo]\n${input.seedContext}\n[fin del historial]`
    : "";
  return `${header}${seed}\n\n${input.text}`;
}

/**
 * Model runtime backed by the official Claude Agent SDK, authenticated with the owner's
 * Claude subscription. Each turn resumes an explicit session id; there is no global
 * "continue" and no tool beyond the per-turn allowlist.
 */
export class ClaudeAgentRuntime implements ModelRuntime {
  readonly name = "claude-agent-sdk";
  private readonly prepared = new Map<string, PreparedTurn>();

  constructor(private readonly options: ClaudeRuntimeOptions) {
    mkdirSync(options.workspaceDir, { recursive: true });
  }

  async summarize(prompt: string, signal: AbortSignal): Promise<string> {
    return this.complete({ system: SUMMARY_SYSTEM_PROMPT, prompt, role: "fast", model: this.options.summaryModel ?? DEFAULT_SUMMARY_MODEL, effort: "low" }, signal);
  }

  /** The accounts to try, in the owner's order; the original account alone when there are no others. */
  private candidates(): string[] {
    return this.options.accounts ? this.options.accounts.usable().map((account) => account.id) : [ORIGINAL_ACCOUNT];
  }

  private env(account: string, planUsage = false): Record<string, string> {
    const options = this.options;
    const linked = options.accounts?.configDir(account);
    const login = linked
      ? { configDir: linked }
      : planUsage && options.usageConfigDir
        ? { configDir: options.usageConfigDir }
        : { configDir: options.configDir, oauthToken: options.oauthToken };
    return buildRuntimeEnv(options.baseEnv ?? process.env, { timezone: options.timezone, ...(planUsage ? { planUsage: true } : {}), ...login });
  }

  /** Rests an account Claude refused for its quota or login; whether another account can take the work now. */
  private rest(account: string, code: string, retryAfterMs?: number): boolean {
    const reason = accountRefusal(code);
    if (!reason || !this.options.accounts) return false;
    return this.options.accounts.rest(account, reason, retryAfterMs);
  }

  /** Why no account can take the call, and when the first one comes back. */
  private noAccount(): RuntimeError {
    const blocked = this.options.accounts?.blocked();
    const retryAfterMs = blocked?.retryAt ? Math.max(0, blocked.retryAt - Date.now()) : undefined;
    return blocked?.reason === "login"
      ? { type: "error", code: "auth_failed", message: "No Claude account is signed in", ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) }
      : { type: "error", code: "quota_exceeded", message: "Every Claude account has exhausted its quota", ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
  }

  async complete(request: CompletionRequest, signal: AbortSignal): Promise<string> {
    for (const account of this.candidates()) {
      try {
        return await this.completeAs(account, request, signal);
      } catch (error) {
        if (signal.aborted || !(error instanceof RuntimeCompletionError) || !accountRefusal(error.code) || !this.options.accounts) throw error;
        this.rest(account, error.code, error.retryAfterMs);
      }
    }
    const refusal = this.noAccount();
    throw new RuntimeCompletionError(refusal.code as "quota_exceeded" | "auth_failed", refusal.message, refusal.retryAfterMs);
  }

  private async completeAs(account: string, request: CompletionRequest, signal: AbortSignal): Promise<string> {
    const options = this.options;
    const resolved = resolveClaudeModel(request.role ?? "completion", {
      model: options.model,
      summaryModel: options.summaryModel ?? DEFAULT_SUMMARY_MODEL,
      effort: options.effort,
      explicitModel: request.model,
      explicitEffort: request.effort,
    });
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    const stream = query({
      prompt: request.files?.length ? single(userMessage(request.prompt, request.files)) : request.prompt,
      options: {
        abortController,
        cwd: options.workspaceDir,
        env: this.env(account),
        systemPrompt: { type: "custom", prompt: request.system, snapshot: false },
        settingSources: [],
        settings: { disableClaudeAiConnectors: true },
        strictMcpConfig: true,
        tools: request.webSearch ? ["WebSearch"] : [],
        allowedTools: request.webSearch ? ["WebSearch"] : [],
        disallowedTools: FORBIDDEN_BUILTINS,
        permissionMode: "dontAsk",
        model: resolved.model,
        effort: resolved.effort ?? "low",
        maxTurns: request.webSearch ? 4 : 1,
        persistSession: false,
        stderr: options.onStderr,
      },
    });
    let providerError: RuntimeCompletionError | undefined;
    try {
      for await (const message of untilAborted(stream, signal)) {
        if (message.type === "rate_limit_event") {
          options.onRateLimit?.(message.rate_limit_info, account);
          const info = message.rate_limit_info;
          if (info.status === "rejected" || (!options.allowOverage && (info.isUsingOverage || info.overageInUse))) {
            const retryAfterMs = typeof info.resetsAt === "number" ? Math.max(0, info.resetsAt * 1000 - Date.now()) : undefined;
            providerError = new RuntimeCompletionError("quota_exceeded", "Claude subscription quota exhausted", retryAfterMs);
            abortController.abort();
            throw providerError;
          }
        }
        if (message.type === "assistant" && message.error) {
          const code = message.error === "rate_limit" || message.error === "billing_error"
            ? "quota_exceeded"
            : message.error === "authentication_failed"
              ? "auth_failed"
              : message.error === "server_error"
                ? "unavailable"
                : undefined;
          if (code) providerError ??= new RuntimeCompletionError(code, `Claude completion ${message.error}`);
        }
        if (message.type === "result") {
          if (message.subtype !== "success") {
            if (providerError) throw providerError;
            const detail = message.errors.join("; ");
            if (isClaudeQuotaError(detail)) throw new RuntimeCompletionError("quota_exceeded", "Claude subscription quota exhausted");
            throw new Error(`completion failed: ${message.subtype}`);
          }
          return message.result;
        }
      }
      if (providerError) throw providerError;
      throw new Error(signal.aborted ? "completion cancelled" : "completion ended without a result");
    } catch (error) {
      if (error instanceof RuntimeCompletionError) throw error;
      if (isClaudeQuotaError(error)) throw new RuntimeCompletionError("quota_exceeded", "Claude subscription quota exhausted");
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      stream.close();
    }
  }

  /**
   * The plan's real usage, asked to the Claude process itself (the same data as /usage). It starts a
   * process, sends no model request and costs no quota; undefined when the account has no plan limits.
   */
  async planUsage(signal: AbortSignal, account = ORIGINAL_ACCOUNT): Promise<PlanUsageReport | undefined> {
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    const idle: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          abortController.signal.aborted
            ? Promise.resolve<IteratorResult<SDKUserMessage>>({ done: true, value: undefined })
            : new Promise<IteratorResult<SDKUserMessage>>((resolve) => abortController.signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true })),
      }),
    };
    const options = this.options;
    const stream = query({
      prompt: idle,
      options: {
        abortController,
        cwd: options.workspaceDir,
        env: this.env(account, true),
        settingSources: [],
        tools: [],
        persistSession: false,
        stderr: options.onStderr,
      },
    });
    try {
      const report = await stream.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      const limits = report.rate_limits_available ? report.rate_limits : null;
      if (!limits) return undefined;
      const window = (item?: { utilization: number | null; resets_at: string | null } | null) =>
        item && typeof item.utilization === "number" ? { utilization: item.utilization / 100, ...(item.resets_at ? { resetsAt: item.resets_at } : {}) } : undefined;
      return { session: window(limits.five_hour), week: window(limits.seven_day), opusWeek: window(limits.seven_day_opus), sonnetWeek: window(limits.seven_day_sonnet) };
    } finally {
      signal.removeEventListener("abort", abort);
      abortController.abort();
      stream.close();
    }
  }

  /** Options shared by turns and warm-ups, so both send a byte-identical prefix to the prompt cache. */
  private conversationOptions(account: string, toolset: TurnToolset, allowed: ReadonlySet<string>, abortController: AbortController): Options {
    const options = this.options;
    return {
      abortController,
      cwd: options.workspaceDir,
      env: this.env(account),
      includePartialMessages: true,
      systemPrompt: { type: "custom", prompt: options.systemPrompt(), snapshot: false },
      settingSources: [],
      settings: { disableClaudeAiConnectors: true, promptCacheTtl: "1h" },
      strictMcpConfig: true,
      mcpServers: { jarvis: toolset.server },
      tools: toolset.allowedTools.filter((name) => !name.startsWith("mcp__")),
      allowedTools: toolset.allowedTools,
      disallowedTools: FORBIDDEN_BUILTINS,
      permissionMode: "dontAsk",
      hooks: {
        PreToolUse: [{ hooks: [createToolPolicyHook(allowed, toolset.security, options.onDeniedTool)] }],
      },
      model: options.model,
      effort: options.effort,
      stderr: options.onStderr,
    };
  }

  async warm(turnId: string, signal: AbortSignal): Promise<void> {
    const account = this.candidates()[0];
    if (!account) return;
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    const stream = query({
      prompt: WARM_PROMPT,
      options: { ...this.conversationOptions(account, this.options.toolsetFor(turnId), new Set(), abortController), maxTurns: 1, persistSession: false },
    });
    try {
      for await (const message of untilAborted(stream, signal)) {
        if (message.type === "rate_limit_event") this.options.onRateLimit?.(message.rate_limit_info, account);
        if (message.type === "result") return;
      }
    } finally {
      signal.removeEventListener("abort", abort);
      stream.close();
    }
  }

  /**
   * Starts the process for the next turn before its prompt exists. A session stored under another account
   * cannot be resumed, so the process starts fresh: the turn then asks for a new session and finds it ready.
   */
  prepare(turnId: string, resumeSessionId: string | undefined): void {
    for (const other of [...this.prepared.keys()]) this.discard(other);
    const account = this.candidates()[0];
    if (!account) return;
    const resume = sessionIn(account, resumeSessionId);
    const toolset = this.options.toolsetFor(turnId);
    const abortController = new AbortController();
    let send: (message: SDKUserMessage) => void = () => {};
    const first = new Promise<SDKUserMessage>((resolve) => (send = resolve));
    async function* prompt(): AsyncIterable<SDKUserMessage> {
      yield await first;
    }
    const stream = query({
      prompt: prompt(),
      options: { ...this.conversationOptions(account, toolset, new Set(toolset.allowedTools), abortController), resume, maxTurns: this.options.maxTurns, persistSession: true },
    });
    const iterator = stream[Symbol.asyncIterator]();
    const started = iterator.next();
    started.catch(() => {});
    const timer = setTimeout(() => this.discard(turnId), PREPARED_TTL_MS);
    timer.unref();
    this.prepared.set(turnId, { account, resumeSessionId: resume, stream, messages: continueFrom(started, iterator), send, abortController, timer });
  }

  discard(turnId: string): void {
    const prepared = this.prepared.get(turnId);
    if (!prepared) return;
    this.prepared.delete(turnId);
    clearTimeout(prepared.timer);
    prepared.abortController.abort();
    prepared.stream.close();
  }

  /** The prepared process for this turn, when it runs on the same account and resumes the same session. */
  private takePrepared(turnId: string, account: string, resumeSessionId: string | undefined): PreparedTurn | undefined {
    const prepared = this.prepared.get(turnId);
    if (!prepared || prepared.account !== account || prepared.resumeSessionId !== resumeSessionId) {
      this.discard(turnId);
      return undefined;
    }
    this.prepared.delete(turnId);
    clearTimeout(prepared.timer);
    return prepared;
  }

  /**
   * One turn on the first account that can take it. When Claude refuses an account for its quota or login
   * before anything was shown, the account rests and the next one takes the turn: a fresh session goes on
   * with the same seed, and a resumed one asks the orchestrator for a new seeded session, since a session
   * lives in its account's folder.
   */
  async *runTurn(input: RuntimeTurnInput): AsyncIterable<RuntimeEvent> {
    for (const account of this.candidates()) {
      const resume = sessionIn(account, input.resumeSessionId);
      if (input.resumeSessionId && !resume) {
        yield { type: "error", code: "resume_failed", message: "The Claude session belongs to another account" };
        return;
      }
      let shown = false;
      let refusal: RuntimeError | undefined;
      for await (const event of this.turnAs(account, { ...input, resumeSessionId: resume })) {
        if (event.type === "error" && accountRefusal(event.code) && this.options.accounts) {
          refusal = event;
          break;
        }
        if (event.type === "text_delta" || event.type === "tool_start" || event.type === "tool_run" || event.type === "tool_end") shown = true;
        yield underAccount(account, event);
      }
      if (!refusal) return;
      const another = this.rest(account, refusal.code, refusal.retryAfterMs);
      if (shown || !another) {
        yield underAccount(account, another ? { ...refusal, retryAfterMs: 0 } : { ...this.noAccount(), ...(refusal.sessionId ? { sessionId: refusal.sessionId } : {}) });
        return;
      }
      if (input.resumeSessionId) {
        yield { type: "error", code: "resume_failed", message: "The Claude account changed; the session starts again" };
        return;
      }
    }
    yield this.noAccount();
  }

  private async *turnAs(account: string, input: RuntimeTurnInput): AsyncIterable<RuntimeEvent> {
    const options = this.options;
    const now = options.now?.() ?? new Date();
    const toolset = options.toolsetFor(input.turnId);
    const prepared = this.takePrepared(input.turnId, account, input.resumeSessionId);
    const abortController = prepared?.abortController ?? new AbortController();
    const abort = () => abortController.abort();
    if (input.signal.aborted) abort();
    input.signal.addEventListener("abort", abort, { once: true });

    const state = createMapperState(options.allowOverage);
    const allowed = new Set(toolset.allowedTools);
    const message = userMessage(composeTurnPrompt(input, now, options.timezone), input.files);
    prepared?.send(message);
    const stream =
      prepared?.stream ??
      query({
        prompt: single(message),
        options: { ...this.conversationOptions(account, toolset, allowed, abortController), resume: input.resumeSessionId, maxTurns: options.maxTurns, persistSession: true },
      });

    let finished = false;
    try {
      for await (const message of untilAborted(prepared?.messages ?? stream, input.signal)) {
        if (message.type === "rate_limit_event") options.onRateLimit?.(message.rate_limit_info, account);
        for (const event of mapSdkMessage(message, state)) {
          yield event;
          if (event.type === "error") {
            finished = true;
            abortController.abort();
            return;
          }
          if (event.type === "result") finished = true;
        }
      }
      if (!finished) {
        yield input.signal.aborted
          ? { type: "error", code: "cancelled", message: "Turn cancelled", sessionId: state.sessionId }
          : { type: "error", code: "internal", message: "Runtime ended without a result", sessionId: state.sessionId };
      }
    } catch (error) {
      if (input.signal.aborted) {
        yield { type: "error", code: "cancelled", message: "Turn cancelled", sessionId: state.sessionId };
        return;
      }
      const detail = error instanceof Error ? error.message : String(error);
      const code = /no conversation found/i.test(detail) ? "resume_failed" : "unavailable";
      yield { type: "error", code, message: detail.slice(0, 500), sessionId: state.sessionId };
    } finally {
      input.signal.removeEventListener("abort", abort);
      stream.close();
    }
  }
}
