import type { Card } from "@jarvis/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { decodePng, encodePng } from "../images/png-codec.js";
import { toolsByName } from "./index.js";
import { runTool } from "./runner.js";
import type { AnyToolDefinition, ToolContext } from "./types.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup() {
  const db = openMigratedDatabase(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "jarvis-png-tool-"));
  dirs.push(dir);
  const attachments = new AttachmentStore(db, dir);
  const cards: Card[] = [];
  const ctx: ToolContext = {
    services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], attachments },
    conversationId: "c1",
    turnId: "t1",
    now: () => new Date("2026-12-08T15:00:00Z"),
    security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
    emitCard: (card) => cards.push(card),
    emitPlayerCommand: () => {},
  };
  const data = new Uint8Array(20 * 20 * 4).fill(255);
  data.set([10, 10, 10, 255], (10 * 20 + 10) * 4);
  const source = attachments.save({ name: "logo.png", mediaType: "image/png", data: encodePng({ width: 20, height: 20, data }) }, ctx.now())!;
  const call = (input: object) => runTool(ctx, toolsByName.get("png_edit" as never) as AnyToolDefinition, { attachmentId: source.id, ...input });
  return { ctx, cards, call, attachments };
}

describe("png_edit", () => {
  it("returns a draft preview for the model to look at, without showing anything to the owner", async () => {
    const { call, cards } = setup();
    const result = await call({ ops: [{ op: "remove_background", mode: "everywhere" }] });
    expect(result).toMatchObject({ ok: true, items: [{ final: false, width: 20, height: 20, backgroundDetected: "#ffffff", images: [{ mediaType: "image/png" }] }] });
    expect(cards).toEqual([]);
  });

  it("refuses a file that is not a picture", async () => {
    const { call, ctx } = setup();
    const doc = ctx.services.attachments!.save({ name: "a.pdf", mediaType: "application/pdf", data: Buffer.from("x") }, ctx.now())!;
    expect(await call({ ops: [], attachmentId: doc.id })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("saves the final PNG with transparency, shows it in the chat and refuses a missing or double source", async () => {
    const { call, cards, attachments } = setup();
    const result = await call({ ops: [{ op: "remove_background" }, { op: "trim" }], final: true, name: "logo sin fondo" });
    expect(result).toMatchObject({ ok: true, items: [{ final: true, width: 1, height: 1, name: "logo sin fondo.png" }] });
    expect(cards).toHaveLength(1);
    const saved = (result as { items: { attachmentId: string }[] }).items[0]!.attachmentId;
    expect(decodePng(attachments.read(saved)!.data).data[3]).toBe(255);
    expect(await call({ ops: [], attachmentId: undefined })).toMatchObject({ ok: false });
    const again = await call({ ops: [{ op: "remove_background" }, { op: "trim" }], final: true, name: "logo sin fondo" });
    expect(again).toMatchObject({ ok: true, items: [{ attachmentId: saved }] });
    expect(cards).toHaveLength(1);
  });
});
