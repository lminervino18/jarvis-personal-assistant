import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CompletionRequest, ModelRole, ModelRuntime, RuntimeEvent, RuntimeTurnInput, RuntimeUsage } from "@jarvis/contracts";
import type { TurnToolset } from "./claude-runtime.js";
import { startAntigravityMcpBridge, writeAntigravityWorkspaceConfig } from "./antigravity-mcp.js";
import {
  antigravityPoolsForFamily,
  CompletionAnswer,
  resolveAntigravityModel,
  RuntimeCompletionError,
  type AntigravityModelFamily,
  type AntigravityQuotaPool,
} from "./model-profiles.js";

const execFileAsync = promisify(execFile);

export interface AntigravityUsageWindow {
  pool: AntigravityQuotaPool;
  group: string;
  bucket: string;
  name: string;
  window: string;
  usedPercent: number;
  remainingFraction: number;
  resetsAt?: string;
}

export interface AntigravityPoolState {
  pool: AntigravityQuotaPool;
  name: string;
  available: boolean;
  retryAfterMs?: number;
  windows: AntigravityUsageWindow[];
}

export interface AntigravityModelInfo {
  id: string;
  label: string;
  pool: AntigravityQuotaPool;
}

export interface AntigravityAccountSnapshot {
  installed: boolean;
  connected: boolean;
  stale?: boolean;
  plan?: string | null;
  pools?: Partial<Record<AntigravityQuotaPool, AntigravityPoolState>>;
  windows?: AntigravityUsageWindow[];
  models?: AntigravityModelInfo[];
  checkedAt: string | null;
}

export function safeAntigravityEnv(): NodeJS.ProcessEnv {
  const overrideHome = process.env.ANTIGRAVITY_HOME;
  const allowed = overrideHome
    ? ["PATH", "USER", "LANG", "LC_ALL", "TMPDIR"]
    : [
        "PATH",
        "HOME",
        "USER",
        "LANG",
        "LC_ALL",
        "TMPDIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_RUNTIME_DIR",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_CACHE_HOME",
      ];
  const env = Object.fromEntries(allowed.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  if (overrideHome) env.HOME = overrideHome;
  return env;
}

export function classifyAntigravityFailure(detail: unknown): "quota_exceeded" | "auth_failed" | "resume_failed" | "unavailable" | "internal" {
  const text = (detail instanceof Error ? detail.message : typeof detail === "string" ? detail : JSON.stringify(detail ?? "")).toLowerCase();
  if (/quota|rate[_ .-]limit|usage[_ .-]limit|resource[_ .-]exhausted|429|limit reached|too many requests|exhausted/.test(text)) return "quota_exceeded";
  if (/authentication required|not logged in|unauthenticated|unauthorized|invalid credentials|login required|401|403/.test(text)) return "auth_failed";
  if (/conversation.*not found|unknown conversation|no conversation|resume/.test(text)) return "resume_failed";
  if (/timeout|timed out|unavailable|overload|connection|econnreset|etimedout|503|502|500|enoent/.test(text)) return "unavailable";
  return "internal";
}

function poolForGroup(groupName: string, bucketId: string): AntigravityQuotaPool {
  const combined = `${groupName} ${bucketId}`.toLowerCase();
  return combined.includes("claude") || combined.includes("3p") ? "claude" : "gemini";
}

function validResetIso(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed <= 86_400_000) return undefined;
  return new Date(parsed).toISOString();
}

/** Parses `agy usage --json` into pool-level availability and usage windows without inventing data. */
export function parseAntigravityUsage(raw: Record<string, unknown>, nowMs: number = Date.now()): {
  pools: Partial<Record<AntigravityQuotaPool, AntigravityPoolState>>;
  windows: AntigravityUsageWindow[];
} {
  const command = raw.command as Record<string, unknown> | undefined;
  const data = command?.data as Record<string, unknown> | undefined;
  const groups = Array.isArray(data?.groups) ? data.groups as Record<string, unknown>[] : [];
  const pools: Partial<Record<AntigravityQuotaPool, AntigravityPoolState>> = {};
  const windows: AntigravityUsageWindow[] = [];

  for (const group of groups) {
    const groupName = String(group.name ?? "");
    const buckets = Array.isArray(group.buckets) ? group.buckets as Record<string, unknown>[] : [];
    if (!buckets.length) continue;
    const firstId = String(buckets[0]?.id ?? "");
    const pool = poolForGroup(groupName, firstId);
    const poolWindows: AntigravityUsageWindow[] = [];
    for (const bucket of buckets) {
      const remaining = typeof bucket.remaining_fraction === "number" && Number.isFinite(bucket.remaining_fraction)
        ? Math.max(0, Math.min(1, bucket.remaining_fraction))
        : undefined;
      if (remaining === undefined) continue;
      const resetsAt = validResetIso(bucket.reset_time);
      const item: AntigravityUsageWindow = {
        pool,
        group: groupName || (pool === "claude" ? "Claude and GPT models" : "Gemini Models"),
        bucket: String(bucket.id ?? bucket.window ?? "quota"),
        name: String(bucket.name ?? bucket.window ?? "Quota"),
        window: String(bucket.window ?? ""),
        usedPercent: Math.max(0, Math.min(100, Math.round((1 - remaining) * 100))),
        remainingFraction: remaining,
        ...(resetsAt ? { resetsAt } : {}),
      };
      poolWindows.push(item);
      windows.push(item);
    }
    if (!poolWindows.length) continue;
    const exhausted = poolWindows.filter((item) => item.remainingFraction <= 0);
    const delays = exhausted
      .map((item) => (item.resetsAt ? Date.parse(item.resetsAt) - nowMs : undefined))
      .filter((delay): delay is number => typeof delay === "number" && delay > 0);
    pools[pool] = {
      pool,
      name: groupName || (pool === "claude" ? "Claude and GPT models" : "Gemini Models"),
      available: exhausted.length === 0,
      ...(delays.length ? { retryAfterMs: Math.min(...delays) } : {}),
      windows: poolWindows,
    };
  }
  return { pools, windows };
}

/** Parses `agy models` stdout lines (`<slug>   <Human Label>`). */
export function parseAntigravityModels(stdout: string): AntigravityModelInfo[] {
  const models: AntigravityModelInfo[] = [];
  for (const rawLine of stdout.split("\n")) {
    const clean = rawLine.replace(/\r/g, "").replace(/^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+.*$/, "").trim();
    if (!clean) continue;
    const match = clean.match(/^([a-z0-9][a-z0-9._-]{2,})\s+(.+)$/i);
    if (!match) continue;
    const id = match[1]!;
    const label = match[2]!.trim();
    if (!/^(?:gemini|claude)-/i.test(id)) continue;
    models.push({ id, label, pool: id.toLowerCase().startsWith("claude-") ? "claude" : "gemini" });
  }
  return models;
}

/** Reads live quota and available models from the official `agy` CLI without running model turns. */
export class AntigravityAccountMonitor {
  private cached?: { at: number; data: AntigravityAccountSnapshot };
  private binaryInstalled?: boolean;

  constructor(private readonly binary: string, private readonly now: () => number = Date.now) {}

  async isInstalled(): Promise<boolean> {
    if (this.binaryInstalled !== undefined) return this.binaryInstalled;
    try {
      await execFileAsync(this.binary, ["--version"], { env: safeAntigravityEnv(), timeout: 5_000, maxBuffer: 64_000 });
      this.binaryInstalled = true;
    } catch {
      this.binaryInstalled = false;
    }
    return this.binaryInstalled;
  }

  async read(force = false): Promise<AntigravityAccountSnapshot> {
    if (!force && this.cached && this.now() - this.cached.at < 2 * 60_000) return this.cached.data;
    const installed = await this.isInstalled();
    if (!installed) {
      return { installed: false, connected: false, checkedAt: new Date(this.now()).toISOString() };
    }
    try {
      const [usageRaw, modelsRaw] = await Promise.all([
        execFileAsync(this.binary, ["usage", "--json"], { env: safeAntigravityEnv(), timeout: 15_000, maxBuffer: 1_000_000 }),
        execFileAsync(this.binary, ["models"], { env: safeAntigravityEnv(), timeout: 15_000, maxBuffer: 512_000 }).catch(() => ({ stdout: "" })),
      ]);
      const parsedUsage = JSON.parse(usageRaw.stdout.trim()) as Record<string, unknown>;
      if (parsedUsage.status !== "SUCCESS") {
        const failure = classifyAntigravityFailure(parsedUsage.error ?? parsedUsage.status);
        const data: AntigravityAccountSnapshot = {
          installed: true,
          connected: failure !== "auth_failed",
          checkedAt: new Date(this.now()).toISOString(),
        };
        if (failure === "auth_failed") {
          this.cached = { at: this.now(), data };
          return data;
        }
        if (this.cached) return { ...this.cached.data, stale: true };
        return data;
      }
      const { pools, windows } = parseAntigravityUsage(parsedUsage, this.now());
      const models = parseAntigravityModels(modelsRaw.stdout);
      const hasProModels = models.some((item) => item.id.includes("neon") || item.id.includes("carbon") || item.pool === "claude");
      const data: AntigravityAccountSnapshot = {
        installed: true,
        connected: true,
        plan: hasProModels ? "Google AI Pro / Ultra" : models.length ? "Google AI" : null,
        pools,
        windows,
        models,
        checkedAt: new Date(this.now()).toISOString(),
      };
      this.cached = { at: this.now(), data };
      return data;
    } catch (error) {
      const failure = classifyAntigravityFailure(error);
      if (failure === "auth_failed") {
        const data: AntigravityAccountSnapshot = { installed: true, connected: false, checkedAt: new Date(this.now()).toISOString() };
        this.cached = { at: this.now(), data };
        return data;
      }
      if (this.cached) return { ...this.cached.data, stale: true };
      throw error;
    }
  }
}

function parseUsage(raw: Record<string, unknown> | undefined): RuntimeUsage {
  const num = (key: string) => (typeof raw?.[key] === "number" && Number.isFinite(raw[key]) ? raw[key] : 0);
  const inputTokens = num("input_tokens");
  const outputTokens = num("output_tokens");
  const cacheReadTokens = num("cache_read_tokens");
  const total = num("total_tokens");
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens: 0,
    contextTokens: total || inputTokens + outputTokens,
  };
}

function isAllowedObservedTool(toolName: string, webSearch: boolean, hasAttachments: boolean): boolean {
  if (toolName.startsWith("mcp_jarvis_")) return true;
  if (toolName === "call_mcp_tool") return true;
  if (webSearch && toolName === "search_web") return true;
  if (hasAttachments && (toolName === "read_file" || toolName === "view_file")) return true;
  return false;
}

function normalizeToolDisplayName(toolName: string): string {
  if (toolName.startsWith("mcp_jarvis_")) return toolName.slice("mcp_jarvis_".length);
  if (toolName === "search_web") return "web_search";
  return toolName;
}

export interface AntigravityRuntimeOptions {
  binary: string;
  cwd: string;
  monitor: AntigravityAccountMonitor;
  family?: () => AntigravityModelFamily;
  role?: ModelRole;
  overrides?: Partial<Record<ModelRole | "default" | "agent", string>>;
  webSearch?: boolean;
  systemPrompt(): string;
  toolsetFor?(turnId: string): TurnToolset;
}

/**
 * ModelRuntime backed by the official Antigravity CLI (`agy`) on the owner's Google AI Pro
 * subscription. Supports both Gemini and Claude model pools, enforces JARVIS's per-turn tool
 * policy via an ephemeral authenticated MCP server plus PreToolUse hook, and never spends
 * paid API keys or AI credit overages.
 */
export class AntigravityRuntime implements ModelRuntime {
  readonly name = "antigravity-cli";

  constructor(private readonly options: AntigravityRuntimeOptions) {
    mkdirSync(options.cwd, { recursive: true, mode: 0o700 });
  }

  async summarize(prompt: string, signal: AbortSignal): Promise<string> {
    return this.complete({ system: "Resumís conversaciones. Respondés solo con el resumen pedido, sin usar herramientas.", prompt, role: "fast", effort: "low" }, signal);
  }

  async complete(request: CompletionRequest, signal: AbortSignal): Promise<string> {
    const role = request.role ?? "completion";
    const isolated = new AntigravityRuntime({
      binary: this.options.binary,
      cwd: this.options.cwd,
      monitor: this.options.monitor,
      family: this.options.family,
      role,
      overrides: {
        ...(this.options.overrides ?? {}),
        ...(request.model ? { default: request.model } : {}),
      },
      webSearch: request.webSearch === true,
      systemPrompt: () => request.system,
    });
    const answer = new CompletionAnswer();
    for await (const event of isolated.runTurn({
      conversationId: randomUUID(),
      turnId: randomUUID(),
      text: request.prompt,
      ...(request.files?.length ? { files: request.files } : {}),
      replyMode: "text",
      signal,
    })) {
      if (event.type === "error") throw new RuntimeCompletionError(event.code, event.message || `Antigravity completion ${event.code}`, event.retryAfterMs);
      answer.push(event);
      if (event.type === "result") return answer.text(event.text);
    }
    throw new RuntimeCompletionError("unavailable", "Antigravity completion ended without result");
  }

  async *runTurn(input: RuntimeTurnInput): AsyncIterable<RuntimeEvent> {
    let account: AntigravityAccountSnapshot | undefined;
    try {
      account = await this.options.monitor.read();
    } catch {
      yield { type: "error", code: "unavailable", message: "Antigravity CLI unavailable" };
      return;
    }
    if (!account.installed) {
      yield { type: "error", code: "unavailable", message: "Antigravity CLI is not installed" };
      return;
    }
    if (!account.connected) {
      yield { type: "error", code: "auth_failed", message: "Antigravity requires Google account sign-in (`agy`)" };
      return;
    }

    const family = this.options.family?.() ?? "auto";
    const candidatePools = antigravityPoolsForFamily(family);
    const availablePools = candidatePools.filter((pool) => account.pools?.[pool]?.available !== false);
    if (!availablePools.length) {
      const delays = candidatePools
        .map((pool) => account.pools?.[pool]?.retryAfterMs)
        .filter((delay): delay is number => typeof delay === "number" && delay > 0);
      yield {
        type: "error",
        code: "quota_exceeded",
        message: "Antigravity subscription quota exhausted for the selected model family",
        ...(delays.length ? { retryAfterMs: Math.min(...delays) } : {}),
      };
      return;
    }

    const availableModels = (account.models ?? []).map((item) => item.id);
    const role = this.options.role ?? "chat";

    for (const [poolIndex, pool] of availablePools.entries()) {
      const resolved = resolveAntigravityModel(role, pool, availableModels, this.options.overrides);
      const selectedModel = resolved.model;
      let emittedVisible = false;
      let poolQuotaRetry = false;

      for await (const event of this.executeSingleTurn(input, selectedModel, poolIndex === 0 ? input.resumeSessionId : undefined)) {
        if (event.type === "text_delta" || event.type === "tool_start" || event.type === "tool_run" || event.type === "tool_end") {
          emittedVisible = true;
          yield event;
          continue;
        }
        if (event.type === "error" && event.code === "quota_exceeded" && !emittedVisible && poolIndex < availablePools.length - 1 && !input.signal.aborted) {
          poolQuotaRetry = true;
          break;
        }
        yield event;
        if (event.type === "error" || event.type === "result") return;
      }
      if (!poolQuotaRetry) return;
    }
  }

  private async *executeSingleTurn(input: RuntimeTurnInput, selectedModel: string | undefined, resumeSessionId: string | undefined): AsyncIterable<RuntimeEvent> {
    const turnDir = mkdtempSync(join(this.options.cwd, "turn-"));
    const attachmentsDir = input.files?.length ? join(turnDir, "attachments") : undefined;
    const attachmentNotes: string[] = [];
    let bridge: Awaited<ReturnType<typeof startAntigravityMcpBridge>> | undefined;
    let proc: ChildProcessWithoutNullStreams | undefined;
    let watchdog: NodeJS.Timeout | undefined;
    const abort = () => { proc?.kill("SIGTERM"); };

    try {
      if (attachmentsDir && input.files?.length) {
        mkdirSync(attachmentsDir, { recursive: true, mode: 0o700 });
        for (const [index, file] of input.files.entries()) {
          const extension = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf" } as Record<string, string>)[file.mediaType];
          if (!extension) {
            yield { type: "error", code: "internal", message: "Antigravity does not support this attachment format" };
            return;
          }
          const path = join(attachmentsDir, `${index}.${extension}`);
          writeFileSync(path, Buffer.from(file.data, "base64"), { mode: 0o600 });
          attachmentNotes.push(path);
        }
      }

      const toolset = this.options.toolsetFor?.(input.turnId);
      const tools = toolset?.codexTools ?? [];
      if (tools.length > 0) {
        bridge = await startAntigravityMcpBridge("jarvis", tools);
      }

      const { settingsJson } = writeAntigravityWorkspaceConfig({
        cwd: turnDir,
        bridge,
        toolNames: tools.map((tool) => tool.name),
        allowWebSearch: this.options.webSearch === true,
        allowedReadDir: attachmentsDir,
      });

      const promptParts = [
        resumeSessionId ? "" : this.options.systemPrompt(),
        input.seedContext ? `[Historial verificado de JARVIS]\n${input.seedContext}\n[Fin del historial]` : "",
        attachmentNotes.length ? `[Archivos adjuntos del dueño en esta carpeta: ${attachmentNotes.join(", ")}. Usá read_file sobre esas rutas para inspeccionarlos.]` : "",
        input.text,
      ].filter(Boolean);
      const prompt = promptParts.join("\n\n");

      const args = [
        "-p",
        prompt,
        "--output-format",
        "stream-json",
        "--disable-slash-commands",
        "--print-timeout",
        "5m",
        "--settings",
        settingsJson,
        ...(selectedModel ? ["--model", selectedModel] : []),
        ...(resumeSessionId ? ["--conversation", resumeSessionId] : []),
      ];

      const started = Date.now();
      proc = spawn(this.options.binary, args, { cwd: turnDir, env: safeAntigravityEnv(), stdio: ["pipe", "pipe", "pipe"] });
      proc.stdin.end();
      let stderr = "";
      proc.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 4000) stderr += chunk.toString("utf8");
      });

      if (input.signal.aborted) abort();
      input.signal.addEventListener("abort", abort, { once: true });
      watchdog = setTimeout(() => proc?.kill("SIGTERM"), 5 * 60_000);

      let sessionId = resumeSessionId ?? "";
      let emittedSession = false;
      let text = "";
      let finished = false;
      const startedSteps = new Set<number>();
      const endedSteps = new Set<number>();

      const lines = createInterface({ input: proc.stdout });
      for await (const line of lines) {
        let parsed: Record<string, unknown>;
        try { parsed = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        const kind = String(parsed.event ?? "");

        if (kind === "init") {
          const init = parsed.init as Record<string, unknown> | undefined;
          sessionId = String(parsed.conversation_id ?? sessionId);
          emittedSession = true;
          yield {
            type: "session",
            sessionId: sessionId || randomUUID(),
            model: String(init?.model ?? selectedModel ?? "No disponible"),
            tools: tools.map((tool) => `jarvis.${tool.name}`),
            mcpServers: bridge ? ["jarvis"] : [],
            authSource: "google-ai-pro",
          };
          continue;
        }

        if (kind === "step_update") {
          const step = parsed.step_update as Record<string, unknown> | undefined;
          if (!step) continue;
          const stepType = String(step.step_type ?? "");
          const state = String(step.state ?? "");
          const stepIndex = typeof step.step_index === "number" ? step.step_index : -1;

          if (stepType === "agent_response" && typeof step.text_delta === "string" && step.text_delta) {
            text += step.text_delta;
            yield { type: "text_delta", text: step.text_delta };
            continue;
          }

          if (stepType === "tool") {
            const rawToolName = String(step.tool_name ?? (step.tool_info as Record<string, unknown> | undefined)?.name ?? "");
            if (rawToolName && !isAllowedObservedTool(rawToolName, this.options.webSearch === true, Boolean(attachmentsDir))) {
              proc.kill("SIGTERM");
              yield { type: "error", code: "internal", message: `Antigravity attempted ${rawToolName} outside JARVIS policy`, ...(sessionId ? { sessionId } : {}) };
              return;
            }
            if (!rawToolName) continue;
            const displayName = normalizeToolDisplayName(rawToolName);
            const toolUseId = `agy-step-${stepIndex}`;
            if (!startedSteps.has(stepIndex)) {
              startedSteps.add(stepIndex);
              yield { type: "tool_start", toolUseId, name: displayName };
              yield { type: "tool_run", toolUseId, name: displayName };
            }
            if ((state === "DONE" || state === "ERROR") && !endedSteps.has(stepIndex)) {
              endedSteps.add(stepIndex);
              const toolInfo = step.tool_info as Record<string, unknown> | undefined;
              const isError = state === "ERROR" || Boolean(toolInfo?.error);
              yield { type: "tool_end", toolUseId, name: displayName, isError };
            }
          }
          continue;
        }

        if (kind === "result") {
          const result = parsed.result as Record<string, unknown> | undefined;
          if (!result) continue;
          sessionId = String(result.conversation_id ?? sessionId);
          const status = String(result.status ?? "");
          if (status !== "SUCCESS") {
            const detail = String(result.error ?? stderr ?? status);
            const code = input.signal.aborted ? "cancelled" : classifyAntigravityFailure(detail);
            yield { type: "error", code, message: detail.slice(0, 400) || "Antigravity turn failed", ...(sessionId ? { sessionId } : {}) };
            return;
          }
          const finalText = typeof result.response === "string" && !text ? result.response : text || String(result.response ?? "");
          if (!text && finalText) {
            yield { type: "text_delta", text: finalText };
          }
          if (!emittedSession) {
            yield {
              type: "session",
              sessionId: sessionId || randomUUID(),
              model: selectedModel ?? "No disponible",
              tools: tools.map((tool) => `jarvis.${tool.name}`),
              mcpServers: bridge ? ["jarvis"] : [],
              authSource: "google-ai-pro",
            };
          }
          finished = true;
          yield {
            type: "result",
            sessionId: sessionId || randomUUID(),
            text: finalText.trimEnd(),
            durationMs: Date.now() - started,
            numTurns: typeof result.num_turns === "number" ? result.num_turns : 1,
            usage: parseUsage(result.usage as Record<string, unknown> | undefined),
          };
          return;
        }
      }

      if (!finished) {
        const code = input.signal.aborted ? "cancelled" : classifyAntigravityFailure(stderr || "Antigravity ended without result");
        yield { type: "error", code: code === "internal" ? "unavailable" : code, message: (stderr.trim() || "Antigravity ended without result").slice(0, 400), ...(sessionId ? { sessionId } : {}) };
      }
    } catch (error) {
      const code = input.signal.aborted ? "cancelled" : classifyAntigravityFailure(error);
      yield { type: "error", code, message: "Antigravity unavailable" };
    } finally {
      clearTimeout(watchdog);
      input.signal.removeEventListener("abort", abort);
      if (proc && proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGTERM");
        await Promise.race([
          new Promise<void>((resolve) => proc!.once("exit", () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 1_500)),
        ]);
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      }
      await bridge?.close();
      rmSync(turnDir, { recursive: true, force: true });
    }
  }
}
