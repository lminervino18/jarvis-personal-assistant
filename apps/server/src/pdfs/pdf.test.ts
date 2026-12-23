import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, ToolResult } from "@jarvis/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { toolsByName } from "../tools/index.js";
import { runTool } from "../tools/runner.js";
import type { AnyToolDefinition, ToolContext } from "../tools/types.js";
import { axisRange, chartSvg, formatValue, niceStep } from "./charts.js";
import { pageCount, renderPdf } from "./pdf-document.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("charts", () => {
  it("picks round axes: bars from zero, lines around their values", () => {
    expect([niceStep(59), niceStep(0.3), niceStep(1800)]).toEqual([100, 0.5, 2000]);
    expect(axisRange([142, 158, 214, 236], true)).toEqual({ min: 0, max: 400, step: 100 });
    expect(axisRange([142, 168, 220], false)).toEqual({ min: 100, max: 300, step: 50 });
    expect(axisRange([-5, 10], true)).toEqual({ min: -5, max: 15, step: 5 });
  });

  it("writes values the way people read them", () => {
    expect([formatValue(142, "US$"), formatValue(42, "%"), formatValue(1500, "km"), formatValue(2.5)]).toEqual(["US$ 142", "42%", "1.500 km", "2,5"]);
  });

  it("draws text safely and the pie with its shares", () => {
    const svg = chartSvg({ type: "chart", kind: "pie", labels: ["<script>", "Otro"], series: [{ name: "Gasto", values: [30, 10] }] });
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).not.toContain("<script>");
    expect(svg).toContain(">75%<");
    expect(chartSvg({ type: "chart", kind: "line", labels: ["a", "b"], series: [{ name: "x", values: [1, 2] }, { name: "y", values: [2, 1] }] })).toContain("<polyline");
  });
});

describe("pdf_create", () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-pdf-"));
    dirs.push(dir);
    const db = openMigratedDatabase(":memory:");
    const attachments = new AttachmentStore(db, dir);
    const cards: Card[] = [];
    const ctx: ToolContext = {
      services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], attachments, ownerName: "Loren" },
      conversationId: "c1",
      turnId: "t1",
      now: () => new Date("2026-11-26T15:00:00Z"),
      security: { tainted: true, taintSources: new Set(["WebSearch"]), authorizeWrite: async (name) => name === "pdf_create" },
      emitCard: (card) => cards.push(card),
      emitPlayerCommand: () => {},
    };
    const call = (input: object) => runTool(ctx, toolsByName.get("pdf_create") as AnyToolDefinition, input);
    return { attachments, cards, call };
  }

  it("leaves a real PDF in the chat, even after a web search, ready to send", async () => {
    const { attachments, cards, call } = setup();
    const result = (await call({
      title: "Vuelos baratos a Bariloche",
      blocks: [
        { type: "note", text: "La más barata: US$ 142." },
        { type: "table", columns: ["Aerolínea", "Precio"], rows: [["Flybondi", "US$ 142"]] },
        { type: "chart", kind: "bar", labels: ["Flybondi"], series: [{ name: "Precio", values: [142] }], unit: "US$" },
        { type: "link", text: "Flybondi", url: "https://flybondi.com" },
      ],
    })) as ToolResult<{ attachmentId: string; name: string; pages: number }>;
    expect(result).toMatchObject({ ok: true, items: [{ name: "Vuelos baratos a Bariloche.pdf", pages: 1 }] });
    const id = result.ok ? result.items[0]!.attachmentId : "";
    const stored = attachments.read(id);
    expect(stored?.attachment.mediaType).toBe("application/pdf");
    expect(stored?.data.subarray(0, 5).toString()).toBe("%PDF-");
    expect(cards).toEqual([expect.objectContaining({ kind: "attachment", attachmentId: id, mediaType: "application/pdf" })]);
  });

  it("refuses photos the PDF cannot carry and links that are not web pages", async () => {
    const { attachments, call } = setup();
    const gif = attachments.save({ name: "risa.gif", mediaType: "image/gif", data: Buffer.from("GIF89a") }, new Date())!;
    expect(await call({ title: "x", blocks: [{ type: "image", attachmentId: gif.id }] })).toMatchObject({ ok: false, error: { message: "«risa.gif» no es JPEG ni PNG: el PDF no puede llevarla." } });
    expect(await call({ title: "x", blocks: [{ type: "link", text: "x", url: "javascript:alert(1)" }] })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("breaks pages where asked and signs the end", async () => {
    const pdf = await renderPdf({ title: "Dos páginas", ownerName: "Loren", date: "26 de noviembre de 2026", images: new Map(), blocks: [{ type: "text", text: "Uno" }, { type: "pagebreak" }, { type: "text", text: "Dos" }] });
    expect(pageCount(pdf)).toBe(2);
  });
});

describe("pdf_edit and branding", () => {
  async function pdfOf(pages: number): Promise<Buffer> {
    const { PDFDocument } = await import("pdf-lib");
    const document = await PDFDocument.create();
    for (let index = 0; index < pages; index += 1) document.addPage([200 + index, 300]);
    return Buffer.from(await document.save());
  }

  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-pdf-"));
    dirs.push(dir);
    const db = openMigratedDatabase(":memory:");
    const attachments = new AttachmentStore(db, dir);
    const ctx: ToolContext = {
      services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], attachments, ownerName: "Loren" },
      conversationId: "c1",
      turnId: "t1",
      now: () => new Date("2026-11-26T15:00:00Z"),
      security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
      emitCard: () => {},
      emitPlayerCommand: () => {},
    };
    const call = (name: "pdf_edit" | "chat_files", input: object) => runTool(ctx, toolsByName.get(name) as AnyToolDefinition, input);
    return { attachments, call };
  }

  const widths = async (data: Buffer) => {
    const { PDFDocument } = await import("pdf-lib");
    return (await PDFDocument.load(data)).getPages().map((page) => Math.round(page.getWidth()));
  };

  it("leaves no brand unless asked", async () => {
    const input = { title: "Hola", ownerName: "Loren", date: "26 de noviembre de 2026", images: new Map(), blocks: [{ type: "text" as const, text: "Uno" }] };
    const plain = (await renderPdf(input)).toString("latin1");
    expect(plain).not.toContain("Hecho por Jarvis");
    expect(plain).not.toContain("J.A.R.V.I.S");
    expect(pageCount(await renderPdf({ ...input, showTitle: false }))).toBe(1);
  });

  it("merges, keeps pages, removes pages and puts photos on a page", async () => {
    const { attachments, call } = setup();
    const now = new Date();
    const a = attachments.save({ name: "a.pdf", mediaType: "application/pdf", data: await pdfOf(3) }, now)!;
    const b = attachments.save({ name: "b.pdf", mediaType: "application/pdf", data: await pdfOf(2) }, now)!;
    const merged = (await call("pdf_edit", { parts: [{ attachmentId: a.id, without: "1" }, { attachmentId: b.id, pages: "último" }] })) as ToolResult<{ attachmentId: string; pages: number }>;
    expect(merged).toMatchObject({ ok: true, items: [{ pages: 3 }] });
    const id = merged.ok ? merged.items[0]!.attachmentId : "";
    expect(await widths(attachments.read(id)!.data)).toEqual([201, 202, 201]);
    const tail = (await call("pdf_edit", { parts: [{ attachmentId: a.id, pages: "2-" }] })) as ToolResult<{ pages: number }>;
    expect(tail).toMatchObject({ ok: true, items: [{ pages: 2 }] });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const photo = attachments.save({ name: "foto.png", mediaType: "image/png", data: png }, now)!;
    expect(await call("pdf_edit", { parts: [{ attachmentId: photo.id }, { attachmentId: b.id, rotate: 90 }] })).toMatchObject({ ok: true, items: [{ pages: 3 }] });
  });

  it("says why a page range cannot be used", async () => {
    const { attachments, call } = setup();
    const a = attachments.save({ name: "a.pdf", mediaType: "application/pdf", data: await pdfOf(2) }, new Date())!;
    expect(await call("pdf_edit", { parts: [{ attachmentId: a.id, pages: "5" }] })).toMatchObject({ ok: false, error: { message: "«a.pdf» tiene 2 páginas; no existe la 5." } });
    expect(await call("pdf_edit", { parts: [{ attachmentId: a.id, without: "1-2" }] })).toMatchObject({ ok: false, error: { message: "De «a.pdf» no queda ninguna página." } });
  });

  it("lists the newest chat files, scans included, and reads one", async () => {
    const { attachments, call } = setup();
    attachments.save({ name: "Escaneo 2026-12-23 09.35.pdf", mediaType: "application/pdf", data: Buffer.from("%PDF-1.4") }, new Date("2026-12-23T12:35:00Z"));
    attachments.save({ name: "foto.png", mediaType: "image/png", data: Buffer.from("x") }, new Date("2026-12-23T12:40:00Z"));
    const all = (await call("chat_files", {})) as ToolResult<{ name: string }>;
    expect(all.ok && all.items.map((item) => item.name)).toEqual(["foto.png", "Escaneo 2026-12-23 09.35.pdf"]);
    const scans = (await call("chat_files", { search: "Escaneo" })) as ToolResult<{ attachmentId: string; name: string }>;
    expect(scans.ok && scans.items).toHaveLength(1);
    const id = scans.ok ? scans.items[0]!.attachmentId : "";
    expect(await call("chat_files", { attachmentId: id })).toMatchObject({ ok: true, items: [{ attachmentId: id }] });
  });
});
