import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StudioRequest, type Card } from "@jarvis/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { projectsView } from "../deliverables/projects-view.js";
import { openMigratedDatabase } from "../db/database.js";
import { studioApprove, studioBrand, studioControl, studioCreate, studioRevise, studioSamples, studioStatus } from "../tools/studio-tools.js";
import type { ToolContext } from "../tools/types.js";
import { logoPlan } from "./studio-samples.js";
import { StudioStore } from "./studio-store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-12-21T12:00:00Z");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-studio-"));
  dirs.push(dir);
  const db = openMigratedDatabase(join(dir, "jarvis.db"));
  const store = new StudioStore(db);
  const cards: Card[] = [];
  const ctx: ToolContext = {
    services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], attachments: new AttachmentStore(db, join(dir, "attachments")), studio: store, ownerName: "Loren" },
    conversationId: "c1",
    turnId: "t1",
    now: () => NOW,
    security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
    emitCard: (card) => cards.push(card),
    emitPlayerCommand: () => {},
  };
  return { ctx, store, cards };
}

const request = (text: string) => StudioRequest.parse({ request: text });

describe("studio tools", () => {
  it("queues a request without a plan so the worker plans it, and shows the card", async () => {
    const { ctx, store, cards } = setup();
    const result = await studioCreate.execute(ctx, { ...request("haceme un reel de 15 segundos"), plan: undefined });
    expect(result.ok).toBe(true);
    expect(store.list(5)).toHaveLength(1);
    expect(store.list(5)[0]!.status).toBe("queued");
    expect(cards[0]!.kind).toBe("studio");
  });

  it("rejects a plan that uses a file that does not exist", async () => {
    const { ctx, store } = setup();
    const plan = logoPlan();
    plan.scenes[0]!.layers.push({ id: "foto", type: "image", attachmentId: "5b0b27b6-6d3f-4d2c-8d6f-1f1a1c0d5f10" } as never);
    const result = await studioCreate.execute(ctx, { ...request("con una foto"), plan });
    expect(result.ok).toBe(false);
    expect(store.list(5)).toHaveLength(0);
  });

  it("revises into a new version that keeps the parent and replaces what was still working", async () => {
    const { ctx, store } = setup();
    const created = store.create({ request: request("logo"), plan: logoPlan(), review: false }, "Lorenzo+Juan", "Loren", NOW);
    const result = await studioRevise.execute(ctx, { studioId: created.studioId, instruction: "hacelo más corto", keepScenes: ["apertura"] });
    expect(result.ok).toBe(true);
    expect(store.version(created.studioId)!.version).toBe(2);
    expect(store.version(created.studioId, 1)!.status).toBe("cancelled");
    expect(store.version(created.studioId)!.keep).toEqual(["apertura"]);
  });

  it("approves only a draft and controls cancel and retry", async () => {
    const { ctx, store } = setup();
    const created = store.create({ request: request("logo"), plan: logoPlan(), review: true }, "Lorenzo+Juan", "Loren", NOW);
    expect((await studioApprove.execute(ctx, { studioId: created.studioId })).ok).toBe(false);
    store.claimNext(NOW, 60_000);
    expect(store.hold(created.studioId, 1, NOW)).toBe(true);
    expect((await studioApprove.execute(ctx, { studioId: created.studioId })).ok).toBe(true);
    expect((await studioControl.execute(ctx, { studioId: created.studioId, action: "cancel" })).ok).toBe(true);
    expect((await studioControl.execute(ctx, { studioId: created.studioId, action: "retry" })).ok).toBe(true);
    expect((await studioStatus.execute(ctx, { studioId: created.studioId, includePlan: true })).ok).toBe(true);
  });

  it("reads a version saved with the removed Piper voice as the natural voice", () => {
    const { ctx, store } = setup();
    const { studioId } = store.create({ request: request("un reel narrado"), plan: logoPlan(), review: false }, "Reel", "Loren", NOW);
    ctx.services.db.prepare("UPDATE studio_versions SET request_json = json_set(request_json, '$.voice', 'piper'), plan_json = json_set(plan_json, '$.audio.voice', 'piper') WHERE studio_id = ?").run(studioId);
    const version = store.version(studioId)!;
    expect([version.request.voice, version.plan?.audio.voice]).toEqual(["natural", "natural"]);
  });

  it("keeps the brand and merges what is set later", async () => {
    const { ctx } = setup();
    await studioBrand.execute(ctx, { action: "set", brand: { name: "Lorenzo+Juan", facts: ["Estudio de dos"], palette: { accent: "#ff7a3d" } } });
    await studioBrand.execute(ctx, { action: "set", brand: { tone: "directo" } });
    const brand = await studioBrand.execute(ctx, { action: "get" });
    expect(JSON.stringify(brand)).toContain("Estudio de dos");
    expect(JSON.stringify(brand)).toContain("directo");
  });

  it("queues the samples and holds the edit until the first one is ready", async () => {
    const { ctx, store } = setup();
    const result = await studioSamples.execute(ctx, { which: ["logo", "edit"] });
    expect(result.ok).toBe(true);
    expect(store.list(10)).toHaveLength(1);
    expect(JSON.stringify(result)).toContain("necesita");
  });

  it("lists studio videos in Proyectos with their stage", () => {
    const { store } = setup();
    const created = store.create({ request: request("logo"), plan: logoPlan(), review: true }, "Lorenzo+Juan", "Loren", NOW);
    store.claimNext(NOW, 60_000);
    store.hold(created.studioId, 1, NOW);
    const view = projectsView({ studio: store }, true);
    expect(view.projects[0]).toMatchObject({ kind: "studio", state: "waiting" });
  });
});

describe("studio attachments and routes", () => {
  it("only lets a plan use files of the request, the brand or the previous version", async () => {
    const { ctx, store } = setup();
    const stored = ctx.services.attachments!.save({ name: "foto.png", mediaType: "image/png", data: Buffer.from("x") }, NOW)!;
    const plan = logoPlan();
    plan.scenes[0]!.layers.push({ id: "foto", type: "image", attachmentId: stored.id, w: 30, fit: "contain", radius: 0 } as never);
    const refused = await studioCreate.execute(ctx, { ...request("con una foto"), plan });
    expect(refused.ok).toBe(false);
    const allowed = await studioCreate.execute(ctx, { ...StudioRequest.parse({ request: "con una foto", attachmentIds: [stored.id] }), plan });
    expect(allowed.ok).toBe(true);
    expect(store.list(5)).toHaveLength(1);
  });
});
