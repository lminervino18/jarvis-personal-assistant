import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolInput } from "./tool-inputs.js";
import { designAssetsDir, FONT_NAMES } from "../design/assets.js";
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
import { imageSource } from "./png-tools.js";
import { defineTool, type ToolContext } from "./types.js";

const SOURCE = { provider: "design" };
const MAX_REVIEWS = 8;
const REVIEW_WAIT_MS = 90_000;
const REVIEW_POLL_MS = 400;
const MAX_TEXT_BYTES = 6 * 1024 * 1024;
const GUIDE_FOLDERS = ["direccion-de-arte", "flyers", "pdf-comercial", "presentacion-interactiva", "dispositivos", "control-visual"] as const;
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
  description: `Guía de producción para leer ANTES de diseñar un flyer, un PDF, una presentación o una página: ${GUIDE_FOLDERS.join(", ")}. Empezá por direccion-de-arte. No hay marca fija: la identidad la define el pedido, el logo y los colores que pase el dueño, o el perfil de studio_brand.`,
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
        fonts: FONT_NAMES,
        use: '<device tipo="iphone" x="560" y="300" ancho="360" tono="negro" giro="0" sombra="si" barra="si">…pantalla en unidades del dispositivo…</device>',
      },
    ]);
  },
});

export const flyerRender = defineTool({
  name: "flyer_render",
  description: `Dibuja un flyer o pieza gráfica en SVG y te la devuelve como imagen para que la MIRES y la corrijas; con final: true guarda el PNG en alta resolución y el SVG editable (en el chat y en Creaciones). Es para texto exacto y diseño prolijo: tipografías y colores reales, fotos del dueño, su logo, dispositivos. Si pasó una foto, ponela en el SVG con href="attach:ID" (attachmentId del chat) o href="transfer:ID" (Archivos o Creaciones). No hay marca fija: usá la que pida el dueño o la de studio_brand y pasala en brand para que te avise si te salís; sin marca, elegí una con criterio. Leé design_guide (direccion-de-arte y flyers) antes. Formatos: ${Object.entries(FORMATS).map(([name, size]) => `${name} ${size.width}×${size.height}`).join(", ")} o personalizado. Máximo ${MAX_REVIEWS} revisiones por pedido; mirá la imagen y corregí, no entregues a ciegas.`,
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
  description: `Arma un PDF de calidad editorial (propuesta, presupuesto, catálogo, menú, informe) desde código Typst y te devuelve las primeras páginas como imagen para que las MIRES; con final: true guarda el PDF. Texto real y seleccionable. Arrancá con #import "estudio.typ": * y #show: estudio: trae los colores y las fuentes de brand, portada, tarjeta, cifra, precio y kicker (sin brand usa una paleta neutra). Las fotos del dueño entran como imagen-1, imagen-2… con attachmentIds y transferIds. Leé design_guide (direccion-de-arte y pdf-comercial) antes. Máximo ${MAX_REVIEWS} revisiones por pedido. Para un PDF simple de texto y tablas alcanza pdf_create.`,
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
  description: `Abre tu página o presentación HTML en un navegador de verdad y te devuelve capturas para que las MIRES: la primera pantalla y después cada diapositiva (mode slides, avanza con la flecha derecha) o cada tramo de scroll (mode scroll), en celular y/o computadora, más los problemas que detectó solo (scroll horizontal, texto cortado, imágenes rotas, texto minúsculo, errores de JavaScript, recursos de afuera). Escribí el HTML vos, autocontenido (CSS y JavaScript propios, sin CDN; acepta <device>), y revisalo siempre antes de entregar. Con final: true además guarda el HTML en el chat y en Creaciones. Leé design_guide (direccion-de-arte y presentacion-interactiva) antes. Máximo ${MAX_REVIEWS} revisiones por pedido; la revisión tarda unos segundos y, si hay un video en proceso, un poco más.`,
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
    const id = queue.enqueue({ html: input.html, viewports: [...viewports], mode: input.mode }, ctx.now());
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
      problems: view.problems.length ? view.problems : ["sin problemas automáticos (igual revisá las imágenes)"],
    }));
    queue.discard(id);
    if (!input.final) {
      return ok(SOURCE, [{ views, final: false, images }], { note: "Las imágenes siguen el orden de las capturas listadas, primero un tipo de pantalla y después el otro. Es un borrador: el dueño no lo ve. Corregí y volvé a llamar; cuando esté, repetí el mismo HTML con final: true." });
    }
    const html = deliver(ctx, { name: `${safeFileName(input.name ?? "pagina")}.html`, mediaType: "text/html", data: Buffer.from(input.html, "utf8"), sender: "Página de Jarvis" });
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

export const designTools = [designGuide, designDevices, flyerRender, documentRender, pageReview, designEdit] as const;
