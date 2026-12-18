import type { Project, ProjectStep } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { progressOf, recoveryOf, stateChanges, statusLine, stepError, stepTitle, toolOf } from "./view.js";

const now = new Date("2026-12-18T18:00:00Z");

function step(kind: ProjectStep["kind"], round: number, state: ProjectStep["state"], extra: Partial<ProjectStep> = {}): ProjectStep {
  return { id: `${kind}-${round}`, kind, round, state, current: false, models: [], findings: [], changes: [], files: [], links: [], checks: [], attempts: [], ...extra };
}

function project(state: Project["state"], steps: ProjectStep[], extra: Partial<Project> = {}): Project {
  return { id: "task:t1", kind: "task", ref: 4, title: "Informe", state, paused: false, createdAt: "2026-12-18T17:00:00Z", updatedAt: "2026-12-18T17:30:00Z", steps, approvals: [], history: [], actions: [], ...extra };
}

describe("project texts", () => {
  it("counts the steps done out of the steps known, and nothing else", () => {
    const steps = [step("plan", 1, "completed"), step("execute", 1, "running", { current: true }), step("review", 1, "pending")];
    expect(progressOf(project("running", steps))).toEqual({ done: 1, total: 3 });
    expect(progressOf(project("pending", []))).toEqual({ done: 0, total: 0 });
  });

  it("names repeated steps by round and an app step by the builder's words", () => {
    expect(stepTitle(step("review", 1, "completed"))).toBe("Revisar");
    expect(stepTitle(step("review", 2, "completed"))).toBe("Revisar · vuelta 2");
    expect(stepTitle(step("build", 3, "running", { title: "Guardar las respuestas" }))).toBe("Guardar las respuestas");
  });

  it("says who did a step from the shared registry", () => {
    expect(toolOf(step("review", 1, "completed", { models: ["claude-sonnet-5-5"] }))).toBe("Revisor independiente · claude-sonnet-5-5");
    expect(toolOf(step("publish", 1, "completed", { channel: "pr" }))).toBe("GitHub · pull request");
    expect(toolOf(step("plan", 1, "pending"))).toBe("Agente planificador");
  });

  it("says in words what each project is doing or waiting for", () => {
    const running = [step("plan", 1, "completed"), step("execute", 1, "running", { current: true })];
    expect(statusLine(project("running", running), now)).toBe("Trabajando: Ejecutar");
    expect(statusLine(project("running", running, { paused: true }), now)).toBe("Deteniéndose…");
    expect(statusLine(project("blocked", running, { blocker: { kind: "question", message: "¿Qué IVA?" } }), now)).toBe("Pregunta");
    expect(statusLine(project("failed", [step("execute", 2, "failed", { current: true })]), now)).toBe("Falló en Ejecutar · vuelta 2");
    expect(statusLine(project("completed", [], { finishedAt: "2026-12-18T17:45:00Z" }), now)).toBe("Terminado hoy a las 14:45");
    const waiting = project("pending", [step("execute", 1, "pending", { current: true, attempts: [{ state: "failed", startedAt: "2026-12-18T17:50:00Z", errorCode: "usage_limit" }] })], { retryAt: "2026-12-18T19:00:00Z" });
    expect(statusLine(waiting, now)).toBe("Sin cuota del plan; sigue sola hoy a las 16:00");
  });

  it("tells what followed an error from the attempts and the project's state", () => {
    const failed = { state: "failed" as const, startedAt: "2026-12-18T17:10:00Z", errorCode: "timeout", error: "tiempo" };
    const recovered = step("execute", 1, "completed", { attempts: [failed, { state: "completed", startedAt: "2026-12-18T17:12:00Z" }] });
    expect(recoveryOf(recovered, project("running", [recovered]), now)).toBe("Se recuperó sola después de un intento fallido.");
    expect(stepError(recovered)).toBe("Se pasó del tiempo: tiempo");

    const stuck = step("execute", 1, "failed", { current: true, attempts: [failed, failed] });
    expect(recoveryOf(stuck, project("failed", [stuck], { actions: ["retry"] }), now)).toBe("No se reintenta sola: podés reintentarla desde acá y sigue desde este paso.");
    const asked = step("plan", 2, "blocked", { current: true });
    expect(recoveryOf(asked, project("blocked", [asked], { blocker: { kind: "question" } }), now)).toBe("Contestale a JARVIS en el chat y sigue sola.");
    expect(recoveryOf(step("review", 1, "pending"), project("running", []), now)).toBeUndefined();
  });

  it("announces only the projects whose state changed", () => {
    const before = [project("running", []), { ...project("pending", []), id: "task:t2", title: "Otro" }];
    const after = [project("completed", []), { ...project("pending", []), id: "task:t2", title: "Otro" }, { ...project("running", []), id: "app:3", title: "Nueva" }];
    expect(stateChanges(before, after)).toBe("Informe: Completado");
  });
});
