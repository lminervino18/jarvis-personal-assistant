import type { Card } from "@jarvis/contracts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { decodePng, encodePng } from "../images/png-codec.js";
import { fitText } from "../images/sticker.js";
import { toolsByName } from "./index.js";
import { runTool } from "./runner.js";
import type { AnyToolDefinition, ToolContext } from "./types.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(webpBytes = 40) {
  const db = openMigratedDatabase(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "jarvis-sticker-tool-"));
  dirs.push(dir);
  const attachments = new AttachmentStore(db, dir);
  const cards: Card[] = [];
  const execs: string[][] = [];
  const exec = async (_command: string, args: string[]) => {
    execs.push(args);
    writeFileSync(args[args.length - 1] as string, Buffer.alloc(webpBytes, 1));
    return { stdout: "", stderr: "" };
  };
  const ctx: ToolContext = {
    services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], attachments, exec },
    conversationId: "c1",
    turnId: "t1",
    now: () => new Date("2026-12-28T15:00:00Z"),
    security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
    emitCard: (card) => cards.push(card),
    emitPlayerCommand: () => {},
  };
  const data = new Uint8Array(30 * 30 * 4);
  for (let i = 0; i < 30 * 30; i++) data.set(i % 30 > 9 && i % 30 < 20 && Math.floor(i / 30) > 9 && Math.floor(i / 30) < 20 ? [200, 0, 0, 255] : [255, 255, 255, 255], i * 4);
  const photo = attachments.save({ name: "foto.png", mediaType: "image/png", data: encodePng({ width: 30, height: 30, data }) }, ctx.now())!;
  const call = (input: object) => runTool(ctx, toolsByName.get("sticker_make" as never) as AnyToolDefinition, input);
  return { ctx, cards, call, photo, attachments, db, execs };
}

describe("sticker_make", () => {
  it("returns a 512 draft with the text drawn, for the model only", async () => {
    const { call, photo, cards } = setup();
    const result = await call({ attachmentIds: [photo.id], removeBackground: true, text: "BUEN DÍA", textPosition: "bottom" });
    expect(result).toMatchObject({ ok: true, items: [{ final: false, images: [{ mediaType: "image/png" }] }] });
    const shown = decodePng(Buffer.from((result as { items: { images: { data: string }[] }[] }).items[0]!.images[0]!.data, "base64"));
    expect(shown.width).toBe(512);
    expect(cards).toEqual([]);
  });

  it("works with text only and with several images", async () => {
    const { call, photo } = setup();
    expect(await call({ text: "Gracias" })).toMatchObject({ ok: true });
    expect(await call({ attachmentIds: [photo.id, photo.id, photo.id], layout: "grid" })).toMatchObject({ ok: true });
  });

  it("saves the final WebP, shows it and refuses nothing to send or a draft with a destination", async () => {
    const { call, photo, cards, attachments, execs } = setup();
    const result = await call({ attachmentIds: [photo.id], text: "ok", final: true, name: "ok" });
    expect(result).toMatchObject({ ok: true, items: [{ final: true, name: "ok.sticker.webp" }] });
    expect(cards).toHaveLength(1);
    const id = (result as { items: { attachmentId: string }[] }).items[0]!.attachmentId;
    expect(attachments.get(id)?.mediaType).toBe("image/webp");
    expect(execs[0]).toContain("libwebp");
    expect(await call({})).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await call({ text: "x", sendTo: { to: "me" } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("lowers the quality until the sticker fits WhatsApp's limit, or says it is too heavy", async () => {
    const { call, execs } = setup(150 * 1024);
    expect(await call({ text: "pesado", final: true })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(execs).toHaveLength(5);
  });

  it("queues the sticker for the chat once, only when WhatsApp is connected", async () => {
    const { call, db } = setup();
    expect(await call({ text: "hola", final: true, sendTo: { to: "me" } })).toMatchObject({ ok: false, error: { code: "not_connected" } });
    db.prepare("INSERT OR REPLACE INTO wa_sync_state (source, status, last_event_at) VALUES ('baileys', 'connected', ?)").run("2026-12-28T15:00:00Z");
    const sent = await call({ text: "hola", final: true, sendTo: { to: "me" } });
    expect(sent).toMatchObject({ ok: true, items: [{ status: "queued" }] });
    await call({ text: "hola", final: true, sendTo: { to: "me" } });
    expect(db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE chat_jid = 'me' AND attachment_id IS NOT NULL").get()).toEqual({ n: 1 });
  });
});

describe("fitText", () => {
  it("breaks a long text into lines and keeps it inside the sticker", () => {
    const short = fitText("HOLA", "Anton");
    const long = fitText("QUE TENGAS UN MUY BUEN DIA", "Anton");
    expect(short.lines).toEqual(["HOLA"]);
    expect(long.lines.length).toBeGreaterThan(1);
    expect(long.size).toBeLessThan(short.size);
  });
});
