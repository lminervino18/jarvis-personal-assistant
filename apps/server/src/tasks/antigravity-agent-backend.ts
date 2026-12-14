import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { AgentBackend, AgentErrorCode, AgentRole, AgentRunRequest, AgentRunResult } from "./agent-backend.js";
import { jsonSchemaOf } from "./schemas.js";
import { createCodexAgentTools } from "./codex-agent-tools.js";
import { startAntigravityMcpBridge, writeAntigravityWorkspaceConfig } from "../runtime/antigravity-mcp.js";
import {
  AntigravityAccountMonitor,
  classifyAntigravityFailure,
  safeAntigravityEnv,
  type AntigravityAccountSnapshot,
} from "../runtime/antigravity-runtime.js";
import {
  antigravityPoolsForFamily,
  parseStructuredJson,
  resolveAntigravityModel,
  type AntigravityModelFamily,
} from "../runtime/model-profiles.js";

function failure(code: AgentErrorCode, message: string, sessionId?: string, retryAfterMs?: number, models: string[] = []): AgentRunResult {
  return { costUsd: 0, turns: 0, models, ...(sessionId ? { sessionId } : {}), error: { code, message, ...(retryAfterMs ? { retryAfterMs } : {}) } };
}

function toAgentError(detail: unknown): AgentErrorCode {
  const code = classifyAntigravityFailure(detail);
  if (code === "quota_exceeded") return "usage_limit";
  if (code === "auth_failed") return "auth";
  return code;
}

/**
 * An unexplained failure is `resume_failed` only when the run resumed a conversation and changed
 * nothing, so starting over is safe; otherwise it is `internal`.
 */
function unexplainedFailure(code: AgentErrorCode, resumed: boolean, mutated: boolean): AgentErrorCode {
  if (code !== "internal" && code !== "resume_failed") return code;
  return resumed && !mutated ? "resume_failed" : "internal";
}

/**
 * Antigravity moves a tool output over about 10 KB to a file and its model then opens that file with
 * its own read_file or run_command, which JARVIS's policy stops. Outputs stay below that size instead.
 */
const MAX_OUTPUT_BYTES = 9_000;

type DevTool = ReturnType<typeof createCodexAgentTools>[number];

export function withinOutputLimit(tool: DevTool): DevTool {
  return {
    ...tool,
    async invoke(args) {
      const result = await tool.invoke(args);
      return { ...result, contentItems: result.contentItems.map((item) => {
        if (item.type !== "inputText") return item;
        const bytes = Buffer.from(item.text, "utf8");
        if (bytes.length <= MAX_OUTPUT_BYTES) return item;
        const kept = bytes.subarray(0, MAX_OUTPUT_BYTES).toString("utf8");
        return { type: "inputText", text: `${kept}\n[Salida recortada: tenía ${bytes.length} bytes y se ven los primeros ${MAX_OUTPUT_BYTES}. Pedí el resto en partes chicas con jarvis_dev, por ejemplo con sed -n, head, tail o grep.]` };
      }) };
    },
  };
}

function isAllowedAgentTool(toolName: string, webSearch: boolean): boolean {
  if (toolName.startsWith("mcp_jarvis_dev_")) return true;
  if (toolName === "call_mcp_tool") return true;
  if (toolName === "finish") return true;
  // CLI planning metadata cannot read, write or execute task files.
  if (toolName === "update_steps") return true;
  if (webSearch && toolName === "search_web") return true;
  return false;
}

export interface AntigravityAgentBackendOptions {
  binary: string;
  monitor?: AntigravityAccountMonitor;
  family?: () => AntigravityModelFamily;
  roleModels?: Partial<Record<AgentRole, string>>;
  model?: string;
  timeoutMs: number;
  onItem?(kind: string): void;
}

/**
 * Subscription-backed coding agent using the official Antigravity CLI (`agy`).
 * Runs with an ephemeral control workspace and exposes only JARVIS's path-confined,
 * Bubblewrap-sandboxed development tools over an authenticated local MCP bridge.
 */
export class AntigravityAgentBackend implements AgentBackend {
  readonly name = "antigravity-cli-agent";
  readonly runsCommands = true;
  private readonly monitor: AntigravityAccountMonitor;

  constructor(private readonly options: AntigravityAgentBackendOptions) {
    this.monitor = options.monitor ?? new AntigravityAccountMonitor(options.binary);
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const tools = [...createCodexAgentTools(request), ...(request.dynamicTools ?? [])].map(withinOutputLimit);
    if (new Set(tools.map((tool) => tool.name)).size !== tools.length) {
      return failure("internal", "Duplicate JARVIS tool name");
    }

    let account: AntigravityAccountSnapshot;
    try {
      account = await this.monitor.read();
    } catch {
      return failure("unavailable", "Antigravity CLI unavailable");
    }
    if (!account.installed) return failure("unavailable", "Antigravity CLI is not installed");
    if (!account.connected) return failure("auth", "Antigravity requires Google account sign-in");

    const family = this.options.family?.() ?? "auto";
    const candidatePools = antigravityPoolsForFamily(family);
    const availablePools = candidatePools.filter((pool) => account.pools?.[pool]?.available !== false);
    if (!availablePools.length) {
      const delays = candidatePools
        .map((pool) => account.pools?.[pool]?.retryAfterMs)
        .filter((delay): delay is number => typeof delay === "number" && delay > 0);
      return failure("usage_limit", "Antigravity subscription quota exhausted", undefined, delays.length ? Math.min(...delays) : undefined);
    }

    const availableModels = (account.models ?? []).map((item) => item.id);
    for (const [poolIndex, pool] of availablePools.entries()) {
      const resolved = resolveAntigravityModel(request.role, pool, availableModels, {
        ...(this.options.model ? { agent: this.options.model } : {}),
        ...(this.options.roleModels ?? {}),
      });
      const outcome = await this.runWithModel(request, tools, resolved.model, poolIndex === 0 ? request.resumeSessionId : undefined);
      if (!outcome.result.error) return outcome.result;
      if (outcome.result.error.code === "usage_limit" && !outcome.mutated && poolIndex < availablePools.length - 1 && !request.signal.aborted) {
        continue;
      }
      return outcome.result;
    }
    return failure("unavailable", "Antigravity coding backend unavailable");
  }

  private async runWithModel(
    request: AgentRunRequest,
    tools: ReturnType<typeof createCodexAgentTools>,
    model: string | undefined,
    resumeSessionId: string | undefined,
  ): Promise<{ result: AgentRunResult; mutated: boolean }> {
    const controlDir = mkdtempSync(join(tmpdir(), "jarvis-agy-agent-"));
    let bridge: Awaited<ReturnType<typeof startAntigravityMcpBridge>> | undefined;
    let proc: ChildProcessWithoutNullStreams | undefined;
    let timeout: NodeJS.Timeout | undefined;
    let timedOut = false;
    let failedMutation = false;
    let mutated = false;
    let failedCommand: string | undefined;
    const abort = () => { proc?.kill("SIGTERM"); };
    const allowWebSearch = request.role !== "reviewer";

    try {
      bridge = await startAntigravityMcpBridge("jarvis_dev", tools, {
        onToolResult: (tool, rawArgs, result) => {
          this.options.onItem?.(`mcpToolCall:${tool.name}`);
          const isMutation = ["write_file", "edit_file", "run_command"].includes(tool.name) || (request.dynamicTools?.some((item) => item.name === tool.name) ?? false);
          const recoverable = "recoverable" in result && result.recoverable === true;
          if (isMutation) mutated = true;
          if (!result.success && !recoverable && isMutation) failedMutation = true;
          if (tool.name === "run_command" && typeof result.exitCode === "number") {
            const command = typeof (rawArgs as Record<string, unknown> | undefined)?.command === "string"
              ? String((rawArgs as Record<string, unknown>).command)
              : undefined;
            if (result.exitCode !== 0) failedCommand = command ?? "unknown command";
            else failedCommand = undefined;
          }
        },
      });

      const { settingsJson } = writeAntigravityWorkspaceConfig({
        cwd: controlDir,
        bridge,
        toolNames: tools.map((tool) => tool.name),
        allowWebSearch,
        allowFinish: true,
      });

      const schemaPath = join(controlDir, "output-schema.json");
      writeFileSync(schemaPath, JSON.stringify(jsonSchemaOf(request.outputSchema)), { mode: 0o600 });

      const instruction = [
        `Trabajás como agente de desarrollo de JARVIS (rol: ${request.role}).`,
        "Usá exclusivamente las herramientas autorizadas del servidor MCP jarvis_dev (read_file, view_image, list_files, search_text, git_status y, cuando estén disponibles, write_file, edit_file, run_command y herramientas de flujo). Las rutas relativas apuntan al repositorio de trabajo autorizado.",
        "Nunca uses las herramientas propias de Antigravity, las que no vienen de jarvis_dev: cortan el trabajo. Si una salida viene recortada, pedí partes más chicas con las de jarvis_dev.",
        request.prompt,
      ].join("\n\n");

      const timeoutSec = Math.max(30, Math.ceil(this.options.timeoutMs / 1000));
      const args = [
        "-p",
        instruction,
        "--output-format",
        "stream-json",
        "--json-schema",
        schemaPath,
        "--disable-slash-commands",
        "--print-timeout",
        `${timeoutSec}s`,
        "--settings",
        settingsJson,
        ...(model ? ["--model", model] : []),
        ...(resumeSessionId ? ["--conversation", resumeSessionId] : []),
      ];

      proc = spawn(this.options.binary, args, { cwd: controlDir, env: safeAntigravityEnv(), stdio: ["pipe", "pipe", "pipe"] });
      proc.stdin.end();
      let stderr = "";
      proc.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 4000) stderr += chunk.toString("utf8");
      });

      if (request.signal.aborted) abort();
      request.signal.addEventListener("abort", abort, { once: true });
      timeout = setTimeout(() => { timedOut = true; proc?.kill("SIGTERM"); }, this.options.timeoutMs);

      let sessionId = resumeSessionId;
      let activeModel = model;
      let finalResult: Record<string, unknown> | undefined;

      const lines = createInterface({ input: proc.stdout });
      for await (const line of lines) {
        let parsed: Record<string, unknown>;
        try { parsed = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        const kind = String(parsed.event ?? "");
        if (kind === "init") {
          sessionId = String(parsed.conversation_id ?? sessionId ?? "");
          const init = parsed.init as Record<string, unknown> | undefined;
          if (typeof init?.model === "string" && init.model) activeModel = init.model;
          continue;
        }
        if (kind === "step_update") {
          const step = parsed.step_update as Record<string, unknown> | undefined;
          if (!step) continue;
          if (step.step_type === "tool") {
            const rawToolName = String(step.tool_name ?? (step.tool_info as Record<string, unknown> | undefined)?.name ?? "");
            if (rawToolName) {
              this.options.onItem?.(`${rawToolName}:${String(step.state ?? "ACTIVE")}`);
              if (!isAllowedAgentTool(rawToolName, allowWebSearch)) {
                proc.kill("SIGTERM");
                return {
                  result: failure("internal", `Antigravity attempted ${rawToolName} outside JARVIS policy`, sessionId, undefined, activeModel ? [activeModel] : []),
                  mutated,
                };
              }
            }
          }
          continue;
        }
        if (kind === "result") {
          finalResult = parsed.result as Record<string, unknown> | undefined;
          if (typeof finalResult?.conversation_id === "string" && finalResult.conversation_id) {
            sessionId = finalResult.conversation_id;
          }
        }
      }

      const models = activeModel ? [activeModel] : [];
      if (request.signal.aborted) return { result: failure("cancelled", "Antigravity coding turn cancelled", sessionId, undefined, models), mutated };
      if (timedOut) return { result: failure("timeout", "Antigravity coding turn timed out", sessionId, undefined, models), mutated };
      if (!finalResult) {
        const code = unexplainedFailure(toAgentError(stderr || "Antigravity ended without result"), !!resumeSessionId, mutated);
        return { result: failure(code === "internal" ? "unavailable" : code, (stderr.trim() || "Antigravity coding turn unavailable").slice(0, 300), sessionId, undefined, models), mutated };
      }
      if (finalResult.status !== "SUCCESS") {
        const detail = String(finalResult.error ?? stderr ?? finalResult.status);
        const code = unexplainedFailure(toAgentError(detail), !!resumeSessionId, mutated);
        return { result: failure(code, detail.slice(0, 300) || "Antigravity coding turn failed", sessionId, undefined, models), mutated };
      }
      if (failedMutation) {
        return { result: failure("internal", "JARVIS development tool failed; inspect workspace before continuing", sessionId, undefined, models), mutated };
      }
      if (failedCommand) {
        return { result: failure("invalid_output", "An Antigravity test or build command failed and was not rerun successfully", sessionId, undefined, models), mutated };
      }

      let rawOutput: unknown = finalResult.structured_output;
      if (rawOutput === undefined) {
        try { rawOutput = parseStructuredJson(String(finalResult.response ?? "")); }
        catch { return { result: failure("invalid_output", "Antigravity did not return structured JSON", sessionId, undefined, models), mutated }; }
      }
      const validated = request.outputSchema.safeParse(rawOutput);
      if (!validated.success) {
        return { result: failure("invalid_output", "Antigravity returned invalid structured output", sessionId, undefined, models), mutated };
      }
      return {
        result: {
          output: validated.data,
          ...(sessionId ? { sessionId } : {}),
          costUsd: 0,
          turns: typeof finalResult.num_turns === "number" ? finalResult.num_turns : 1,
          models,
        },
        mutated,
      };
    } catch {
      return {
        result: failure(request.signal.aborted ? "cancelled" : timedOut ? "timeout" : "unavailable", "Antigravity coding turn unavailable"),
        mutated,
      };
    } finally {
      clearTimeout(timeout);
      request.signal.removeEventListener("abort", abort);
      if (proc && proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGTERM");
        await Promise.race([
          new Promise<void>((resolve) => proc!.once("exit", () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 1_500)),
        ]);
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      }
      await bridge?.close();
      rmSync(controlDir, { recursive: true, force: true });
    }
  }
}
