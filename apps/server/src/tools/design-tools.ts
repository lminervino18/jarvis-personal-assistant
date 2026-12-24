import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolInput } from "./tool-inputs.js";
import { designAssetsDir, fontCatalog, fontEntry } from "../design/assets.js";
import { missingGlyphs } from "../design/cmap.js";
import { expandFonts } from "../design/html-fonts.js";
import { analyzeReference } from "../design/reference.js";
import { matchStyles, styleCards } from "../design/styles.js";
import { encodePng } from "../images/png-codec.js";
import { resize } from "../images/png-edit.js";
import { DESIGN_TOPICS } from "@jarvis/contracts";
import type { DesignBrand } from "../design/brand.js";
import { DocumentError, renderDocument } from "../design/document.js";
import { DEVICE_KINDS, DEVICE_TONES, deviceSpec } from "../design/devices.js";
import { embeddable, embedReferences, imageRefs, type EmbeddedImage } from "../design/embed.js";
import { PieceError, canvasOf, FORMATS, renderPiece } from "../design/piece.js";
import type { ReviewOutcome } from "../design/review-queue.js";
import { safeFileName } from "../tasks/workspace.js";
import { saveToTransfers } from "../transfers/transfer-output.js";
import { defaultExec } from "../videos/video-qa.js";
import { fail, ok } from "./envelope.js";
import { imageSource, toRaster } from "./png-tools.js";
import { defineTool, type ToolContext } from "./types.js";

const SOURCE = { provider: "design" };
const MAX_REVIEWS = 8;
const REVIEW_WAIT_MS = 90_000;
const REVIEW_POLL_MS = 400;
const MAX_TEXT_BYTES = 6 * 1024 * 1024;
const GUIDE_FOLDERS = DESIGN_TOPICS;
const typstBin = (): string => process.env.TYPST_BIN ?? "typst";

const turns = new Map<string, number>();

function countReview(ctx: ToolContext): boolean {
  const used = turns.get(ctx.turnId) ?? 0;
  if (used >= MAX_REVIEWS) return false;
  if (turns.size > 200) turns.delete(turns.keys().next().value as string);
  turns.set(ctx.turnId, used + 1);
  return true;
}

const tooMany = () => fail("invalid_input", `Ya hiciste ${MAX_REVIEWS} revisiones en este pedido. Entregá la mejor versión con final: true y contá qué quedó pendiente.`);
const toBase64 = (png: Buffer) => ({ mediaType: "image/png", data: png.toString("base64") });
const toBrand = (brand: ToolInput<"flyer_render">["brand"]): DesignBrand | undefined => (brand ? (brand as DesignBrand) : undefined);

function deliver(ctx: ToolContext, file: { name: string; mediaType: string; data: Buffer; sender: string }): { attachmentId: string; name: string; size: number } | undefined {
  const attachments = ctx.services.attachments;
  if (!attachments) return undefined;
  const stored = attachments.save({ name: safeFileName(file.name), mediaType: file.mediaType, data: file.data }, ctx.now());
  if (!stored) return undefined;
  saveToTransfers(ctx.services.transfers, { sender: file.sender, name: stored.name, mediaType: file.mediaType, data: file.data }, ctx.now());
  ctx.emitCard(attachments.card(stored));
  return { attachmentId: stored.id, name: stored.name, size: stored.size };
}

const TOO_HEAVY = "El archivo quedó demasiado pesado: achicá las fotos o simplificá la pieza.";
const NO_ATTACHMENTS = "Los archivos del chat no están configurados en el servidor.";

async function loadImages(ctx: ToolContext, refs: ReturnType<typeof imageRefs>): Promise<{ images: Map<string, EmbeddedImage> } | { error: string }> {
  const images = new Map<string, EmbeddedImage>();
  const exec = ctx.services.exec ?? defaultExec;
  for (const ref of refs) {
    const file = imageSource(ctx, ref.kind === "attach" ? { attachmentId: ref.id } : { transferId: ref.id });
    if (typeof file === "string") return { error: file };
    try {
      images.set(`${ref.kind}:${ref.id}`, await embeddable(file, exec));
    } catch {
      return { error: `No pude leer «${file.name}» como imagen.` };
    }
  }
  return { images };
}

function guideText(topic: (typeof GUIDE_FOLDERS)[number]): string {
  return readFileSync(join(designAssetsDir(), "skills", topic, "GUIDE.md"), "utf8");
}

export const designGuide = defineTool({
  name: "design_guide",
  description: `Guía de producción para leer ANTES de diseñar un flyer, un PDF, una presentación o una página: ${GUIDE_FOLDERS.join(", ")}. Empezá siempre por creative-direction. No hay marca fija: la identidad la define el pedido, una identidad guardada (design_identity) o tu propia dirección.`,
  async execute(_ctx, input) {
    return ok(SOURCE, [{ topic: input.topic, guide: guideText(input.topic) }]);
  },
});

export const designDevices = defineTool({
  name: "design_devices",
  description: "Los dispositivos para mostrar capturas y pantallas dentro de un flyer, un PDF o una página (iPhone, Android, tablet, MacBook, monitor, ventana de navegador), con el tamaño de su pantalla, los tonos y las tipografías disponibles.",
  async execute() {
    return ok(SOURCE, [
      {
        devices: DEVICE_KINDS.map(deviceSpec),
        tones: [...DEVICE_TONES, "o un color hexadecimal como #8C6A4F"],
        fonts: fontCatalog().map((font) => font.name),
        use: '<device tipo="iphone" x="560" y="300" ancho="360" tono="negro" giro="0" sombra="si" barra="si">…pantalla en unidades del dispositivo…</device>',
      },
    ]);
  },
});

export const flyerRender = defineTool({
  name: "flyer_render",
  description: `Dibuja un flyer o pieza gráfica en SVG y te la devuelve como imagen para que la MIRES y la corrijas; con final: true guarda el PNG en alta resolución y el SVG editable (en el chat y en Creaciones). Es para texto exacto y diseño prolijo: tipografías y colores reales, fotos del dueño, su logo, dispositivos. Si pasó una foto, ponela en el SVG con href="attach:ID" (attachmentId del chat) o href="transfer:ID" (Archivos o Creaciones). No hay marca fija: usá la que pida el dueño o la de studio_brand y pasala en brand para que te avise si te salís; sin marca, elegí una con criterio. Leé design_guide (creative-direction y flyers) antes. Formatos: ${Object.entries(FORMATS).map(([name, size]) => `${name} ${size.width}×${size.height}`).join(", ")} o personalizado. Máximo ${MAX_REVIEWS} revisiones por pedido; mirá la imagen y corregí, no entregues a ciegas.`,
  changesState: (input) => input.final === true,
  prepare(ctx, input) {
    if (!ctx.services.attachments) return { refused: fail("disabled", NO_ATTACHMENTS) };
    return { input };
  },
  async execute(ctx, input) {
    if (!countReview(ctx)) return tooMany();
    const loaded = await loadImages(ctx, imageRefs(input.svg));
    if ("error" in loaded) return fail("not_found", loaded.error);
    try {
      const piece = renderPiece({ svg: embedReferences(input.svg, loaded.images), canvas: canvasOf(input.format, input.width, input.height), brand: toBrand(input.brand), scale: input.scale });
      const facts = { canvas: `${piece.canvas.width}×${piece.canvas.height}`, warnings: piece.warnings.length ? piece.warnings : ["sin avisos automáticos (igual revisá la imagen)"] };
      if (!input.final) {
        return ok(SOURCE, [{ ...facts, final: false, images: [toBase64(piece.preview)] }], { note: "Es un borrador: el dueño no lo ve. Mirá la imagen, corregí lo que no esté bien y volvé a llamar; cuando esté, repetí el mismo SVG con final: true." });
      }
      const name = safeFileName(input.name);
      const png = deliver(ctx, { name: `${name}.png`, mediaType: "image/png", data: piece.export(), sender: "Flyer de Jarvis" });
      const svg = deliver(ctx, { name: `${name}.svg`, mediaType: "image/svg+xml", data: Buffer.from(piece.source, "utf8"), sender: "Flyer de Jarvis" });
      if (!png || !svg) return fail("invalid_input", TOO_HEAVY);
      return ok(SOURCE, [{ ...facts, final: true, png, svg }], { note: "El PNG y el SVG editable ya están en el chat y en Creaciones. Para mandarlo usá whatsapp_send o gmail_send con el attachmentId del PNG; para cambios chicos usá design_edit sobre el SVG." });
    } catch (error) {
      if (error instanceof PieceError) return fail("invalid_input", error.message);
      throw error;
    }
  },
});

const extension = (mediaType: string): string => (mediaType === "image/png" ? "png" : "jpg");

export const documentRender = defineTool({
  name: "document_render",
  description: `Arma un PDF de calidad editorial (propuesta, presupuesto, catálogo, menú, informe) desde código Typst y te devuelve las primeras páginas como imagen para que las MIRES; con final: true guarda el PDF. Texto real y seleccionable. Arrancá con #import "estudio.typ": * y #show: estudio: trae los colores y las fuentes de brand, portada, tarjeta, cifra, precio y kicker (sin brand usa una paleta neutra). Las fotos del dueño entran como imagen-1, imagen-2… con attachmentIds y transferIds. Leé design_guide (creative-direction y pdf-comercial) antes. Máximo ${MAX_REVIEWS} revisiones por pedido. Para un PDF simple de texto y tablas alcanza pdf_create.`,
  changesState: (input) => input.final === true,
  prepare(ctx, input) {
    if (!ctx.services.attachments) return { refused: fail("disabled", NO_ATTACHMENTS) };
    return { input };
  },
  async execute(ctx, input) {
    if (!countReview(ctx)) return tooMany();
    const exec = ctx.services.exec ?? defaultExec;
    const files: Record<string, Buffer> = {};
    const names: string[] = [];
    const refs = [...(input.attachmentIds ?? []).map((id) => ({ attachmentId: id })), ...(input.transferIds ?? []).map((id) => ({ transferId: id }))];
    for (const [index, ref] of refs.entries()) {
      const file = imageSource(ctx, ref);
      if (typeof file === "string") return fail("not_found", file);
      try {
        const image = await embeddable(file, exec);
        const name = `imagen-${index + 1}.${image.mediaType === "image/svg+xml" ? "svg" : extension(image.mediaType)}`;
        files[name] = image.data;
        names.push(name);
      } catch {
        return fail("invalid_input", `No pude leer «${file.name}» como imagen.`);
      }
    }
    try {
      const rendered = await renderDocument({ bin: typstBin(), source: input.typst, brand: toBrand(input.brand), files });
      const facts = { pages: rendered.pages, shown: rendered.previews.length, warnings: rendered.warnings.length ? rendered.warnings : ["sin avisos"], ...(names.length ? { imageFiles: names } : {}) };
      if (!input.final) {
        return ok(SOURCE, [{ ...facts, final: false, images: rendered.previews.map(toBase64) }], { note: "Es un borrador: el dueño no lo ve. Mirá las páginas, corregí y volvé a llamar; cuando esté, repetí el mismo documento con final: true." });
      }
      const pdf = deliver(ctx, { name: `${safeFileName(input.name)}.pdf`, mediaType: "application/pdf", data: rendered.pdf, sender: "Documento de Jarvis" });
      if (!pdf) return fail("invalid_input", TOO_HEAVY);
      return ok(SOURCE, [{ ...facts, final: true, pdf }], { note: "El PDF ya está en el chat y en Creaciones. Para mandarlo usá whatsapp_send o gmail_send con su attachmentId." });
    } catch (error) {
      if (error instanceof DocumentError) return fail("invalid_input", error.message);
      throw error;
    }
  },
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForReview(ctx: ToolContext, id: string): Promise<ReviewOutcome | undefined> {
  const queue = ctx.services.designReviews;
  const limit = ctx.now().getTime() + REVIEW_WAIT_MS;
  for (;;) {
    const outcome = queue?.outcome(id);
    if (!outcome || outcome.status !== "pending") return outcome;
    if (ctx.now().getTime() >= limit) return outcome;
    await sleep(REVIEW_POLL_MS);
  }
}

export const pageReview = defineTool({
  name: "page_review",
  description: `Abre tu página o presentación HTML en un navegador de verdad y te devuelve capturas para que las MIRES: la primera pantalla y después cada diapositiva (mode slides, avanza con la flecha derecha) o cada tramo de scroll (mode scroll), en celular y/o computadora, más los problemas que detectó solo (scroll horizontal, texto cortado, imágenes rotas, texto minúsculo, errores de JavaScript, recursos de afuera). Escribí el HTML vos, autocontenido (CSS y JavaScript propios, sin CDN; acepta <device> y <fuentes usar="Sora:400,800;Newsreader:400,400i"/> para embeber tipografías de design_fonts), y revisalo siempre antes de entregar. Con final: true además guarda el HTML en el chat y en Creaciones. Leé design_guide (creative-direction y presentacion-interactiva) antes. Máximo ${MAX_REVIEWS} revisiones por pedido; la revisión tarda unos segundos y, si hay un video en proceso, un poco más.`,
  changesState: (input) => input.final === true,
  prepare(ctx, input) {
    if (!ctx.services.designReviews) return { refused: fail("disabled", "La revisión de páginas no está configurada en el servidor.") };
    if (input.final && !ctx.services.attachments) return { refused: fail("disabled", NO_ATTACHMENTS) };
    if (/<script[^>]+src\s*=|<link[^>]+href\s*=\s*["']https?:/i.test(input.html)) return { refused: fail("invalid_input", "La página tiene que ser autocontenida: sin scripts ni hojas de estilo de afuera.") };
    return { input };
  },
  async execute(ctx, input) {
    const queue = ctx.services.designReviews;
    if (!queue) return fail("disabled", "La revisión de páginas no está configurada en el servidor.");
    if (!countReview(ctx)) return tooMany();
    const viewports = input.screen === "ambas" ? (["celular", "computadora"] as const) : ([input.screen] as const);
    const fonts = expandFonts(input.html);
    const id = queue.enqueue({ html: fonts.html, viewports: [...viewports], mode: input.mode }, ctx.now());
    const outcome = await waitForReview(ctx, id);
    if (!outcome || outcome.status === "pending") {
      queue.discard(id);
      return fail("upstream_error", "El navegador de revisión está ocupado o no responde: probá de nuevo en un minuto.", true);
    }
    if (outcome.status === "failed") {
      queue.discard(id);
      return fail("upstream_error", outcome.error);
    }
    const images = outcome.views.flatMap((view) => view.shots.map((shot) => toBase64(shot.png)));
    const views = outcome.views.map((view) => ({
      screen: view.viewport,
      shots: view.shots.map((shot) => shot.label),
      problems: [...fonts.notes, ...view.problems].length ? [...fonts.notes, ...view.problems] : ["sin problemas automáticos (igual revisá las imágenes)"],
    }));
    queue.discard(id);
    if (!input.final) {
      return ok(SOURCE, [{ views, final: false, images }], { note: "Las imágenes siguen el orden de las capturas listadas, primero un tipo de pantalla y después el otro. Es un borrador: el dueño no lo ve. Corregí y volvé a llamar; cuando esté, repetí el mismo HTML con final: true." });
    }
    const html = deliver(ctx, { name: `${safeFileName(input.name ?? "pagina")}.html`, mediaType: "text/html", data: Buffer.from(fonts.html, "utf8"), sender: "Página de Jarvis" });
    if (!html) return fail("invalid_input", TOO_HEAVY);
    return ok(SOURCE, [{ views, final: true, html }], { note: "El HTML ya está en el chat y en Creaciones. Para compartir un link usá transfer_share_link; para cambios chicos, design_edit." });
  },
});

interface TextFile {
  name: string;
  mediaType: string;
  text: string;
}

function textSource(ctx: ToolContext, input: { attachmentId?: string | undefined; transferId?: string | undefined }): TextFile | string {
  let found: { name: string; mediaType: string; data: Buffer } | undefined;
  if (input.attachmentId) {
    const stored = ctx.services.attachments?.read(input.attachmentId);
    if (!stored) return "No encontré ese archivo en el chat.";
    found = { name: stored.attachment.name, mediaType: stored.attachment.mediaType, data: stored.data };
  } else {
    const transfers = ctx.services.transfers;
    const transfer = input.transferId ? transfers?.store.get(input.transferId, ctx.now()) : undefined;
    if (!transfer || !transfers?.dir) return "No encontré ese archivo en Archivos ni en Creaciones (se borran solos).";
    try {
      found = { name: transfer.name, mediaType: transfer.mediaType, data: readFileSync(join(transfers.dir, transfer.uploadId)) };
    } catch {
      return `No pude leer «${transfer.name}».`;
    }
  }
  if (!/\.(svg|html?)$/i.test(found.name)) return "Solo se retocan diseños .svg y páginas .html: los PDFs y las imágenes se piden de nuevo.";
  if (found.data.length > MAX_TEXT_BYTES) return "El archivo es demasiado grande para retocarlo.";
  return { name: found.name, mediaType: found.mediaType, text: found.data.toString("utf8") };
}

export const designEdit = defineTool({
  name: "design_edit",
  description:
    "Retoca un diseño .svg o una página .html que ya hiciste SIN rehacerlo: mandás solo los fragmentos a cambiar (find → replace) y la herramienta los aplica y guarda el archivo nuevo (de un .svg rehace además el PNG). Es lo más barato: usalo para cambios de texto, precios, teléfonos, colores o un detalle, en vez de volver a dibujar todo. Cada find tiene que aparecer una sola vez en el archivo (si no, sumá contexto alrededor); si no tenés el texto exacto, leelo antes con file_read o chat_files. Rehacé la pieza entera solo si piden cambiar el diseño.",
  changesState: () => true,
  prepare(ctx, input) {
    if (!ctx.services.attachments) return { refused: fail("disabled", NO_ATTACHMENTS) };
    if (!input.attachmentId === !input.transferId) return { refused: fail("invalid_input", "Pasá el archivo en attachmentId o en transferId (uno solo).") };
    return { input };
  },
  async execute(ctx, input) {
    const file = textSource(ctx, input);
    if (typeof file === "string") return fail("not_found", file);
    let text = file.text;
    for (const [index, change] of input.changes.entries()) {
      const count = text.split(change.find).length - 1;
      if (count !== 1) return fail("invalid_input", `El cambio ${index + 1}: «${change.find.slice(0, 60)}» aparece ${count} veces; tiene que aparecer una sola. No se guardó nada.`);
      text = text.replace(change.find, () => change.replace);
    }
    const base = safeFileName(input.name ?? file.name.replace(/\.[^.]+$/, ""));
    const svg = /\.svg$/i.test(file.name);
    const edited = deliver(ctx, { name: `${base}.${svg ? "svg" : "html"}`, mediaType: svg ? "image/svg+xml" : "text/html", data: Buffer.from(text, "utf8"), sender: "Diseño de Jarvis" });
    if (!edited) return fail("invalid_input", TOO_HEAVY);
    if (!svg) return ok(SOURCE, [{ edited }], { note: "El archivo retocado ya está en el chat y en Creaciones; el original no se tocó." });
    try {
      const box = /viewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(text);
      const canvas = canvasOf("personalizado", Math.round(Number(box?.[1] ?? 0)), Math.round(Number(box?.[2] ?? 0)));
      const piece = renderPiece({ svg: text, canvas, scale: canvas.width * canvas.height * 4 > 16_000_000 ? 1 : 2 });
      const png = deliver(ctx, { name: `${base}.png`, mediaType: "image/png", data: piece.export(), sender: "Diseño de Jarvis" });
      return ok(SOURCE, [{ edited, ...(png ? { png } : {}), warnings: piece.warnings, images: [toBase64(piece.preview)] }], { note: "Mirá la imagen: el SVG retocado y el PNG nuevo ya están en el chat y en Creaciones; el original no se tocó." });
    } catch (error) {
      if (error instanceof PieceError) return ok(SOURCE, [{ edited, warning: `El SVG se guardó, pero no pude dibujarlo: ${error.message}` }]);
      throw error;
    }
  },
});

function fontCard(font: ReturnType<typeof fontCatalog>[number]) {
  return { family: font.name, category: font.category, tags: font.tags, weights: font.weights, italic: font.italic, uses: font.uses, pairWith: font.pairWith, ...(font.avoid ? { avoid: font.avoid } : {}), spanish: font.spanish, license: font.license };
}

export const designFonts = defineTool({
  name: "design_fonts",
  description:
    "La biblioteca de tipografías instaladas (51 familias libres de Google Fonts, todas con acentos, ñ y signos del español, listas en flyers, PDFs, páginas y videos). Elegí de acá y no uses otras: una que no esté se vería con otra letra sin avisarte. Sin parámetros devuelve el índice por categoría; con category o use (por ejemplo «bodas», «deporte», «cuerpo de texto») filtra; con family da el detalle de una (pesos, para qué sirve, con quién combina, qué evitar); con text comprueba que la tipografía pueda escribir ese texto.",
  async execute(_ctx, input) {
    const catalog = fontCatalog();
    if (input.family) {
      const font = fontEntry(input.family);
      if (!font) return fail("not_found", `No tengo «${input.family}». Probá con ${catalog.slice(0, 8).map((item) => item.name).join(", ")}… (design_fonts sin parámetros lista todas).`);
      const missing = input.text ? missingGlyphs(font.name, input.text) : [];
      return ok(SOURCE, [{ ...fontCard(font), ...(input.text ? { text: missing.length ? `No puede escribir: ${missing.join(" ")}` : "Puede escribir todo el texto" } : {}) }]);
    }
    if (input.text) {
      const lacking = catalog.filter((font) => missingGlyphs(font.name, input.text!).length > 0).map((font) => font.name);
      return ok(SOURCE, [{ checkedText: input.text.slice(0, 80), cannotWrite: lacking, others: "Todas las demás pueden escribirlo." }]);
    }
    const category = input.category?.toLowerCase();
    const use = input.use?.toLowerCase();
    const found = catalog.filter((font) => (!category || font.category.includes(category)) && (!use || [...font.uses, ...font.tags, font.category].some((word) => word.toLowerCase().includes(use))));
    if (found.length === 0) return fail("not_found", "Ninguna tipografía encaja con ese filtro: probá otra palabra o pedí el índice sin parámetros.");
    if (!category && !use) {
      const byCategory = new Map<string, string[]>();
      for (const font of catalog) byCategory.set(font.category, [...(byCategory.get(font.category) ?? []), font.name]);
      return ok(SOURCE, [{ categories: Object.fromEntries(byCategory), note: "Pedí el detalle de una con family, o filtrá con category o use." }]);
    }
    return ok(SOURCE, found.map(fontCard));
  },
});

const styleSummary = (card: ReturnType<typeof styleCards>[number]) => ({ id: card.id, name: card.name, vibe: card.vibe, when: card.when.slice(0, 3), mixWith: card.mixWith });

export const designStyle = defineTool({
  name: "design_style",
  description:
    "La biblioteca de 24 direcciones artísticas combinables: minimalista, editorial, corporativa, institucional, premium, elegante, tecnológica, deportiva, juvenil, disruptiva, gastronómica, comercial, retro, vintage, cinematográfica, festiva, urbana, brutalista, swiss, artística, académica, informal, fotográfica y experimental. Sin parámetros da el índice; con search (palabras del pedido) te dice cuáles encajan; con ids (hasta 4) devuelve las fichas completas: cuándo usarla, pares tipográficos, paletas, composición, jerarquía, espaciado, recursos, tratamiento de imágenes, íconos, texturas, movimiento, errores frecuentes y cómo combinarla. Son punto de partida: mezclalas y adaptalas, no las copies.",
  async execute(_ctx, input) {
    if (input.ids && input.ids.length > 0) {
      const wanted = new Set<string>(input.ids);
      return ok(SOURCE, styleCards().filter((card) => wanted.has(card.id)));
    }
    if (input.search) {
      const matches = matchStyles(input.search);
      return ok(SOURCE, matches.length > 0 ? matches.slice(0, 6).map(styleSummary) : styleCards().map(styleSummary), { note: matches.length > 0 ? "Los que más encajan, primero. Pedí las fichas con ids." : "Ninguno coincide con esas palabras: va el índice completo. Elegí por el contexto y el público." });
    }
    return ok(SOURCE, styleCards().map(styleSummary), { note: "Pedí las fichas completas con ids (hasta 4)." });
  },
});

const NO_IDENTITIES = "Las identidades de diseño no están configuradas en el servidor.";

export const designIdentity = defineTool({
  name: "design_identity",
  description:
    "Identidades visuales independientes y preferencias del dueño: una marca (Ovante tiene la suya y es solo para piezas de Ovante), una persona, un cliente, un proyecto o los gustos generales (id general). Cada una guarda colores, tipografías, estilos, un tono en palabras, cosas para mantener (likes), cosas para evitar (avoid), logo y ejemplos aprobados. list y get para usarlas antes de diseñar para un nombre conocido; save cuando el dueño pide guardar o aprueba un estilo («guardá este estilo», «usá esto para mis flyers personales», «no vuelvas a usar este recurso»); remove para borrar. No guardes por tu cuenta ni conviertas una corrección puntual en regla, y lo que pide ahora pesa más que lo guardado. save mezcla con lo que había: likes y avoid se suman, forget quita reglas, styles y examples reemplazan.",
  changesState: (input) => input.action === "save" || input.action === "remove",
  prepare(ctx, input) {
    if (!ctx.services.designIdentities) return { refused: fail("disabled", NO_IDENTITIES) };
    if ((input.action === "get" || input.action === "save" || input.action === "remove") && !input.id) return { refused: fail("invalid_input", "Falta el id de la identidad (por ejemplo ovante o general).") };
    for (const family of [input.fonts?.display, input.fonts?.body]) {
      if (family && !fontEntry(family)) return { refused: fail("invalid_input", `No tengo la tipografía «${family}»: elegí de design_fonts.`) };
    }
    return { input };
  },
  async execute(ctx, input) {
    const store = ctx.services.designIdentities;
    if (!store) return fail("disabled", NO_IDENTITIES);
    if (input.action === "list") return ok(SOURCE, store.list().map((item) => ({ id: item.id, name: item.name, kind: item.kind, styles: item.styles, colors: item.colors?.accent, fonts: item.fonts })));
    const id = input.id!;
    if (input.action === "get") {
      const found = store.get(id);
      return found ? ok(SOURCE, [found]) : fail("not_found", `No hay una identidad «${id}». Con design_identity list ves las guardadas.`);
    }
    if (input.action === "remove") {
      return store.remove(id) ? ok(SOURCE, [{ removed: id }]) : fail("not_found", `No hay una identidad «${id}».`);
    }
    const { action: _action, id: _id, ...change } = input;
    return ok(SOURCE, [store.save(id, Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)), ctx.now())], { note: "Guardado. Decile al dueño en una línea qué quedó guardado y para qué." });
  },
});

export const designReference = defineTool({
  name: "design_reference",
  description:
    "Mide una imagen de referencia que el dueño te pasó («seguí esta estética», «usá esta combinación de colores», «hacelo parecido a esto»): los colores dominantes en hex con cuánto ocupa cada uno, qué rol cumple cada uno (fondo, texto, acento), el brillo, el contraste, la saturación y la temperatura. Lo demás (tipografía, composición, grilla, márgenes, jerarquía, tratamiento de fotos) lo ves vos en la imagen: leé la guía referencias. Nunca digas que identificaste una tipografía exacta; elegí la más cercana de design_fonts y avisá que es una aproximación.",
  prepare(ctx, input) {
    if (!input.attachmentId === !input.transferId) return { refused: fail("invalid_input", "Pasá la imagen en attachmentId o en transferId (uno solo).") };
    if (!ctx.services.attachments && input.attachmentId) return { refused: fail("disabled", NO_ATTACHMENTS) };
    return { input };
  },
  async execute(ctx, input) {
    const file = imageSource(ctx, input);
    if (typeof file === "string") return fail("not_found", file);
    try {
      const raster = await toRaster(file, ctx.services.exec ?? defaultExec);
      const small = raster.width > 400 ? resize(raster, 400, Math.max(1, Math.round((raster.height * 400) / raster.width))) : raster;
      const report = analyzeReference(small, input.colors);
      return ok(SOURCE, [{ ...report, width: raster.width, height: raster.height, images: [toBase64(encodePng(small))] }], { note: "Los hex y las proporciones están medidos; la tipografía, la composición y el estilo los estimás vos mirando la imagen." });
    } catch {
      return fail("invalid_input", `No pude leer «${file.name}» como imagen.`);
    }
  },
});

export const designTools = [designGuide, designDevices, designFonts, designStyle, designIdentity, designReference, flyerRender, documentRender, pageReview, designEdit] as const;
