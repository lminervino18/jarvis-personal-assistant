import { execFile } from "node:child_process";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import type { AgentBackend, AgentRole, AgentRunRequest, AgentRunResult } from "./agent-backend.js";
import { jsonSchemaOf } from "./schemas.js";
import { CodexConnection, classifyCodexFailure, codexInputSchema, parseCodexCatalog } from "../runtime/codex-runtime.js";
import { codexUsageRoute } from "../runtime/codex-usage-policy.js";
import { parseStructuredJson, resolveCodexModel, type CodexCatalogEntry } from "../runtime/model-profiles.js";
import { createCodexAgentTools } from "./codex-agent-tools.js";

const execFileAsync = promisify(execFile);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MAX_INPUT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_INPUT_ATTACHMENTS = 6;

/**
 * OpenAI strict JSON Schema requires `additionalProperties: false` and `required` listing every key in `properties`.
 * Any optional property becomes nullable on the wire and `null` is stripped before Zod validation.
 */
export function strictCodexOutputSchema(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== "object" || Array.isArray(node)) return (node ?? {}) as Record<string, unknown>;
  const record = { ...(node as Record<string, unknown>) };
  if (record.type === "object" && record.properties && typeof record.properties === "object" && !Array.isArray(record.properties)) {
    const props = record.properties as Record<string, unknown>;
    const existingRequired = new Set(Array.isArray(record.required) ? record.required.map(String) : []);
    const nextProps: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      const child = strictCodexOutputSchema(value);
      nextProps[key] = existingRequired.has(key) ? child : { anyOf: [child, { type: "null" }] };
    }
    record.properties = nextProps;
    record.required = Object.keys(nextProps);
    record.additionalProperties = false;
  }
  if (record.items && typeof record.items === "object") {
    record.items = Array.isArray(record.items)
      ? record.items.map((item) => strictCodexOutputSchema(item))
      : strictCodexOutputSchema(record.items);
  }
  for (const composite of ["anyOf", "oneOf", "allOf"] as const) {
    if (Array.isArray(record[composite])) {
      record[composite] = (record[composite] as unknown[]).map((item) => strictCodexOutputSchema(item));
    }
  }
  return record;
}

function stripNullOptionals(value: unknown, schemaNode: unknown): unknown {
  if (value === null || value === undefined || typeof value !== "object" || !schemaNode || typeof schemaNode !== "object") return value;
  const schema = schemaNode as Record<string, unknown>;
  if (Array.isArray(value)) return value.map((item) => stripNullOptionals(item, schema.items));
  const props = (schema.properties ?? {}) as Record<string, unknown>;
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (val === null && !required.has(key)) continue;
    out[key] = stripNullOptionals(val, props[key]);
  }
  return out;
}

type TurnInputItem = { type: "text"; text: string } | { type: "localImage"; path: string };

/** Surfaces image and PDF originals placed in `<cwd>/input/` directly to Codex vision and text context. */
async function collectInputAttachments(cwd: string): Promise<TurnInputItem[]> {
  const inputDir = join(cwd, "input");
  if (!existsSync(inputDir)) return [];
  try {
    if (lstatSync(inputDir).isSymbolicLink() || !lstatSync(inputDir).isDirectory()) return [];
  } catch {
    return [];
  }
  const items: TurnInputItem[] = [];
  let count = 0;
  for (const entry of readdirSync(inputDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (count >= MAX_INPUT_ATTACHMENTS) break;
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    const fullPath = join(inputDir, entry.name);
    try {
      const info = lstatSync(fullPath);
      if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > MAX_INPUT_FILE_BYTES) continue;
    } catch {
      continue;
    }
    const ext = extname(entry.name).toLowerCase();
    if (IMAGE_EXTENSIONS.has(ext)) {
      items.push({ type: "text", text: `[Imagen adjunta original: input/${entry.name}]` });
      items.push({ type: "localImage", path: fullPath });
      count++;
      continue;
    }
    if (ext === ".pdf") {
      const extracted = await execFileAsync("pdftotext", ["-layout", fullPath, "-"], {
        encoding: "utf8",
        timeout: 20_000,
        maxBuffer: 2_000_000,
      }).then((result) => result.stdout, () => undefined);
      if (extracted?.trim()) {
        items.push({ type: "text", text: `[Texto extraído del PDF original: input/${entry.name}]\n${extracted.slice(0, 60_000)}` });
        count++;
      }
    }
  }
  return items;
}

function failure(code: NonNullable<AgentRunResult["error"]>["code"], message: string, sessionId?: string, retryAfterMs?: number): AgentRunResult {
  return { costUsd: 0, turns: 0, models: [], ...(sessionId ? { sessionId } : {}), error: { code, message, ...(retryAfterMs ? { retryAfterMs } : {}) } };
}

function agentFailureCode(detail: unknown): "usage_limit" | "auth" | "unavailable" | "internal" {
  const code = classifyCodexFailure(detail);
  return code === "quota_exceeded" ? "usage_limit" : code === "auth_failed" ? "auth" : code;
}

function resetDelay(limits: Record<string, unknown>): number | undefined {
  const buckets = (limits.rateLimitsByLimitId ?? { codex: limits.rateLimits }) as Record<string, Record<string, unknown> | undefined>;
  const delays = Object.values(buckets).flatMap((bucket) => [bucket?.primary, bucket?.secondary].flatMap((value) => {
    const window = value as Record<string, unknown> | undefined;
    return typeof window?.resetsAt === "number" && window.usedPercent === 100 ? [window.resetsAt * 1000 - Date.now()] : [];
  })).filter((delay) => delay > 0);
  return delays.length ? Math.min(...delays) : undefined;
}

/** Subscription-backed coding agent in the existing isolated agent-runner container. */
export class CodexAgentBackend implements AgentBackend {
  readonly name = "codex-app-server-agent";
  readonly runsCommands = true;

  constructor(private readonly options: { binary: string; model?: string; roleModels?: Partial<Record<AgentRole, string>>; timeoutMs: number; onItem?(kind: string): void }) {}

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    // Native Codex shell/file tools would bypass JARVIS's per-task authorization.
    // Only expose the same explicitly scoped tool bridge used for this phase.
    const tools = [...createCodexAgentTools(request), ...(request.dynamicTools ?? [])];
    if (new Set(tools.map((tool) => tool.name)).size !== tools.length) return failure("internal", "Duplicate JARVIS tool name");
    const connection = new CodexConnection(this.options.binary, request.dirs.cwd, "chat", request.role !== "reviewer");
    const abort = () => connection.close();
    request.signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => connection.close(), this.options.timeoutMs);
    let sessionId: string | undefined;
    let model: string | undefined;
    let text = "";
    let finalText = "";
    let failedMutation = false;
    let failedCommand: string | undefined;
    try {
      await connection.initialize(true);
      const account = await connection.request("account/read", { refreshToken: false });
      if ((account.account as Record<string, unknown> | undefined)?.type !== "chatgpt") return failure("auth", "Codex requires ChatGPT subscription login");
      const limits = await connection.request("account/rateLimits/read", { excludeResetCreditDetails: true });
      if (codexUsageRoute(limits) === "unavailable") return failure("usage_limit", "ChatGPT Codex usage and existing credits unavailable", undefined, resetDelay(limits));
      let catalog: CodexCatalogEntry[] = [];
      const explicitModel = this.options.roleModels?.[request.role] ?? this.options.model;
      if (!explicitModel) {
        try {
          catalog = parseCodexCatalog(await connection.request("model/list", { limit: 100, includeHidden: false }));
        } catch { /* the app-server can choose its own default */ }
      }
      const resolved = resolveCodexModel(request.role, catalog, {
        ...(this.options.model ? { agent: this.options.model } : {}),
        ...(this.options.roleModels ?? {}),
      });
      model = resolved.model;
      let thread: Record<string, unknown>;
      try {
        const response = request.resumeSessionId
          ? await connection.request("thread/resume", { threadId: request.resumeSessionId, excludeTurns: true })
          : await connection.request("thread/start", { ...(model ? { model } : {}), cwd: request.dirs.cwd, approvalPolicy: "never", sandbox: "read-only", serviceName: "jarvis_agent_runner", dynamicTools: [{ type: "namespace", name: "jarvis_dev", description: "Herramientas autorizadas para esta tarea y fase de JARVIS", tools: tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description, inputSchema: codexInputSchema(tool.inputSchema) })) }] });
        thread = response.thread as Record<string, unknown>;
      } catch (error) {
        const code = agentFailureCode(error);
        return failure(request.resumeSessionId && code === "internal" ? "resume_failed" : code, "Codex coding session unavailable");
      }
      sessionId = String(thread?.id ?? "");
      if (!sessionId) return failure("internal", "Codex returned no session id");
      const rawSchema = jsonSchemaOf(request.outputSchema);
      const wireSchema = strictCodexOutputSchema(rawSchema);
      const attachments = request.role === "executor" && !request.resumeSessionId ? await collectInputAttachments(request.dirs.cwd) : [];
      const turnInput: TurnInputItem[] = [{ type: "text", text: `Usá exclusivamente herramientas jarvis_dev para archivos y comandos. Para inspeccionar imágenes del trabajo usá jarvis_dev.view_image, no herramientas nativas.\n\n${request.prompt}` }, ...attachments];
      const turn = await connection.request("turn/start", { threadId: sessionId, input: turnInput, cwd: request.dirs.cwd, ...(resolved.effort ? { effort: resolved.effort } : {}), approvalPolicy: "never", sandboxPolicy: { type: "readOnly" }, outputSchema: wireSchema });
      const turnId = String((turn.turn as Record<string, unknown> | undefined)?.id ?? "");
      for (;;) {
        const message = await connection.next();
        if (message.method === "item/tool/call" && message.id !== undefined) {
          const params = message.params;
          const tool = tools.find((entry) => entry.name === params?.tool);
          if (params?.threadId !== sessionId || params?.turnId !== turnId || params?.namespace !== "jarvis_dev" || !tool) {
            connection.respond(message.id, { success: false, contentItems: [{ type: "inputText", text: "JARVIS development tool unavailable" }] });
            continue;
          }
          this.options.onItem?.(`dynamicToolCall:${tool.name}`);
          try {
            const result = await tool.invoke(params?.arguments);
            const recoverable = "recoverable" in result && result.recoverable === true;
            if (!result.success && !recoverable && (["write_file", "edit_file", "run_command"].includes(tool.name) || request.dynamicTools?.includes(tool))) failedMutation = true;
            if (tool.name === "run_command" && typeof result.exitCode === "number") {
              const command = typeof (params?.arguments as Record<string, unknown> | undefined)?.command === "string" ? String((params?.arguments as Record<string, unknown>).command) : undefined;
              if (result.exitCode !== 0) failedCommand = command ?? "unknown command";
              else failedCommand = undefined;
            }
            connection.respond(message.id, { success: result.success, contentItems: result.contentItems });
          } catch {
            if (["write_file", "edit_file", "run_command"].includes(tool.name) || request.dynamicTools?.includes(tool)) failedMutation = true;
            connection.respond(message.id, { success: false, contentItems: [{ type: "inputText", text: "JARVIS development tool failed" }] });
          }
          continue;
        }
        if (message.method === "item/started" && message.params?.threadId === sessionId) {
          const item = message.params.item as Record<string, unknown> | undefined;
          this.options.onItem?.(item?.type === "mcpToolCall" ? `mcpToolCall:${String(item.server ?? "unknown")}/${String(item.tool ?? "unknown")}` : `${String(item?.type ?? "unknown")}:started`);
          // imageView is read-only and runs in the credential-only sidecar,
          // which has no task workspace or JARVIS service tokens mounted.
          if (item?.type && !["agentMessage", "reasoning", "userMessage", "plan", "dynamicToolCall", "imageView", ...(request.role !== "reviewer" ? ["webSearch"] : [])].includes(String(item.type))) return { ...failure("internal", `Codex attempted ${String(item.type)} outside JARVIS policy`, sessionId), models: model ? [model] : [], turns: 1 };
        }
        if (message.method === "item/agentMessage/delta" && message.params?.threadId === sessionId) text += String(message.params.delta ?? "");
        if (message.method === "item/completed" && message.params?.threadId === sessionId) {
          const item = message.params.item as Record<string, unknown> | undefined;
          this.options.onItem?.(`${String(item?.type ?? "unknown")}:${String(item?.status ?? "completed")}`);
          if (item?.type === "agentMessage" && typeof item.text === "string") finalText = item.text;
        }
        if (message.method === "turn/completed" && message.params?.threadId === sessionId) {
          const completed = message.params.turn as Record<string, unknown> | undefined;
          if (turnId && completed?.id !== turnId) continue;
          if (completed?.status !== "completed") {
            const code = agentFailureCode(completed?.error);
            const detail = typeof (completed?.error as Record<string, unknown> | undefined)?.message === "string"
              ? String((completed?.error as Record<string, unknown>).message).slice(0, 300)
              : "Codex coding turn failed";
            return { ...failure(code, detail, sessionId), models: model ? [model] : [], turns: 1 };
          }
          if (failedMutation) return { ...failure("internal", "JARVIS development tool failed; inspect workspace before continuing", sessionId), models: model ? [model] : [], turns: 1 };
          // Reviewers deliberately run failing probes to find regressions. Their
          // structured verdict must reach Construir so it can fix the findings.
          if (failedCommand && request.role !== "reviewer") return { ...failure("invalid_output", "A Codex test or build command failed and was not rerun successfully", sessionId), models: model ? [model] : [], turns: 1 };
          let output: unknown;
          try { output = stripNullOptionals(parseStructuredJson(finalText || text), rawSchema); } catch { return { ...failure("invalid_output", "Codex did not return structured JSON", sessionId), models: model ? [model] : [], turns: 1 }; }
          const parsed = request.outputSchema.safeParse(output);
          if (!parsed.success) return { ...failure("invalid_output", "Codex returned invalid structured output", sessionId), models: model ? [model] : [], turns: 1 };
          return { output: parsed.data, sessionId, costUsd: 0, turns: 1, models: model ? [model] : [] };
        }
        if (message.method === "connection/closed") throw new Error("codex connection closed");
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return failure(request.signal.aborted ? "cancelled" : "unavailable", request.signal.aborted ? "Codex coding turn cancelled" : `Codex coding turn unavailable: ${detail.slice(0, 160)}`, sessionId);
    } finally {
      clearTimeout(timeout);
      request.signal.removeEventListener("abort", abort);
      connection.close();
      await connection.waitClosed();
    }
  }
}
