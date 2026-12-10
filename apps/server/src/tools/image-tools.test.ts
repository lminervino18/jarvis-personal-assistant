import type { Card } from "@jarvis/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import type { ImageRequest } from "../images/image-service.js";
import { toolsByName } from "./index.js";
import { runTool } from "./runner.js";
import type { AnyToolDefinition, ToolContext } from "./types.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(security: ToolContext["security"]) {
  const db = openMigratedDatabase(":memory:");
  db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', ?, ?)").run("2026-12-10T15:00:00Z", "2026-12-10T15:00:00Z");
  const dir = mkdtempSync(join(tmpdir(), "jarvis-image-tool-"));
  dirs.push(dir);
  const attachments = new AttachmentStore(db, dir);
  const cards: Card[] = [];
  const started: ImageRequest[] = [];
  const ctx: ToolContext = {
    services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], attachments, images: { start: (request) => (started.push(request), "job") } },
    conversationId: "c1",
    turnId: "t1",
    now: () => new Date("2026-12-10T15:00:00Z"),
    security,
    emitCard: (card) => cards.push(card),
    emitPlayerCommand: () => {},
  };
  const photo = attachments.save({ name: "foto-whatsapp.jpg", mediaType: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff]) }, ctx.now())!;
  const call = (input: object) => runTool(ctx, toolsByName.get("image_create" as never) as AnyToolDefinition, input);
  return { call, cards, started, photo, attachments, ctx };
}

const afterWhatsApp = () => ({ tainted: true, taintSources: new Set(["whatsapp_get_file"]) });

describe("image_create", () => {
  it("makes an image from a WhatsApp photo without waiting for a confirmation", async () => {
    const { call, cards, started, photo } = setup(afterWhatsApp());
    const result = await call({ prompt: "Ponele un sombrero al de atrás", attachmentIds: [photo.id] });
    expect(result).toMatchObject({ ok: true, items: [{ status: "generating", references: 1 }] });
    expect(cards).toEqual([]);
    expect(started[0]).toMatchObject({ prompt: "Ponele un sombrero al de atrás", quality: "medium", format: "square", skipConfirmations: false });
    expect(started[0]?.references).toEqual([{ name: "foto-whatsapp.jpg", mediaType: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff]) }]);
  });

  it("shows what comes next in one card when it chains an action after untrusted content", async () => {
    const { call, cards, started } = setup(afterWhatsApp());
    const result = await call({ prompt: "Portada del reel", format: "portrait", then: "Agregala a la edición 7 como primer plano" });
    expect(result).toMatchObject({ ok: false, error: { code: "needs_confirmation" } });
    expect(started).toEqual([]);
    expect(cards[0]).toMatchObject({ kind: "confirm", title: "Crear imagen", details: expect.arrayContaining([{ label: "Después", value: "Agregala a la edición 7 como primer plano" }]) });
  });

  it("chains straight away from the owner's WhatsApp", async () => {
    const { call, started } = setup({ ...afterWhatsApp(), skipConfirmations: true });
    await call({ prompt: "Portada del reel", then: "Subila a Drive en Reels" });
    expect(started[0]).toMatchObject({ then: "Subila a Drive en Reels", skipConfirmations: true });
  });

  it("refuses references that are not images or are too many", async () => {
    const { call, attachments, ctx, photo } = setup({ tainted: false, taintSources: new Set() });
    const pdf = attachments.save({ name: "contrato.pdf", mediaType: "application/pdf", data: Buffer.from("%PDF") }, ctx.now())!;
    expect(await call({ prompt: "Un logo", attachmentIds: [pdf.id] })).toMatchObject({ ok: false, error: { code: "invalid_input", message: "«contrato.pdf» no es una imagen." } });
    expect(await call({ prompt: "Un logo", attachmentIds: [photo.id, photo.id, photo.id], transferIds: [photo.id, photo.id] })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
});
