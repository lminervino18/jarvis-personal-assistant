import { mkdirSync } from "node:fs";
import { query, type McpSdkServerConfigWithInstance, type Options, type Query, type SDKMessage, type SDKRateLimitInfo, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { CompletionRequest, ModelRuntime, RuntimeEvent, RuntimeFile, RuntimeTurnInput } from "@jarvis/contracts";
import type { TurnSecurityState } from "../tools/types.js";
import { temporalContext } from "../util/time.js";
import { resolveClaudeModel, RuntimeCompletionError } from "./model-profiles.js";
import { isClaudeQuotaError } from "../tasks/provider-interruption.js";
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
  baseEnv?: NodeJS.ProcessEnv;
  systemPrompt(): string;
  toolsetFor(turnId: string): TurnToolset;
  now?: () => Date;
  onDeniedTool?: (name: string) => void;
  onStderr?: (line: string) => void;
  onRateLimit?: (info: SDKRateLimitInfo) => void;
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

  async complete(request: CompletionRequest, signal: AbortSignal): Promise<string> {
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
        env: buildRuntimeEnv(options.baseEnv ?? process.env, {
          timezone: options.timezone,
          configDir: options.configDir,
          oauthToken: options.oauthToken,
        }),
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
          options.onRateLimit?.(message.rate_limit_info);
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
  async planUsage(signal: AbortSignal): Promise<PlanUsageReport | undefined> {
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
        env: buildRuntimeEnv(options.baseEnv ?? process.env, { timezone: options.timezone, planUsage: true, ...(options.usageConfigDir ? { configDir: options.usageConfigDir } : { configDir: options.configDir, oauthToken: options.oauthToken }) }),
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
  private conversationOptions(toolset: TurnToolset, allowed: ReadonlySet<string>, abortController: AbortController): Options {
    const options = this.options;
    return {
      abortController,
      cwd: options.workspaceDir,
      env: buildRuntimeEnv(options.baseEnv ?? process.env, {
        timezone: options.timezone,
        configDir: options.configDir,
        oauthToken: options.oauthToken,
      }),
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
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    const stream = query({
      prompt: WARM_PROMPT,
      options: { ...this.conversationOptions(this.options.toolsetFor(turnId), new Set(), abortController), maxTurns: 1, persistSession: false },
    });
    try {
      for await (const message of untilAborted(stream, signal)) {
        if (message.type === "rate_limit_event") this.options.onRateLimit?.(message.rate_limit_info);
        if (message.type === "result") return;
      }
    } finally {
      signal.removeEventListener("abort", abort);
      stream.close();
    }
  }

  prepare(turnId: string, resumeSessionId: string | undefined): void {
    for (const other of [...this.prepared.keys()]) this.discard(other);
    const toolset = this.options.toolsetFor(turnId);
    const abortController = new AbortController();
    let send: (message: SDKUserMessage) => void = () => {};
    const first = new Promise<SDKUserMessage>((resolve) => (send = resolve));
    async function* prompt(): AsyncIterable<SDKUserMessage> {
      yield await first;
    }
    const stream = query({
      prompt: prompt(),
      options: { ...this.conversationOptions(toolset, new Set(toolset.allowedTools), abortController), resume: resumeSessionId, maxTurns: this.options.maxTurns, persistSession: true },
    });
    const iterator = stream[Symbol.asyncIterator]();
    const started = iterator.next();
    started.catch(() => {});
    const timer = setTimeout(() => this.discard(turnId), PREPARED_TTL_MS);
    timer.unref();
    this.prepared.set(turnId, { resumeSessionId, stream, messages: continueFrom(started, iterator), send, abortController, timer });
  }

  discard(turnId: string): void {
    const prepared = this.prepared.get(turnId);
    if (!prepared) return;
    this.prepared.delete(turnId);
    clearTimeout(prepared.timer);
    prepared.abortController.abort();
    prepared.stream.close();
  }

  /** The prepared process for this turn, when it resumes the same session the turn needs. */
  private takePrepared(turnId: string, resumeSessionId: string | undefined): PreparedTurn | undefined {
    const prepared = this.prepared.get(turnId);
    if (!prepared || prepared.resumeSessionId !== resumeSessionId) {
      this.discard(turnId);
      return undefined;
    }
    this.prepared.delete(turnId);
    clearTimeout(prepared.timer);
    return prepared;
  }

  async *runTurn(input: RuntimeTurnInput): AsyncIterable<RuntimeEvent> {
    const options = this.options;
    const now = options.now?.() ?? new Date();
    const toolset = options.toolsetFor(input.turnId);
    const prepared = this.takePrepared(input.turnId, input.resumeSessionId);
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
        options: { ...this.conversationOptions(toolset, allowed, abortController), resume: input.resumeSessionId, maxTurns: options.maxTurns, persistSession: true },
      });

    let finished = false;
    try {
      for await (const message of untilAborted(prepared?.messages ?? stream, input.signal)) {
        if (message.type === "rate_limit_event") options.onRateLimit?.(message.rate_limit_info);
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
