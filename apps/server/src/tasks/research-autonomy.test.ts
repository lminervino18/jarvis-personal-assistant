import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { seedFixtureProjects } from "./controlled-scenario.js";
import { RESEARCH_FIX_ROUNDS, RESEARCH_SOURCE } from "./research.js";
import { ScriptedAgentBackend } from "./scripted-agent-backend.js";
import { defaultRunnerLimits, TaskRunner } from "./task-runner.js";
import { TaskStore } from "./task-store.js";
import { WorkLayout } from "./workspace.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const spec = { goal: "Buscar", deliverables: ["informe.md"], acceptanceCriteria: [{ id: "C1", text: "x", verification: "y" }], assumptions: [], blockingQuestions: ["¿Cuánto es el tope?"], externalEffects: [] };
const report = { status: "blocked", summary: "No pude leer", changes: [], commandsRun: [], deliverables: [], criteria: [], questions: ["¿Me pasás los resultados?"], approvalsNeeded: [] };
const verdict = { verdict: "blocked", summary: "Falta el dueño", criteria: [{ id: "C1", status: "fail", evidence: "sin leer" }], requiredChanges: [], checksRun: [] };

function run() {
  const workDir = mkdtempSync(join(tmpdir(), "jarvis-research-flow-"));
  dirs.push(workDir);
  seedFixtureProjects(workDir);
  const store = new TaskStore(openMigratedDatabase(join(workDir, "work.db"), workMigrations));
  const backend = new ScriptedAgentBackend({ planner: () => ({ output: spec }), executor: () => ({ output: report }), reviewer: () => ({ output: verdict }) });
  const runner = new TaskRunner({ store, layout: new WorkLayout(workDir), backend, limits: { ...defaultRunnerLimits }, log: { info: () => {}, warn: () => {}, error: () => {} }, timezone: "America/Argentina/Buenos_Aires", now: () => new Date("2026-12-31T15:00:00Z") });
  const task = store.create({ title: "Alquileres", request: "buscá deptos", source: RESEARCH_SOURCE, kind: "deliverable", budgetUsd: 5 }, new Date("2026-12-31T15:00:00Z"));
  return { store, runner, backend, id: task.id };
}

describe("a deep search never waits for the owner", () => {
  it("ignores the planner's questions, a blocked executor and a blocked reviewer, and delivers after the fix rounds", async () => {
    const { store, runner, backend, id } = run();
    await runner.runUntilIdle();
    const task = store.require(id);
    expect(task.status).toBe("ready");
    expect(task.blocker ?? null).toBeNull();
    expect(task.spec?.blockingQuestions).toEqual([]);
    expect(backend.calls.filter((call) => call.role === "reviewer")).toHaveLength(RESEARCH_FIX_ROUNDS + 1);
  });
});
