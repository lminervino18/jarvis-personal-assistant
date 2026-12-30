import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolSuccess } from "@jarvis/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { toolsByName } from "../tools/index.js";
import { runTool } from "../tools/runner.js";
import type { AnyToolDefinition, ToolContext } from "../tools/types.js";
import type { AgentRunRequest } from "./agent-backend.js";
import { decideToolUse } from "./agent-policy.js";
import { ClaudeAgentBackend, type ClaudeAgentConfig } from "./claude-agent-backend.js";
import { executorPrompt, plannerPrompt, reviewerPrompt } from "./prompts.js";
import { RESEARCH_SOURCE, RESEARCHER } from "./research.js";
import { TaskSpec, type ExecutionReport, type TaskEvidence } from "./schemas.js";
import { TaskService } from "./task-service.js";
import { TaskStore } from "./task-store.js";
import { WorkLayout } from "./workspace.js";

const NOW = new Date("2026-12-30T12:00:00Z");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const workDir = mkdtempSync(join(tmpdir(), "jarvis-research-"));
  dirs.push(workDir);
  mkdirSync(join(workDir, "projects", "jarvis"), { recursive: true });
  writeFileSync(join(workDir, "projects", "jarvis", "CONTEXT.md"), "JARVIS\n");
  const store = new TaskStore(openMigratedDatabase(":memory:", workMigrations));
  const service = new TaskService(store, new WorkLayout(workDir), { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 });
  const ctx: ToolContext = {
    services: { db: openMigratedDatabase(":memory:"), timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], tasks: service },
    conversationId: "conv-1",
    turnId: "turn-1",
    now: () => NOW,
    security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
    emitCard: () => {},
    emitPlayerCommand: () => {},
  };
  ctx.services.db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES ('conv-1', ?, ?)").run(NOW.toISOString(), NOW.toISOString());
  const tool = (input: object) => runTool(ctx, toolsByName.get("task_create") as AnyToolDefinition, input);
  return { service, store, tool };
}

const REQUEST = "Investigame todos los departamentos de un ambiente en Núñez, Belgrano y Palermo con expensas hasta 900.000 en total";

describe("task_create with research", () => {
  it("stores a deep search as a deliverable of the research source", async () => {
    const { store, tool } = setup();
    const result = await tool({ title: "Deptos de un ambiente", request: REQUEST, research: true });
    expect(result.ok).toBe(true);
    const ref = (result as ToolSuccess<{ ref: number }>).items[0]?.ref as number;
    const task = store.getByRef(ref);
    expect(task).toMatchObject({ source: RESEARCH_SOURCE, kind: "deliverable" });
  });

  it("keeps an ordinary task as it was and refuses a search that also names a repository or project", async () => {
    const { store, tool } = setup();
    const plain = await tool({ title: "Una tarea", request: "Hacé algo en el proyecto", project: "jarvis" });
    expect(store.getByRef((plain as ToolSuccess<{ ref: number }>).items[0]?.ref as number)?.source).toBe("manual");
    const mixed = await tool({ title: "Deptos", request: REQUEST, research: true, project: "jarvis" });
    expect(mixed).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
});

describe("research prompts", () => {
  const created = (source: string) => {
    const outcome = setup().service.create({ title: "Deptos", request: REQUEST, source }, NOW);
    if (!outcome.ok) throw new Error(outcome.message);
    return outcome.task;
  };
  const spec: TaskSpec = { goal: "Deptos", deliverables: ["informe.md"], acceptanceCriteria: [{ id: "C1", text: "Cubre Zonaprop", verification: "informe.md" }], assumptions: [], blockingQuestions: [], externalEffects: [] };
  const report: ExecutionReport = { status: "done", summary: "x", changes: [], commandsRun: [], deliverables: [], criteria: [], questions: [], approvalsNeeded: [] };
  const evidence: TaskEvidence = { iteration: 1, changedFiles: ["informe.md"], diffStat: "", baseline: "x", head: "y" } as never;

  it("gives a deep search its own planner, executor and reviewer", () => {
    const research = created(RESEARCH_SOURCE);
    expect(plannerPrompt(research)).toContain("investigación profunda");
    expect(executorPrompt(research, spec, [])).toContain(`"${RESEARCHER}"`);
    expect(executorPrompt(research, spec, [])).toContain("r.jina.ai");
    expect(reviewerPrompt(research, spec, report, evidence, "")).toContain("fila por fila");
  });

  it("leaves every other task with the usual prompts", () => {
    const plain = created("manual");
    expect(plannerPrompt(plain)).not.toContain("investigación profunda");
    expect(executorPrompt(plain, spec, [])).not.toContain(RESEARCHER);
  });
});

describe("researcher subagents", () => {
  const config: ClaudeAgentConfig = {
    models: { planner: "claude-sonnet-5-5", executor: "claude-sonnet-5-5", reviewer: "claude-sonnet-5-5" },
    subagentModel: "claude-haiku-5-5",
    effort: { planner: "medium", executor: "medium", reviewer: "medium" },
    maxTurns: { planner: 20, executor: 160, reviewer: 40 },
    timeoutMs: 30 * 60_000,
    allowedFamilies: ["sonnet", "haiku"],
    allowedDomains: ["github.com"],
    bash: true,
    sandboxRequired: false,
    weakerNestedSandbox: false,
  };
  const request = (research: boolean, role: AgentRunRequest["role"] = "executor"): AgentRunRequest => ({
    role,
    taskId: "t1",
    prompt: "x",
    dirs: { cwd: "/tmp/w/work", readable: [], forbiddenRoot: "/tmp/w" },
    outputSchema: TaskSpec,
    signal: new AbortController().signal,
    ...(research ? { research } : {}),
  });
  const options = (req: AgentRunRequest) =>
    (new ClaudeAgentBackend(config) as unknown as { options(account: string, req: AgentRunRequest, controller: AbortController): { agents?: Record<string, { tools: string[] }>; maxTurns: number; sandbox: { network: { allowedDomains: string[] } } } }).options("main", req, new AbortController());

  it("adds a researcher with web tools, more turns and the browser reader only to a deep search's executor", () => {
    const deep = options(request(true));
    expect(Object.keys(deep.agents ?? {}).sort()).toEqual(["explorer", RESEARCHER]);
    expect(deep.agents?.[RESEARCHER]?.tools).toEqual(expect.arrayContaining(["WebSearch", "WebFetch", "Write"]));
    expect(deep.maxTurns).toBe(300);
    expect(deep.sandbox.network.allowedDomains).toContain("r.jina.ai");
    const plain = options(request(false));
    expect(Object.keys(plain.agents ?? {})).toEqual(["explorer"]);
    expect(plain.maxTurns).toBe(160);
    expect(plain.sandbox.network.allowedDomains).toEqual(["github.com"]);
    expect(options(request(true, "reviewer")).agents).toBeUndefined();
    expect(options(request(true, "reviewer")).sandbox.network.allowedDomains).toEqual(["github.com"]);
  });

  it("lets the policy delegate to the researcher only when it is declared", () => {
    const policy = {
      cwd: "/tmp/w/work",
      allowedTools: new Set(["Agent"]),
      readRoots: ["/tmp/w/work"],
      writeRoots: ["/tmp/w/work"],
      forbiddenRoot: "/tmp/w",
      isAllowedModel: () => true,
    };
    const call = { description: "buscar", prompt: "buscá", subagent_type: RESEARCHER, run_in_background: false };
    expect(decideToolUse({ ...policy, subagents: new Set(["explorer"]) }, "Agent", call).allow).toBe(false);
    expect(decideToolUse({ ...policy, subagents: new Set(["explorer", RESEARCHER]) }, "Agent", call).allow).toBe(true);
  });
});
