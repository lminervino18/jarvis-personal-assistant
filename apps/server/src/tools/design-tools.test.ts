import type { Card } from "@jarvis/contracts";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { DesignReviewQueue } from "../design/review-queue.js";
import { encodePng } from "../images/png-codec.js";
import { toolsByName } from "./index.js";
import { runTool } from "./runner.js";
import type { AnyToolDefinition, ToolContext } from "./types.js";

const claim = async (reviews: DesignReviewQueue, now: Date) => {
  for (let tries = 0; tries < 100; tries += 1) {
    const job = reviews.claimNext(now);
    if (job) return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("no review was queued");
};

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const typst = process.env.TYPST_BIN ?? "typst";
const hasTypst = spawnSync(typst, ["--version"]).status === 0;

const copyingExec = async (_file: string, args: string[]) => {
  copyFileSync(args[args.indexOf("-i") + 1]!, args[args.length - 1]!);
  return { stdout: "", stderr: "" };
};

function setup() {
  const db = openMigratedDatabase(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "jarvis-design-"));
  dirs.push(dir);
  const attachments = new AttachmentStore(db, dir);
  const reviews = new DesignReviewQueue(db, join(dir, "reviews"));
  const cards: Card[] = [];
  const ctx: ToolContext = {
    services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], attachments, designReviews: reviews, exec: copyingExec },
    conversationId: "c1",
    turnId: randomUUID(),
    now: () => new Date("2026-12-24T15:00:00Z"),
    security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
    emitCard: (card) => cards.push(card),
    emitPlayerCommand: () => {},
  };
  const call = (name: string, input: object) => runTool(ctx, toolsByName.get(name as never) as AnyToolDefinition, input);
  return { ctx, cards, call, attachments, reviews, db };
}

const FLYER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350"><rect width="1080" height="1350" fill="#112233"/><text x="80" y="300" font-family="Poppins" font-weight="700" font-size="120" fill="#FFFFFF">Gran apertura</text><text x="80" y="420" font-family="Inter" font-size="44" fill="#F4B942">Sábado 20 hs</text></svg>`;

describe("flyer_render", () => {
  it("draws a draft for the model to look at without showing it to the owner", async () => {
    const { call, cards } = setup();
    const result = await call("flyer_render", { name: "apertura", format: "post-4x5", svg: FLYER, scale: 2, final: false });
    expect(result).toMatchObject({ ok: true, items: [{ final: false, canvas: "1080×1350", images: [{ mediaType: "image/png" }] }] });
    expect(cards).toEqual([]);
  });

  it("only complains about colors and fonts when the request brings a brand", async () => {
    const { call } = setup();
    const free = await call("flyer_render", { name: "aa", format: "cuadrado", svg: FLYER.replace("1350", "1080").replace("0 0 1080 1080", "0 0 1080 1080"), scale: 1, final: false });
    expect((free as { items: { warnings: string[] }[] }).items[0]!.warnings.join(" ")).not.toMatch(/paleta|marca/);
    const branded = await call("flyer_render", { name: "aa", format: "post-4x5", svg: FLYER, brand: { background: "#112233", accent: "#00AA00", displayFont: "Fraunces" }, scale: 1, final: false });
    const warnings = (branded as { items: { warnings: string[] }[] }).items[0]!.warnings.join(" ");
    expect(warnings).toContain("#F4B942");
    expect(warnings).toContain("Poppins");
  });

  it("saves the PNG and the editable SVG when final and puts the owner's photo inside", async () => {
    const { call, cards, attachments, ctx } = setup();
    const photo = attachments.save({ name: "foto.png", mediaType: "image/png", data: encodePng({ width: 4, height: 4, data: new Uint8Array(64).fill(200) }) }, ctx.now())!;
    const svg = FLYER.replace("</svg>", `<image href="attach:${photo.id}" x="0" y="600" width="1080" height="700"/></svg>`);
    const result = await call("flyer_render", { name: "con foto", format: "post-4x5", svg, scale: 1, final: true });
    expect(result).toMatchObject({ ok: true, items: [{ final: true, png: { name: "con foto.png" }, svg: { name: "con foto.svg" } }] });
    expect(cards).toHaveLength(2);
    const saved = (result as { items: { svg: { attachmentId: string } }[] }).items[0]!.svg.attachmentId;
    expect(attachments.read(saved)!.data.toString("utf8")).toContain("data:image/png;base64,");
  });

  it("accepts url() with quotes or spaces to a local id", async () => {
    const { call } = setup();
    const gradient = FLYER.replace("</svg>", `<defs><linearGradient id="g"><stop offset="0" stop-color="#112233"/></linearGradient></defs><rect width="10" height="10" fill="url('#g')"/><rect width="10" height="10" fill="url( #g)"/></svg>`);
    expect(await call("flyer_render", { name: "gradiente", format: "post-4x5", svg: gradient, scale: 1, final: false })).toMatchObject({ ok: true });
    expect(await call("flyer_render", { name: "gradiente", format: "post-4x5", svg: FLYER.replace("</svg>", '<rect width="1" height="1" fill="url(https://x.test/a.png)"/></svg>'), scale: 1, final: false })).toMatchObject({ ok: false });
  });

  it("says in words when a referenced photo is missing and refuses scripts", async () => {
    const { call } = setup();
    const missing = FLYER.replace("</svg>", '<image href="attach:00000000-0000-4000-8000-000000000000" width="10" height="10"/></svg>');
    expect(await call("flyer_render", { name: "xx", format: "post-4x5", svg: missing, scale: 1, final: false })).toMatchObject({ ok: false, error: { code: "not_found" } });
    const script = FLYER.replace("</svg>", "<script>alert(1)</script></svg>");
    expect(await call("flyer_render", { name: "xx", format: "post-4x5", svg: script, scale: 1, final: false })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
});

describe("document_render", () => {
  it.skipIf(!hasTypst)("builds a PDF with the brand's colors and shows its pages", async () => {
    process.env.TYPST_BIN = typst;
    const { call, cards } = setup();
    const source = '#import "estudio.typ": *\n#show: estudio\n#portada("Propuesta", subtitulo: "Para Ana")\n= Hola\n#tarjeta("Uno", [Texto])\n#precio("Diseño", "USD 100")';
    const draft = await call("document_render", { name: "propuesta", typst: source, brand: { accent: "#8C6A4F", background: "#EFE7DB", displayFont: "DM Serif Display", bodyFont: "Poppins" }, final: false });
    expect(draft).toMatchObject({ ok: true, items: [{ final: false, pages: 2, images: [{ mediaType: "image/png" }, { mediaType: "image/png" }] }] });
    expect(cards).toEqual([]);
    const done = await call("document_render", { name: "propuesta", typst: source, final: true });
    expect(done).toMatchObject({ ok: true, items: [{ final: true, pdf: { name: "propuesta.pdf" } }] });
    expect(cards).toHaveLength(1);
  });

  it.skipIf(!hasTypst)("explains a Typst error and refuses external packages", async () => {
    process.env.TYPST_BIN = typst;
    const { call } = setup();
    expect(await call("document_render", { name: "xx", typst: "#nada-existe(", final: false })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await call("document_render", { name: "xx", typst: '#import "@preview/cetz:0.3.0": canvas', final: false })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
});

describe("page_review", () => {
  const html = `<!doctype html><html><body><section class="slide">${"x".repeat(60)}</section></body></html>`;

  it("waits for the video container and returns the screenshots it left", async () => {
    const { call, reviews, ctx } = setup();
    const pending = call("page_review", { html, screen: "celular", mode: "scroll", final: false });
    const job = await claim(reviews, ctx.now());
    expect(job).toMatchObject({ viewports: ["celular"], mode: "scroll" });
    reviews.complete(job.id, [{ viewport: "celular", problems: ["Hay scroll horizontal"], shots: [{ label: "inicio", png: Buffer.from("png") }] }], ctx.now());
    expect(await pending).toMatchObject({ ok: true, items: [{ final: false, views: [{ screen: "celular", shots: ["inicio"], problems: ["Hay scroll horizontal"] }], images: [{ mediaType: "image/png" }] }] });
    expect(reviews.outcome(job.id)).toBeUndefined();
  });

  it("reports a failed review, saves the page when final and refuses outside resources", async () => {
    const { call, reviews, ctx, cards } = setup();
    const failed = call("page_review", { html, screen: "celular", mode: "slides", final: false });
    reviews.fail((await claim(reviews, ctx.now())).id, "Este servidor no tiene navegador para revisar páginas.", ctx.now());
    expect(await failed).toMatchObject({ ok: false, error: { message: expect.stringContaining("navegador") } });
    expect(await call("page_review", { html: `${html}<script src="https://cdn.example/x.js"></script>`, screen: "celular", mode: "scroll", final: false })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    const saved = call("page_review", { html, name: "presentacion", screen: "computadora", mode: "slides", final: true });
    const job = await claim(reviews, ctx.now());
    reviews.complete(job.id, [{ viewport: "computadora", problems: [], shots: [{ label: "inicio", png: Buffer.from("png") }] }], ctx.now());
    expect(await saved).toMatchObject({ ok: true, items: [{ final: true, html: { name: "presentacion.html" } }] });
    expect(cards).toHaveLength(1);
  });
});

describe("design_edit", () => {
  it("changes a fragment of a saved SVG, redraws it and leaves the original alone", async () => {
    const { call, attachments, ctx } = setup();
    const original = attachments.save({ name: "flyer.svg", mediaType: "image/svg+xml", data: Buffer.from(FLYER) }, ctx.now())!;
    const result = await call("design_edit", { attachmentId: original.id, changes: [{ find: "Sábado 20 hs", replace: "Domingo 18 hs" }], name: "flyer v2" });
    expect(result).toMatchObject({ ok: true, items: [{ edited: { name: "flyer v2.svg" }, png: { name: "flyer v2.png" }, images: [{ mediaType: "image/png" }] }] });
    const edited = (result as { items: { edited: { attachmentId: string } }[] }).items[0]!.edited.attachmentId;
    expect(attachments.read(edited)!.data.toString("utf8")).toContain("Domingo 18 hs");
    expect(attachments.read(original.id)!.data.toString("utf8")).toContain("Sábado 20 hs");
  });

  it("refuses a fragment that is missing or repeated and files that are not designs", async () => {
    const { call, attachments, ctx } = setup();
    const original = attachments.save({ name: "flyer.svg", mediaType: "image/svg+xml", data: Buffer.from(FLYER) }, ctx.now())!;
    expect(await call("design_edit", { attachmentId: original.id, changes: [{ find: "no está", replace: "x" }] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("0 veces") } });
    expect(await call("design_edit", { attachmentId: original.id, changes: [{ find: "<text", replace: "<text" }] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("2 veces") } });
    const pdf = attachments.save({ name: "a.pdf", mediaType: "application/pdf", data: Buffer.from("x") }, ctx.now())!;
    expect(await call("design_edit", { attachmentId: pdf.id, changes: [{ find: "a", replace: "b" }] })).toMatchObject({ ok: false });
  });
});

describe("design_guide and design_devices", () => {
  it("serves every guide without a fixed brand", async () => {
    const { call } = setup();
    for (const topic of ["creative-direction", "color", "tipografia", "formatos", "anti-generico", "referencias", "identidades", "motion", "flyers", "pdf-comercial", "presentacion-interactiva", "dispositivos", "control-visual"]) {
      const result = await call("design_guide", { topic });
      expect(result).toMatchObject({ ok: true });
      expect(JSON.stringify(result)).not.toMatch(/#8C6A4F|#EFE7DB/i);
    }
    expect(await call("design_devices", {})).toMatchObject({ ok: true, items: [{ fonts: expect.arrayContaining(["Fraunces", "Poppins"]) }] });
  });
});

describe("design_fonts and design_style", () => {
  it("lists, filters and checks fonts against Spanish text", async () => {
    const { call } = setup();
    expect(await call("design_fonts", {})).toMatchObject({ ok: true });
    expect(await call("design_fonts", { family: "Sora", text: "Ñandú, canción — ¿qué?" })).toMatchObject({ ok: true, items: [{ text: "Puede escribir todo el texto" }] });
    expect(await call("design_fonts", { family: "Comic Sans" })).toMatchObject({ ok: false });
    const sport = await call("design_fonts", { use: "deporte" });
    expect(sport).toMatchObject({ ok: true });
  });

  it("gives the 24 styles and the full card of the ones asked for", async () => {
    const { call } = setup();
    const index = (await call("design_style", {})) as { items: unknown[] };
    expect(index.items).toHaveLength(24);
    expect(await call("design_style", { ids: ["brutalista", "swiss"] })).toMatchObject({ ok: true, items: [{ id: "brutalista" }, { id: "swiss" }] });
    expect(await call("design_style", { search: "cumpleaños festejo" })).toMatchObject({ ok: true });
  });
});

describe("design_identity", () => {
  it("keeps Ovante apart, saves, merges and forgets preferences", async () => {
    const { call } = setup();
    const { DesignIdentityStore } = await import("../design/identity-store.js");
    const { db, ctx } = setup();
    ctx.services.designIdentities = new DesignIdentityStore(db);
    const run = (input: object) => runTool(ctx, toolsByName.get("design_identity" as never) as AnyToolDefinition, input);
    expect(await run({ action: "get", id: "ovante" })).toMatchObject({ ok: true, items: [{ fonts: { display: "Fraunces" } }] });
    expect(await run({ action: "save", id: "ana", name: "Panadería Ana", kind: "cliente", fonts: { display: "Fraunces" }, likes: ["fondos cálidos"] })).toMatchObject({ ok: true });
    await run({ action: "save", id: "ana", likes: ["sin degradés"], avoid: ["negro"] });
    const saved = (await run({ action: "get", id: "ana" })) as { items: { likes: string[]; avoid: string[] }[] };
    expect(saved.items[0]!.likes).toEqual(["fondos cálidos", "sin degradés"]);
    await run({ action: "save", id: "ana", forget: ["negro"] });
    expect(((await run({ action: "get", id: "ana" })) as { items: { avoid?: string[] }[] }).items[0]!.avoid ?? []).toEqual([]);
    expect(await run({ action: "save", id: "ana", fonts: { display: "Inventada" } })).toMatchObject({ ok: false });
    expect(await run({ action: "remove", id: "ana" })).toMatchObject({ ok: true });
    expect(await call("design_identity", { action: "list" })).toMatchObject({ ok: false });
  });
});

describe("design_reference", () => {
  it("measures the colors of a reference image", async () => {
    const { call, attachments } = setup();
    const width = 40;
    const height = 40;
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      const left = i % width < 28;
      data.set(left ? [239, 231, 219, 255] : [140, 106, 79, 255], i * 4);
    }
    const saved = attachments.save({ name: "ref.png", mediaType: "image/png", data: encodePng({ width, height, data }) }, new Date())!;
    const result = (await call("design_reference", { attachmentId: saved.id })) as { ok: boolean; items: { palette?: { hex: string }[] }[] };
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result.items[0]).toLowerCase()).toContain("#efe7db");
  });
});

describe("academic report", () => {
  it.skipIf(!hasTypst)("sets a serious report in a serif and a humanist sans without fallbacks", async () => {
    process.env.TYPST_BIN = typst;
    const { call } = setup();
    const source = '#import "estudio.typ": *\n#show: estudio\n#portada("Impacto de la sequía en la cosecha", subtitulo: "Informe de cátedra · Ñandú, año 2026")\n= Introducción\nLa producción de soja cayó un 18 % según el relevamiento. ¿Qué pasó en la región pampeana?\n= Método\nSe compararon campañas entre 2019 y 2025.';
    const result = (await call("document_render", { name: "informe", typst: source, brand: { displayFont: "Libre Baskerville", bodyFont: "Lato", accent: "#7A1F2B", background: "#FFFFFF" }, final: false })) as { ok: boolean; items: { problems?: string[]; images: { data: string }[] }[]; note?: string };
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/unknown font family/i);
  });
});
