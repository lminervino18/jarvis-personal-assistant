import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { ShipError, type ProjectShipper } from "../projects/project-shipper.js";
import { TaskService } from "./task-service.js";
import { TaskStore } from "./task-store.js";
import { WorkLayout } from "./workspace.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(ship: ProjectShipper["ship"]) {
  const root = mkdtempSync(join(tmpdir(), "jarvis-ship-"));
  dirs.push(root);
  const store = new TaskStore(openMigratedDatabase(":memory:", workMigrations));
  const service = new TaskService(store, new WorkLayout(root), { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 }, undefined, { ship } as ProjectShipper);
  const now = new Date("2026-11-25T12:00:00Z");
  const created = service.create({ title: "Agregar login", request: "Agregá login con GitHub", target: { kind: "github", repo: "owner/app", base: "main" } }, now);
  if (!created.ok) throw new Error(created.message);
  const evidence = { iteration: 1, changedFiles: ["a.ts"], diffStat: "1 file", diffPath: "/work/tasks/x/.runner/iteration-1.diff" };
  const report = { status: "done" as const, summary: "Listo", changes: [], commandsRun: [], deliverables: [], criteria: [], questions: [], approvalsNeeded: [], commitTitle: "feat(auth): add GitHub login" };
  store.update(created.task.id, { status: "ready", phase: null, iteration: 1, evidence, report }, now);
  return { service, store, now, taskId: created.task.id };
}

describe("shipping a project task", () => {
  it("opens the pull request in the background and shows its link on the card", async () => {
    const ship = vi.fn<ProjectShipper["ship"]>(async (_task, _kind, _title, onStep) => {
      onStep("push");
      return { kind: "pr", commit: "abc1234", url: "https://github.com/owner/app/pull/3", message: "Abrí el PR #3 en owner/app con la tarea #1." };
    });
    const { service, store, now, taskId } = setup(ship);
    expect(service.cardFor(taskId)).toMatchObject({ target: { kind: "github", repo: "owner/app" }, status: "ready" });

    expect(service.decide(taskId, "ship_new", undefined, now)).toMatchObject({ ok: false });
    expect(service.decide(taskId, "ship_pr", undefined, now)).toMatchObject({ ok: true, message: expect.stringContaining("abriendo el PR") });
    await vi.waitFor(() => expect(service.cardFor(taskId)?.publication).toMatchObject({ status: "published", url: "https://github.com/owner/app/pull/3" }));
    expect(ship).toHaveBeenCalledWith(expect.objectContaining({ id: taskId }), "pr", "feat(auth): add GitHub login", expect.any(Function), undefined, false, { resume: false });
    expect(store.events(taskId, 3).at(-1)).toMatchObject({ kind: "published", notify: true, message: expect.stringContaining("pull/3") });
    expect(store.activePublications()).toEqual([]);
  });

  it("records where it failed and lets the owner try again", async () => {
    const ship = vi.fn<ProjectShipper["ship"]>(async () => {
      throw new ShipError("push", "GitHub rechazó el push a main.");
    });
    const { service, now, taskId } = setup(ship);
    service.decide(taskId, "ship_main", undefined, now);
    await vi.waitFor(() => expect(service.cardFor(taskId)?.publication).toMatchObject({ status: "failed", step: "push", message: "GitHub rechazó el push a main." }));
    expect(service.decide(taskId, "ship_pr", undefined, now)).toMatchObject({ ok: true });
  });

  it("ships on its own once reviewed: onto the base branch only when the repository's instructions ask for it, as a pull request otherwise, new projects with a site", async () => {
    const ship = vi.fn<ProjectShipper["ship"]>(async (_task, kind) => ({ kind, commit: "abc1234", url: "https://example.test", message: "Listo." }));
    const { service, store, now, taskId } = setup(ship);
    const ready = (target: Parameters<TaskService["create"]>[0]["target"], destination?: { to: "base" | "pull_request"; reason: string }) => {
      const created = service.create({ title: "Otra", request: "Otro pedido largo", target }, now);
      if (!created.ok) throw new Error(created.message);
      const report = { ...store.require(taskId).report!, ...(destination ? { destination } : {}) };
      store.update(created.task.id, { status: "ready", phase: null, iteration: 1, evidence: store.require(taskId).evidence, report }, now);
      return created.task.id;
    };
    const direct = ready({ kind: "github", repo: "empresa/app", base: "develop" }, { to: "base", reason: "CONTRIBUTING.md: «pusheá directo a develop»" });
    const fresh = ready({ kind: "new", name: "mi-app" });

    service.autoPublish(now);
    await vi.waitFor(() => expect(ship).toHaveBeenCalledTimes(1));
    expect(ship.mock.calls[0]?.[1]).toBe("pr");
    await vi.waitFor(() => expect(service.cardFor(taskId)?.publication?.status).toBe("published"));

    service.autoPublish(now);
    await vi.waitFor(() => expect(service.cardFor(direct)?.publication?.status).toBe("published"));
    service.autoPublish(now);
    await vi.waitFor(() => expect(service.cardFor(fresh)?.publication?.status).toBe("published"));
    expect(ship.mock.calls.map((call) => call[1])).toEqual(["pr", "main", "new"]);

    service.autoPublish(now);
    expect(ship).toHaveBeenCalledTimes(3);
  });

  it("records a push onto a protected branch as the pull request it became", async () => {
    const ship = vi.fn<ProjectShipper["ship"]>(async () => ({ kind: "pr", commit: "abc1234", url: "https://github.com/owner/app/pull/4", message: "Abrí el PR #4. La rama main está protegida." }));
    const { service, now, taskId } = setup(ship);
    service.decide(taskId, "ship_main", undefined, now);
    await vi.waitFor(() => expect(service.cardFor(taskId)?.publication).toMatchObject({ status: "published", url: "https://github.com/owner/app/pull/4" }));
    expect(ship.mock.calls[0]?.[1]).toBe("main");
    expect(service.cardFor(taskId)?.publication?.message).toContain("protegida");
  });

  it("ends a shipment a restart cut as failed, saying it may have reached GitHub, so the next ones are not blocked", async () => {
    const ship = vi.fn<ProjectShipper["ship"]>(async (_task, kind) => ({ kind, commit: "abc1234", url: "https://example.test", message: "Listo." }));
    const { service, store, now, taskId } = setup(ship);
    const cut = store.createPublication(taskId, "feat(auth): add GitHub login", now, "pr")!;
    store.update(taskId, { status: "accepted" }, now);
    store.updatePublication(cut.id, { status: "running", step: "push" }, now);
    const other = service.create({ title: "Otra", request: "Otro pedido", target: { kind: "github", repo: "owner/web", base: "main" } }, now);
    if (!other.ok) throw new Error(other.message);
    store.update(other.task.id, { status: "ready", phase: null, iteration: 1, evidence: store.require(taskId).evidence, report: store.require(taskId).report }, now);
    service.autoPublish(now);
    expect(ship).not.toHaveBeenCalled();

    service.recoverShipments(now);
    expect(store.publication(taskId)).toMatchObject({ status: "failed", step: "push", message: expect.stringContaining("puede que haya llegado a GitHub") });
    expect(store.events(taskId, 1)[0]).toMatchObject({ kind: "publish_failed", notify: true });
    service.autoPublish(now);
    await vi.waitFor(() => expect(service.cardFor(other.task.id)?.publication?.status).toBe("published"));
    expect(ship).toHaveBeenCalledTimes(1);
  });

  it("gives a product Ovante ordered a review version each time it is reviewed, and production only when approved", async () => {
    const ship = vi.fn<ProjectShipper["ship"]>(async (_task, kind, _title, _onStep, _previous, _refused, options) => ({
      kind,
      commit: "abc1234",
      url: options?.stage === "preview" ? "https://landing-review.vercel.test" : "https://sol.example.test",
      repo: "owner/landing-sol",
      message: "Listo.",
    }));
    const { service, store, now, taskId } = setup(ship);
    const created = service.create({ title: "Landing", request: "Una landing sintética", target: { kind: "new", name: "landing-sol", domain: "sol.example.test" }, kind: "internal", source: "ovante" }, now);
    if (!created.ok) throw new Error(created.message);
    const id = created.task.id;
    const reviewed = () => store.update(id, { status: "ready", phase: null, iteration: 1, evidence: store.require(taskId).evidence, report: store.require(taskId).report }, now);
    const stages = () => store.publications(id).map((publication) => `${publication.stage}:${publication.status}`);
    store.update(taskId, { status: "cancelled" }, now);

    expect(service.shipStage(id, "production", now)).toMatchObject({ ok: false });
    reviewed();
    service.autoPublish(now);
    await vi.waitFor(() => expect(stages()).toEqual(["preview:published"]));
    service.autoPublish(now);
    expect(ship).toHaveBeenCalledTimes(1);
    expect(store.events(id, 5).every((event) => event.kind !== "published" || event.notify)).toBe(true);

    expect(service.feedback(created.task.ref, "Cambiá el horario", now)).toMatchObject({ ok: true });
    reviewed();
    service.autoPublish(new Date(now.getTime() + 1000));
    await vi.waitFor(() => expect(stages()).toEqual(["preview:published", "preview:published"]));
    expect(ship.mock.calls[1]?.[6]).toEqual({ stage: "preview", resume: true });

    expect(service.shipStage(id, "production", new Date(now.getTime() + 2000))).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(stages().at(-1)).toBe("production:published"));
    expect(store.publication(id)).toMatchObject({ url: "https://sol.example.test", repo: "owner/landing-sol" });
  });
});
