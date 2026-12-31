import { query, type Options, type SDKMessage, type SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { accountEnv, ORIGINAL_ACCOUNT, sessionIn, tagSession, type ClaudeAccounts } from "../runtime/claude-accounts.js";
import type { Effort } from "../runtime/claude-runtime.js";
import { createAgentPolicyHook, OUTPUT_TOOL } from "./agent-policy.js";
import type { AgentBackend, AgentErrorCode, AgentRole, AgentRunRequest, AgentRunResult } from "./agent-backend.js";
import { handoff } from "./agent-provider-router.js";
import { isClaudeQuotaError } from "./provider-interruption.js";
import { RESEARCH_TIMEOUT_MS, RESEARCH_TURNS, RESEARCHER, RESEARCHER_PROMPT } from "./research.js";
import { jsonSchemaOf } from "./schemas.js";

export interface ClaudeAgentConfig {
  models: Record<AgentRole, string>;
  subagentModel: string;
  effort: Record<AgentRole, Effort>;
  maxTurns: Record<AgentRole, number>;
  timeoutMs: number;
  /** Model families agents may use, e.g. ["sonnet", "haiku"]. Anything else stops the task. */
  allowedFamilies: readonly string[];
  allowedDomains: readonly string[];
  /** Where the browser keeps the owner's saved sessions and login requests; agents read and write it through `jbrowse`. */
  browserDir?: string;
  /** Without a working sandbox, agents can still run with file tools only. */
  bash: boolean;
  sandboxRequired: boolean;
  weakerNestedSandbox: boolean;
  configDir?: string;
  /** Long-lived subscription token from `claude setup-token`. Without it, the local Claude Code login is used. */
  oauthToken?: string;
  /** The owner's Claude accounts; without them every session uses `configDir` and `oauthToken`. */
  accounts?: ClaudeAccounts;
  baseEnv?: NodeJS.ProcessEnv;
  onDenied?(role: AgentRole, tool: string, reason: string): void;
  onStderr?(line: string): void;
}

const ROLE_TOOLS: Record<AgentRole, string[]> = {
  planner: ["Read", "Glob", "Grep", "WebSearch", "WebFetch"],
  executor: ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "Agent", "TodoWrite", "WebSearch", "WebFetch"],
  reviewer: ["Read", "Glob", "Grep", "Bash", "TodoWrite"],
};

/** Build tools that phone home keep their settings in the home folder, which an agent cannot write: their builds failed (Astro, 2026-12-26). */
const NO_TELEMETRY = { DO_NOT_TRACK: "1", ASTRO_TELEMETRY_DISABLED: "1", NEXT_TELEMETRY_DISABLED: "1", NUXT_TELEMETRY_DISABLED: "1" };
const INHERITED_ENV = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];

const ERROR_CODES: Record<string, AgentErrorCode> = {
  authentication_failed: "auth",
  oauth_org_not_allowed: "auth",
  account_on_hold: "auth",
  verification_required: "auth",
  billing_error: "usage_limit",
  rate_limit: "usage_limit",
  overloaded: "unavailable",
  server_error: "unavailable",
};

type PlanUsage = NonNullable<AgentRunResult["plan"]>;
type PlanWindows = Record<string, { utilization?: unknown; resetsAt?: unknown } | null>;

/**
 * The most used plan window in a rate-limit event. Uses the documented fields and, when the
 * CLI sends it, the per-window detail (`unifiedWindows`, not part of the public types), so
 * losing that detail in a future release only falls back to the documented warning levels.
 */
export function planUsage(info: SDKRateLimitInfo): PlanUsage | undefined {
  const toMs = (seconds: unknown) => (typeof seconds === "number" ? seconds * 1000 : undefined);
  const candidates: PlanUsage[] = [];
  const documented = info.utilization ?? info.surpassedThreshold;
  if (documented !== undefined) candidates.push({ utilization: Math.max(documented, info.surpassedThreshold ?? 0), resetsAt: toMs(info.resetsAt) });
  const windows = (info as { unifiedWindows?: PlanWindows }).unifiedWindows ?? {};
  for (const window of Object.values(windows)) {
    if (typeof window?.utilization === "number") candidates.push({ utilization: window.utilization, resetsAt: toMs(window.resetsAt) });
  }
  return candidates.reduce<PlanUsage | undefined>((best, candidate) => (!best || candidate.utilization > best.utilization ? candidate : best), undefined);
}

const INTERRUPT_GRACE_MS = 10_000;

type StopReason = "timeout" | "cancelled";

const STOP_ERRORS: Record<StopReason, { code: AgentErrorCode; message: string }> = {
  timeout: { code: "timeout", message: "La sesión superó el tiempo máximo" },
  cancelled: { code: "cancelled", message: "Sesión cancelada" },
};

/**
 * The environment a Claude Code process gets: a few inherited variables, no autoupdates, and the subscription token.
 * `scrubSubprocesses` keeps that token out of the commands the agent runs; Claude Code then also confines them to the
 * session's folder whatever the sandbox and permission options say, and leaves the manifests at its root (`package.json`,
 * lockfiles) read-only, so a project could not declare its dependencies. Construir turns it off to run unconfined, and
 * delegated tasks do too (owner's decision, 2026-12-26): they keep their own sandbox and network list.
 */
export function agentEnvironment(config: Pick<ClaudeAgentConfig, "baseEnv" | "subagentModel" | "configDir" | "oauthToken">, scrubSubprocesses = true): Record<string, string> {
  const base = config.baseEnv ?? process.env;
  const env: Record<string, string> = {};
  for (const key of INHERITED_ENV) {
    const value = base[key];
    if (value) env[key] = value;
  }
  env.DISABLE_AUTOUPDATER = "1";
  Object.assign(env, NO_TELEMETRY);
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  if (scrubSubprocesses) env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = "1";
  env.CLAUDE_CODE_SUBAGENT_MODEL = config.subagentModel;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "jarvis-agent-runner/0.1.0";
  if (config.configDir) env.CLAUDE_CONFIG_DIR = config.configDir;
  if (config.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = config.oauthToken;
  return env;
}

const EXPLORER_PROMPT =
  "Explorás código y archivos en modo solo lectura y devolvés un resumen preciso con rutas y líneas. No modificás nada y no inventás contenido.";

/**
 * Agent backend on the Claude Agent SDK. Every role runs with an explicit model, a fixed
 * tool list, a path policy for file tools and the Bash sandbox; nothing inherits defaults
 * from the machine's Claude Code settings.
 */
export class ClaudeAgentBackend implements AgentBackend {
  readonly name = "claude-agent-sdk";
  readonly runsCommands: boolean;

  constructor(private readonly config: ClaudeAgentConfig) {
    this.runsCommands = config.bash;
    for (const model of [...Object.values(config.models), config.subagentModel]) {
      if (!this.isAllowedModel(model)) throw new Error(`model ${model} is not allowed for agents`);
    }
  }

  isAllowedModel(model: string): boolean {
    const lower = model.toLowerCase();
    return this.config.allowedFamilies.some((family) => lower === family || lower.includes(`-${family}-`) || lower.startsWith(`${family}-`));
  }

  /**
   * Runs the session on the first Claude account that can. An account Claude refuses for its quota or login
   * rests, and the next one takes over from the verified Git state, as a session lives in its account's folder.
   */
  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const accounts = this.config.accounts;
    const candidates = accounts ? accounts.usable().map((account) => account.id) : [ORIGINAL_ACCOUNT];
    let spent = { costUsd: 0, turns: 0 };
    let refused: AgentRunResult | undefined;
    for (const [index, account] of candidates.entries()) {
      const resume = sessionIn(account, request.resumeSessionId);
      const takesOver = index > 0 || (request.resumeSessionId !== undefined && resume === undefined);
      const result = await this.runAs(account, { ...request, resumeSessionId: resume, ...(takesOver ? { prompt: handoff(request, "claude") } : {}) });
      spent = { costUsd: spent.costUsd + result.costUsd, turns: spent.turns + result.turns };
      const tagged = { ...result, ...spent, ...(result.sessionId ? { sessionId: tagSession(account, result.sessionId) } : {}) };
      const reason = result.error?.code === "usage_limit" ? "quota" : result.error?.code === "auth" ? "login" : undefined;
      if (!accounts || !reason || request.signal.aborted) return tagged;
      accounts.rest(account, reason, result.error?.retryAfterMs);
      refused = tagged;
    }
    const blocked = accounts?.blocked();
    const retryAfterMs = blocked?.retryAt ? Math.max(0, blocked.retryAt - Date.now()) : undefined;
    const error = refused?.error ?? { code: blocked?.reason === "quota" ? "usage_limit" : "auth", message: "Ninguna cuenta de Claude puede trabajar ahora" };
    return { ...(refused ?? { ...spent, models: [] }), error: { ...error, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) } };
  }

  private async runAs(account: string, request: AgentRunRequest): Promise<AgentRunResult> {
    const controller = new AbortController();
    const result: AgentRunResult = { costUsd: 0, turns: 0, models: [] };
    const stream = query({ prompt: request.prompt, options: this.options(account, request, controller) });
    let stopReason: StopReason | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const stop = (reason: StopReason) => {
      if (stopReason) return;
      stopReason = reason;
      stream.interrupt().catch(() => controller.abort());
      killTimer = setTimeout(() => controller.abort(), INTERRUPT_GRACE_MS);
    };
    const timer = setTimeout(() => stop("timeout"), request.research ? Math.max(this.config.timeoutMs, RESEARCH_TIMEOUT_MS) : this.config.timeoutMs);
    const cancel = () => stop("cancelled");
    if (request.signal.aborted) cancel();
    request.signal.addEventListener("abort", cancel, { once: true });

    try {
      for await (const message of stream) {
        this.absorb(message, result);
        if (result.error?.code === "usage_limit") break;
      }
    } catch (error) {
      if (!result.error && !stopReason) {
        const detail = error instanceof Error ? error.message : String(error);
        const code: AgentErrorCode = /no conversation found/i.test(detail)
          ? "resume_failed"
          : isClaudeQuotaError(error)
            ? "usage_limit"
            : /authentication_failed|not logged in|oauth.*expired/i.test(detail)
              ? "auth"
              : "unavailable";
        result.error = { code, message: detail.slice(0, 300) };
      }
    } finally {
      clearTimeout(timer);
      clearTimeout(killTimer);
      request.signal.removeEventListener("abort", cancel);
      stream.close();
    }
    if (stopReason && result.output === undefined) result.error = STOP_ERRORS[stopReason];
    const forbidden = result.models.filter((model) => !this.isAllowedModel(model));
    if (forbidden.length > 0) result.error = { code: "model_policy", message: `Se usó un modelo no permitido: ${forbidden.join(", ")}` };
    return result;
  }

  private options(account: string, request: AgentRunRequest, controller: AbortController): Options {
    const { config } = this;
    const { role, dirs } = request;
    const webReviewer = request.research === true && role === "reviewer" ? ["WebSearch", "WebFetch"] : [];
    const tools = [...ROLE_TOOLS[role], ...webReviewer].filter((tool) => config.bash || tool !== "Bash");
    const browser = config.browserDir && config.bash && role !== "planner" ? [config.browserDir] : [];
    const writable = role === "executor" ? [dirs.cwd] : role === "reviewer" ? [dirs.cwd] : [];
    const readable = [dirs.cwd, ...dirs.readable];
    const research = request.research === true && role === "executor";
    const maxTurns = request.research ? Math.max(config.maxTurns[role], RESEARCH_TURNS[role]) : config.maxTurns[role];
    const allowedDomains = [...config.allowedDomains];
    const hook = createAgentPolicyHook(
      {
        cwd: dirs.cwd,
        allowedTools: new Set(tools),
        readRoots: readable,
        writeRoots: role === "executor" ? [dirs.cwd] : [],
        forbiddenRoot: dirs.forbiddenRoot,
        subagents: new Set(role === "executor" ? (research ? ["explorer", RESEARCHER] : ["explorer"]) : []),
        isAllowedModel: (model) => this.isAllowedModel(model),
      },
      (tool, reason) => config.onDenied?.(role, tool, reason),
    );
    return {
      abortController: controller,
      cwd: dirs.cwd,
      additionalDirectories: dirs.readable,
      env: { ...accountEnv(agentEnvironment(config, false), config.accounts?.configDir(account)), JARVIS_TASK_ID: request.taskId, ...(config.browserDir ? { JARVIS_BROWSER_DIR: config.browserDir } : {}) },
      model: config.models[role],
      effort: config.effort[role],
      maxTurns,
      resume: request.resumeSessionId,
      persistSession: role !== "reviewer",
      systemPrompt: { type: "preset", preset: "claude_code" },
      settingSources: [],
      settings: { disableClaudeAiConnectors: true, availableModels: [...config.allowedFamilies] },
      strictMcpConfig: true,
      mcpServers: {},
      tools,
      allowedTools: [...tools, OUTPUT_TOOL],
      permissionMode: "dontAsk",
      agents:
        role === "executor"
          ? {
              explorer: { description: "Exploración de solo lectura del repositorio", prompt: EXPLORER_PROMPT, tools: ["Read", "Glob", "Grep"], model: config.subagentModel, maxTurns: 15 },
              ...(research
                ? {
                    [RESEARCHER]: {
                      description: "Investiga una fuente o una zona en la web, paginando y leyendo cada ficha, y guarda sus hallazgos con la URL de cada uno",
                      prompt: RESEARCHER_PROMPT,
                      tools: ["WebSearch", "WebFetch", "Read", "Write", "Glob", "Grep", ...(config.bash ? ["Bash"] : [])],
                      model: config.subagentModel,
                      maxTurns: 60,
                    },
                  }
                : {}),
            }
          : undefined,
      sandbox: {
        enabled: true,
        failIfUnavailable: config.sandboxRequired,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        enableWeakerNestedSandbox: config.weakerNestedSandbox,
        network: { allowedDomains },
        filesystem: { allowWrite: [...writable, ...browser], denyRead: [dirs.forbiddenRoot], allowRead: [...readable, ...browser] },
      },
      hooks: { PreToolUse: [{ hooks: [hook] }] },
      outputFormat: { type: "json_schema", schema: jsonSchemaOf(request.outputSchema) },
      stderr: config.onStderr,
    };
  }

  private absorb(message: SDKMessage, result: AgentRunResult): void {
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          result.sessionId = message.session_id;
          if (!result.models.includes(message.model)) result.models.push(message.model);
        }
        return;
      case "rate_limit_event": {
        const info = message.rate_limit_info;
        const plan = planUsage(info);
        if (plan && plan.utilization >= (result.plan?.utilization ?? 0)) result.plan = plan;
        if (info.status === "rejected" || info.isUsingOverage || info.overageInUse) {
          const retryAfterMs = info.resetsAt ? Math.max(0, info.resetsAt * 1000 - Date.now()) : undefined;
          result.error = { code: "usage_limit", message: "Se alcanzó el límite de uso o empezó a consumir excedente", retryAfterMs };
        }
        return;
      }
      case "assistant":
        if (message.error) result.error ??= { code: ERROR_CODES[message.error] ?? "internal", message: `Claude: ${message.error}` };
        return;
      case "result": {
        result.sessionId = message.session_id;
        result.costUsd = message.total_cost_usd;
        result.turns = message.num_turns;
        for (const model of Object.keys(message.modelUsage)) if (!result.models.includes(model)) result.models.push(model);
        if (message.subtype === "success") {
          if (message.structured_output === undefined) result.error ??= { code: "invalid_output", message: "La sesión no devolvió el informe estructurado" };
          else result.output = message.structured_output;
          return;
        }
        const detail = message.errors.join("; ").slice(0, 300);
        const code: AgentErrorCode =
          message.subtype === "error_max_budget_usd"
            ? "budget"
            : message.subtype === "error_max_turns"
              ? "max_turns"
              : message.subtype === "error_max_structured_output_retries"
                ? "invalid_output"
                : /no conversation found/i.test(detail)
                  ? "resume_failed"
                  : isClaudeQuotaError(detail)
                    ? "usage_limit"
                    : /authentication_failed|not logged in|oauth.*expired/i.test(detail)
                      ? "auth"
                      : "internal";
        result.error ??= { code, message: `${message.subtype}: ${detail}` };
        return;
      }
      default:
        return;
    }
  }
}
