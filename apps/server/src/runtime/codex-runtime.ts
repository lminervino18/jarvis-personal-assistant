import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { promisify } from "node:util";
import type { CompletionRequest, ModelRole, ModelRuntime, RuntimeEvent, RuntimeTurnInput, RuntimeUsage } from "@jarvis/contracts";
import type { TurnToolset } from "./claude-runtime.js";
import { codexUsageRoute } from "./codex-usage-policy.js";
import { CompletionAnswer, resolveCodexModel, RuntimeCompletionError, type CodexCatalogEntry, type ReasoningEffort } from "./model-profiles.js";

type Message = { id?: number | string; method?: string; result?: Record<string, unknown>; error?: { code?: number; message?: string; data?: Record<string, unknown> }; params?: Record<string, unknown> };
const execFileAsync = promisify(execFile);

const RESOURCE_LISTINGS = new Set(["list_mcp_resources", "list_mcp_resource_templates"]);

/** Codex's own listing of MCP resources: with every MCP server turned off it can only answer an empty list. */
function isResourceListing(item: Record<string, unknown> | undefined): boolean {
  return item?.type === "mcpToolCall" && item.server === "codex" && RESOURCE_LISTINGS.has(String(item.tool));
}

export function safeCodexEnv(): NodeJS.ProcessEnv {
  const allowed = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "CODEX_HOME", "TMPDIR"];
  return Object.fromEntries(allowed.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
}

export function disabledConfiguredMcpArgs(): string[] {
  const path = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml");
  try {
    const contents = readFileSync(path, "utf8");
    const names = [...contents.matchAll(/^\[mcp_servers\.([A-Za-z0-9_-]+)(?:\.[^\]]+)?\]/gm)].map((match) => match[1]!);
    return [...new Set(names)].flatMap((name) => ["-c", `mcp_servers.${name}.enabled=false`]);
  } catch { return []; }
}

/** Identical App Server policy for direct local tests and the production sidecar. */
export function codexAppServerArgs(mode: "chat" | "agent" | "image", webSearch: boolean): string[] {
  return ["app-server", "--listen", "stdio://", "-c", "model_provider=\"openai\"", "-c", "approval_policy=\"never\"", "-c", `sandbox_mode="${mode === "agent" ? "workspace-write" : "read-only"}"`, "-c", `web_search="${webSearch ? "live" : "disabled"}"`, "-c", "mcp_servers={}", ...disabledConfiguredMcpArgs(), ...(mode === "agent" ? [] : ["-c", "features.shell_tool=false"]), ...(mode === "image" ? [] : ["-c", "features.image_generation=false"]), "-c", "features.apps=false"];
}

export class CodexConnection {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly exited: Promise<void>;
  private readonly pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void }>();
  private readonly notifications: Message[] = [];
  private waiter?: (message: Message) => void;
  private nextId = 1;
  private ended = false;

  constructor(binary: string, cwd: string, mode: "chat" | "agent" | "image" = "chat", webSearch = false) {
    const bridge = process.env.CODEX_BRIDGE_SOCKET;
    const command = bridge ? process.execPath : binary;
    const args = bridge ? [process.env.CODEX_BRIDGE_CLIENT ?? fileURLToPath(new URL("./codex-bridge-main.js", import.meta.url)), "client", mode, webSearch ? "live" : "disabled"]
      : codexAppServerArgs(mode, webSearch);
    this.proc = spawn(command, args, { cwd, env: { ...safeCodexEnv(), ...(bridge ? { CODEX_BRIDGE_SOCKET: bridge } : {}) }, stdio: ["pipe", "pipe", "pipe"] });
    this.exited = new Promise((resolve) => this.proc.once("exit", () => resolve()));
    this.proc.stderr.resume();
    this.proc.on("error", () => this.close());
    this.proc.on("exit", () => this.close());
    const lines = createInterface({ input: this.proc.stdout });
    lines.on("line", (line) => {
      let message: Message;
      try { message = JSON.parse(line) as Message; } catch { return; }
      if (typeof message.id === "number" && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id)!;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`codex rpc ${message.error.code ?? "error"}: ${message.error.message ?? ""}${typeof message.error.data?.reason === "string" ? ` ${message.error.data.reason}` : ""}`));
        else pending.resolve(message.result ?? {});
      } else if (this.waiter) {
        const waiter = this.waiter;
        this.waiter = undefined;
        waiter(message);
      } else this.notifications.push(message);
    });
  }

  private send(message: object): void {
    if (this.ended || !this.proc.stdin.writable) throw new Error("codex unavailable");
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method: string, params: object = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("codex rpc timeout")); }, 30_000);
      this.pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      try { this.send({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  notify(method: string, params: object = {}): void { this.send({ method, params }); }

  respond(id: number | string, result: object): void { this.send({ id, result }); }

  async initialize(experimental = false): Promise<void> {
    await this.request("initialize", { clientInfo: { name: "jarvis_personal_assistant", title: "JARVIS", version: "0.1.0" }, ...(experimental ? { capabilities: { experimentalApi: true } } : {}) });
    this.notify("initialized");
  }

  next(): Promise<Message> {
    const message = this.notifications.shift();
    if (message) return Promise.resolve(message);
    if (this.ended) return Promise.reject(new Error("codex unavailable"));
    return new Promise((resolve) => { this.waiter = resolve; });
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    for (const pending of this.pending.values()) pending.reject(new Error("codex unavailable"));
    this.pending.clear();
    this.waiter?.({ method: "connection/closed" });
    this.waiter = undefined;
    this.proc.kill();
  }

  async waitClosed(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.exited, new Promise<void>((resolve) => { timer = setTimeout(resolve, 2_000); })]);
    clearTimeout(timer);
    if (this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill("SIGKILL");
  }
}

/** Codex rejects a tuple (`items` as a list) in a tool's input schema; a list of equal schemas is the same array with a fixed length, and different ones become any of them. */
export function codexInputSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const convert = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(convert);
    if (!value || typeof value !== "object") return value;
    const entries = Object.entries(value as Record<string, unknown>).flatMap(([key, child]): [string, unknown][] => {
      if (key === "additionalItems") return [];
      if (key === "items" && Array.isArray(child)) {
        const kinds = child.map(convert);
        const same = kinds.every((kind) => JSON.stringify(kind) === JSON.stringify(kinds[0]));
        return kinds.length ? [[key, same ? kinds[0] : { anyOf: kinds }]] : [];
      }
      return [[key, convert(child)]];
    });
    return Object.fromEntries(entries);
  };
  return convert(schema) as Record<string, unknown>;
}

export function classifyCodexFailure(message: unknown): "quota_exceeded" | "auth_failed" | "unavailable" | "internal" {
  const detail = (message instanceof Error ? message.message : JSON.stringify(message ?? "")).toLowerCase();
  if (/usage[_ .-]limit|quota|rate[_ .-]limit|too[_ .-]many[_ .-]requests/.test(detail)) return "quota_exceeded";
  if (/unauthorized|authentication|not.logged|401/.test(detail)) return "auth_failed";
  if (/timeout|unavailable|overload|connection/.test(detail)) return "unavailable";
  return "internal";
}

export function parseCodexCatalog(catalog: Record<string, unknown>): CodexCatalogEntry[] {
  const models = Array.isArray(catalog.data) ? catalog.data as Record<string, unknown>[] : [];
  return models
    .filter((item): item is Record<string, unknown> & { model: string } => typeof item.model === "string" && item.model.length > 0)
    .map((item) => {
      const levels = Array.isArray(item.supportedReasoningEfforts)
        ? (item.supportedReasoningEfforts as Record<string, unknown>[]).map((level) => typeof level === "string" ? level : typeof level?.reasoningEffort === "string" ? level.reasoningEffort : typeof level?.effort === "string" ? level.effort : "").filter(Boolean)
        : undefined;
      return {
        model: item.model,
        isDefault: item.isDefault === true,
        ...(typeof item.defaultReasoningEffort === "string" ? { defaultEffort: item.defaultReasoningEffort } : {}),
        ...(levels?.length ? { supportedEfforts: levels } : {}),
      };
    });
}

function extractUsage(params: Record<string, unknown> | undefined): RuntimeUsage | undefined {
  const raw = (params?.tokenUsage ?? params?.usage) as Record<string, unknown> | undefined;
  const total = (raw?.total ?? raw?.last ?? raw) as Record<string, unknown> | undefined;
  if (!total || typeof total !== "object") return undefined;
  const num = (key: string) => (typeof total[key] === "number" && Number.isFinite(total[key]) ? total[key] : 0);
  const inputTokens = num("inputTokens") || num("input_tokens");
  const outputTokens = num("outputTokens") || num("output_tokens");
  const cacheReadTokens = num("cachedInputTokens") || num("cacheReadTokens") || num("cached_input_tokens");
  const contextTokens = num("totalTokens") || num("total_tokens") || inputTokens + outputTokens;
  if (!inputTokens && !outputTokens && !contextTokens) return undefined;
  return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens: 0, contextTokens };
}

/** Official Codex app-server transport using JARVIS's per-turn policy for dynamic tools. */
export class CodexRuntime implements ModelRuntime {
  readonly name = "codex-app-server";
  constructor(private readonly options: { binary: string; cwd: string; model?: string; fastModel?: string; role?: ModelRole; effort?: ReasoningEffort; webSearch?: boolean; systemPrompt(): string; toolsetFor?(turnId: string): TurnToolset }) {
    mkdirSync(options.cwd, { recursive: true, mode: 0o700 });
  }

  async complete(request: CompletionRequest, signal: AbortSignal): Promise<string> {
    const role = request.role ?? "completion";
    const isolated = new CodexRuntime({
      binary: this.options.binary,
      cwd: this.options.cwd,
      role,
      ...(request.model ? { model: request.model } : this.options.model ? { model: this.options.model } : {}),
      ...(this.options.fastModel ? { fastModel: this.options.fastModel } : {}),
      ...(request.effort ? { effort: request.effort } : {}),
      webSearch: request.webSearch === true,
      systemPrompt: () => request.system,
    });
    const answer = new CompletionAnswer();
    for await (const event of isolated.runTurn({ conversationId: randomUUID(), turnId: randomUUID(), text: request.prompt, ...(request.files?.length ? { files: request.files } : {}), replyMode: "text", signal })) {
      if (event.type === "error") throw new RuntimeCompletionError(event.code, event.message || `Codex completion ${event.code}`, event.retryAfterMs);
      answer.push(event);
      if (event.type === "result") return answer.text(event.text);
    }
    throw new RuntimeCompletionError("unavailable", "Codex completion ended without result");
  }

  async *runTurn(input: RuntimeTurnInput): AsyncIterable<RuntimeEvent> {
    const attachmentDir = input.files?.length ? mkdtempSync(join(this.options.cwd, "attachments-")) : undefined;
    const attachmentInputs: ({ type: "localImage"; path: string } | { type: "text"; text: string })[] = [];
    try {
      for (const [index, file] of (input.files ?? []).entries()) {
        const extension = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf" } as Record<string, string>)[file.mediaType];
        if (!extension || !attachmentDir) throw new Error("unsupported attachment format");
        const path = join(attachmentDir, `${index}.${extension}`);
        writeFileSync(path, Buffer.from(file.data, "base64"), { mode: 0o600 });
        if (extension !== "pdf") { attachmentInputs.push({ type: "localImage", path }); continue; }
        const extracted = await execFileAsync("pdftotext", ["-layout", path, "-"], { encoding: "utf8", timeout: 20_000, maxBuffer: 2_000_000 }).then((result) => result.stdout, () => undefined);
        if (extracted?.trim()) attachmentInputs.push({ type: "text", text: `[Texto del PDF adjunto ${index + 1}]\n${extracted.slice(0, 60_000)}` });
        const prefix = join(attachmentDir, `page-${index}`);
        const rendered = await execFileAsync("pdftoppm", ["-f", "1", "-l", "5", "-scale-to", "1600", "-png", path, prefix], { timeout: 30_000, maxBuffer: 100_000 }).then(() => true, () => false);
        if (rendered) for (const name of readdirSync(attachmentDir).filter((name) => name.startsWith(`page-${index}-`) && name.endsWith(".png")).sort()) attachmentInputs.push({ type: "localImage", path: join(attachmentDir, name) });
        if (extracted === undefined && !rendered) throw new Error("PDF could not be read");
      }
    } catch {
      if (attachmentDir) rmSync(attachmentDir, { recursive: true, force: true });
      yield { type: "error", code: "internal", message: "Codex could not prepare the attachment" };
      return;
    }
    const toolset = this.options.toolsetFor?.(input.turnId);
    const tools = toolset?.codexTools ?? [];
    const connection = new CodexConnection(this.options.binary, this.options.cwd, "chat", this.options.webSearch === true);
    const watchdog = setTimeout(() => connection.close(), 5 * 60_000);
    const abort = () => connection.close();
    input.signal.addEventListener("abort", abort, { once: true });
    const started = Date.now();
    let sessionId = "";
    let text = "";
    try {
      await connection.initialize(tools.length > 0);
      const account = await connection.request("account/read", { refreshToken: false });
      if ((account.account as Record<string, unknown> | undefined)?.type !== "chatgpt") {
        yield { type: "error", code: "auth_failed", message: "Codex requires ChatGPT subscription login" };
        return;
      }
      const limits = await connection.request("account/rateLimits/read", { excludeResetCreditDetails: true });
      if (codexUsageRoute(limits) === "unavailable") {
        const buckets = (limits.rateLimitsByLimitId ?? { codex: limits.rateLimits }) as Record<string, Record<string, unknown> | undefined>;
        const resets = Object.values(buckets).flatMap((bucket) => [bucket?.primary, bucket?.secondary].flatMap((value) => {
          const window = value as Record<string, unknown> | undefined;
          return typeof window?.resetsAt === "number" && window.usedPercent === 100 ? [window.resetsAt * 1000 - Date.now()] : [];
        })).filter((delay) => delay > 0);
        yield { type: "error", code: "quota_exceeded", message: "ChatGPT did not authorize ordinary Codex usage for this turn; check Usage in ChatGPT", ...(resets.length ? { retryAfterMs: Math.min(...resets) } : {}) };
        return;
      }
      const role = this.options.role ?? "chat";
      let catalog: CodexCatalogEntry[] = [];
      if (!this.options.model) {
        try {
          catalog = parseCodexCatalog(await connection.request("model/list", { limit: 100, includeHidden: false }));
        } catch { /* model name is optional; never guess */ }
      }
      const resolved = resolveCodexModel(role, catalog, {
        ...(this.options.model ? { default: this.options.model } : {}),
        ...(this.options.fastModel ? { fast: this.options.fastModel } : {}),
      });
      const selectedModel = resolved.model;
      const selectedEffort = this.options.effort ?? resolved.effort;
      let thread: Record<string, unknown>;
      const openThread = () => input.resumeSessionId
        ? connection.request("thread/resume", { threadId: input.resumeSessionId, excludeTurns: true })
        : connection.request("thread/start", { ...(selectedModel ? { model: selectedModel } : {}), cwd: this.options.cwd, approvalPolicy: "never", sandbox: "read-only", serviceName: "jarvis_personal_assistant", ...(tools.length ? { dynamicTools: [{ type: "namespace", name: "jarvis", description: "Herramientas autorizadas de JARVIS", tools: tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description, inputSchema: codexInputSchema(tool.inputSchema) })) }] } : {}) });
      try {
        const response = await openThread().catch(async (error: unknown) => {
          if (classifyCodexFailure(error) !== "internal" || input.signal.aborted) throw error;
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          if (input.signal.aborted) throw error;
          return openThread();
        });
        thread = response.thread as Record<string, unknown>;
      } catch (error) {
        const reason = classifyCodexFailure(error);
        const detail = (error instanceof Error ? error.message : "").replace(/(?:sk-|Bearer\s+|token=|key=)\S+/gi, "[oculto]").replace(/\s+/g, " ").slice(0, 160);
        const code = reason !== "internal" ? reason : input.resumeSessionId ? "resume_failed" : "unavailable";
        yield { type: "error", code, message: `Codex thread unavailable: ${detail}` };
        return;
      }
      sessionId = String(thread.id ?? "");
      if (!sessionId) throw new Error("codex thread missing id");
      yield { type: "session", sessionId, model: input.resumeSessionId && !this.options.model ? "No disponible" : selectedModel ?? "No disponible", tools: tools.map((tool) => `jarvis.${tool.name}`), mcpServers: [], authSource: "chatgpt" };
      const prompt = [input.resumeSessionId ? "" : this.options.systemPrompt(), input.seedContext ? `[Historial verificado de JARVIS]\n${input.seedContext}\n[Fin del historial]` : "", input.text].filter(Boolean).join("\n\n");
      const turn = await connection.request("turn/start", { threadId: sessionId, input: [{ type: "text", text: prompt }, ...attachmentInputs], ...(selectedEffort ? { effort: selectedEffort } : {}), approvalPolicy: "never", sandboxPolicy: { type: "readOnly" } });
      const turnId = String((turn.turn as Record<string, unknown> | undefined)?.id ?? "");
      let usage: RuntimeUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 };
      for (;;) {
        const message = await connection.next();
        if (message.method === "thread/tokenUsage/updated" && message.params?.threadId === sessionId) {
          usage = extractUsage(message.params) ?? usage;
          continue;
        }
        if (message.method === "item/started" && message.params?.threadId === sessionId) {
          const item = message.params.item as Record<string, unknown> | undefined;
          const kind = String(item?.type ?? "");
          if (kind === "webSearch" && this.options.webSearch) {
            yield { type: "tool_start", toolUseId: String(item?.id ?? "web-search"), name: "web_search" };
            continue;
          }
          if (isResourceListing(item)) continue;
          if (kind && !["agentMessage", "reasoning", "userMessage", "plan", "dynamicToolCall", ...(this.options.webSearch ? ["webSearch"] : [])].includes(kind)) {
            yield { type: "tool_start", toolUseId: String(item?.id ?? "unknown"), name: kind };
            yield { type: "error", code: "internal", message: `Codex attempted ${kind} outside JARVIS policy`, sessionId };
            return;
          }
        }
        if (message.method === "item/completed" && message.params?.threadId === sessionId) {
          const item = message.params.item as Record<string, unknown> | undefined;
          if (item?.type === "webSearch" && this.options.webSearch) yield { type: "tool_end", toolUseId: String(item.id ?? "web-search"), name: "web_search", isError: item.status === "failed" };
        }
        if (message.method === "item/tool/call" && message.id !== undefined) {
          const params = message.params;
          const name = String(params?.tool ?? "");
          const callId = String(params?.callId ?? message.id);
          const tool = tools.find((item) => item.name === name);
          if (params?.threadId !== sessionId || params?.turnId !== turnId || params?.namespace !== "jarvis" || !tool) {
            connection.respond(message.id, { success: false, contentItems: [{ type: "inputText", text: "JARVIS tool unavailable for this turn" }] });
            continue;
          }
          yield { type: "tool_start", toolUseId: callId, name };
          yield { type: "tool_run", toolUseId: callId, name };
          try {
            const result = await tool.invoke(params?.arguments);
            connection.respond(message.id, result);
            yield { type: "tool_end", toolUseId: callId, name, isError: !result.success };
          } catch {
            connection.respond(message.id, { success: false, contentItems: [{ type: "inputText", text: "JARVIS tool failed" }] });
            yield { type: "tool_end", toolUseId: callId, name, isError: true, errorCode: "internal" };
          }
        }
        if (message.method === "item/agentMessage/delta" && message.params?.threadId === sessionId) {
          const delta = String(message.params.delta ?? "");
          text += delta;
          yield { type: "text_delta", text: delta };
        }
        if (message.method === "turn/completed" && message.params?.threadId === sessionId) {
          const completed = message.params.turn as Record<string, unknown> | undefined;
          if (turnId && completed?.id !== turnId) continue;
          if (completed?.status !== "completed") {
            yield { type: "error", code: classifyCodexFailure(completed?.error), message: "Codex turn failed", sessionId };
            return;
          }
          yield { type: "result", sessionId, text, durationMs: Date.now() - started, numTurns: 1, usage: extractUsage(completed) ?? usage };
          return;
        }
        if (message.method === "connection/closed") throw new Error("codex connection closed");
      }
    } catch {
      yield { type: "error", code: input.signal.aborted ? "cancelled" : "unavailable", message: "Codex unavailable", ...(sessionId ? { sessionId } : {}) };
    } finally {
      clearTimeout(watchdog);
      input.signal.removeEventListener("abort", abort);
      connection.close();
      await connection.waitClosed();
      if (attachmentDir) rmSync(attachmentDir, { recursive: true, force: true });
    }
  }
}
