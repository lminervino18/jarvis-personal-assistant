import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng, encodePng, type Raster } from "../images/png-codec.js";
import { applyOps, previewOf, resize, transparentShare } from "../images/png-edit.js";
import { safeFileName } from "../tasks/workspace.js";
import { saveToTransfers } from "../transfers/transfer-output.js";
import { defaultExec, type Exec } from "../videos/video-qa.js";
import { fail, ok } from "./envelope.js";
import { defineTool, type ToolContext } from "./types.js";

const SOURCE = { provider: "png" };
const WORKING_SIDE = 2048;
const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
/** What this turn already saved, so repeating the same final call does not duplicate the file or the card. */
const saved = new Map<string, { attachmentId: string; name: string; size: number }>();

export async function toRaster(file: { name: string; mediaType: string; data: Buffer }, exec: Exec): Promise<Raster> {
  let raster: Raster | undefined;
  if (file.mediaType === "image/png") {
    try {
      raster = decodePng(file.data);
    } catch {
      raster = undefined;
    }
  }
  if (!raster) {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-png-"));
    try {
      writeFileSync(join(dir, "in"), file.data);
      const side = `min(${WORKING_SIDE},iw)`;
      await exec("ffmpeg", ["-v", "error", "-y", "-i", join(dir, "in"), "-frames:v", "1", "-vf", `scale='${side}':'min(${WORKING_SIDE},ih)':force_original_aspect_ratio=decrease`, "-pix_fmt", "rgba", join(dir, "out.png")]);
      raster = decodePng(readFileSync(join(dir, "out.png")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const long = Math.max(raster.width, raster.height);
  if (long <= WORKING_SIDE) return raster;
  const scale = WORKING_SIDE / long;
  return resize(raster, Math.round(raster.width * scale), Math.round(raster.height * scale));
}

/** Reads an image from the chat or from Archivos, or says in words why it cannot. */
export function imageSource(ctx: ToolContext, input: { attachmentId?: string; transferId?: string }): { name: string; mediaType: string; data: Buffer } | string {
  if (input.attachmentId) {
    const stored = ctx.services.attachments?.read(input.attachmentId);
    if (!stored) return "No encontré esa imagen en el chat.";
    if (!stored.attachment.mediaType.startsWith("image/")) return `«${stored.attachment.name}» no es una imagen.`;
    return { name: stored.attachment.name, mediaType: stored.attachment.mediaType, data: stored.data };
  }
  const transfers = ctx.services.transfers;
  const transfer = input.transferId ? transfers?.store.get(input.transferId, ctx.now()) : undefined;
  if (!transfer || !transfers?.dir) return "No encontré ese archivo en Archivos ni en Creaciones (se borran solos).";
  if (!transfer.mediaType.startsWith("image/")) return `«${transfer.name}» no es una imagen.`;
  if (transfer.size > MAX_SOURCE_BYTES) return `«${transfer.name}» pesa demasiado para trabajarla (más de 40 MB).`;
  try {
    return { name: transfer.name, mediaType: transfer.mediaType, data: readFileSync(join(transfers.dir, transfer.uploadId)) };
  } catch {
    return `No pude leer «${transfer.name}».`;
  }
}

export const pngEdit = defineTool({
  name: "png_edit",
  description:
    "Hace un PNG con transparencia a partir de una imagen, con precisión, mirando el resultado vos mismo. Sirve para sacar el fondo, dejar solo un sujeto, borrar o devolver zonas, recortar y achicar. NO es automático a ciegas: aplicás pasos (ops) sobre la imagen ORIGINAL y la herramienta te devuelve la vista del resultado sobre cuadritos (o el fondo que pidas) con una grilla roja numerada cada 10 % para que ubiques coordenadas. Mirala con atención: si quedó fondo pegado, un hueco del dibujo que quedó transparente o se comió parte del sujeto, corregí los pasos y volvé a llamar (cada llamada parte de la original). Flujo: 1) ops vacío para ver la original y la grilla; 2) remove_background (mode «edges» saca el fondo de afuera y deja el mismo color si está adentro del dibujo, como entre los brazos o dentro de una letra; «everywhere» lo saca también adentro; subí o bajá tolerance según los restos); 3) remove_at para el fondo encerrado, restore_at/restore_rect/erase_rect para lo que falte o sobre, defringe para el halo del borde, trim para recortar a lo visible; 4) con final: true guardás el PNG y el dueño lo ve en el chat. No pongas final: true hasta que el borrador esté bien. Probá con previewBackground «magenta» o «black» para ver mejor los restos claros. Seguí el pedido del dueño al pie de la letra: si dice que el fondo del medio es parte de la imagen, dejalo; si dice que es fondo, sacalo.",
  changesState: (input) => input.final === true,
  prepare(ctx, input) {
    if (!ctx.services.attachments) return { refused: fail("disabled", "Los archivos del chat no están configurados en el servidor.") };
    if (!input.attachmentId === !input.transferId) return { refused: fail("invalid_input", "Pasá la imagen en attachmentId o en transferId (uno solo).") };
    return { input };
  },
  async execute(ctx, input) {
    const attachments = ctx.services.attachments;
    if (!attachments) return fail("disabled", "Los archivos del chat no están configurados en el servidor.");
    const file = imageSource(ctx, input);
    if (typeof file === "string") return fail("not_found", file);
    let original: Raster;
    try {
      original = await toRaster(file, ctx.services.exec ?? defaultExec);
    } catch {
      return fail("invalid_input", `No pude leer «${file.name}» como imagen.`);
    }
    const { image, report } = applyOps(original, input.ops);
    const facts = {
      width: image.width,
      height: image.height,
      transparentPercent: transparentShare(image),
      applied: report.applied.length ? report.applied : ["sin cambios: es la original"],
      ...(report.background ? { backgroundDetected: report.background } : {}),
    };
    if (!input.final) {
      const preview = encodePng(previewOf(image, input.previewBackground ?? "checker"));
      return ok(SOURCE, [{ ...facts, final: false, images: [{ mediaType: "image/png", data: preview.toString("base64") }] }], {
        note: "Es un borrador: el dueño no lo ve. Mirá la imagen que te devuelvo (la grilla roja y los números son solo para ubicarte, no están en el PNG). Si no está perfecto, corregí los pasos y llamá de nuevo; si está bien, repetí los mismos pasos con final: true.",
      });
    }
    const key = `${ctx.turnId}:${input.attachmentId ?? input.transferId}:${input.name ?? ""}:${JSON.stringify(input.ops)}`;
    const again = saved.get(key);
    if (again) return ok(SOURCE, [{ ...facts, final: true, ...again }], { note: "Ya lo había guardado en este turno: no se duplicó." });
    const data = encodePng(image);
    const name = safeFileName(`${input.name ?? file.name.replace(/\.[^.]+$/, "")}.png`);
    const stored = attachments.save({ name, mediaType: "image/png", data }, ctx.now());
    if (!stored) return fail("invalid_input", "El PNG quedó demasiado pesado.");
    saveToTransfers(ctx.services.transfers, { sender: "PNG de Jarvis", name: stored.name, mediaType: "image/png", data }, ctx.now());
    ctx.emitCard(attachments.card(stored));
    const result = { attachmentId: stored.id, name: stored.name, size: stored.size };
    if (saved.size > 200) saved.clear();
    saved.set(key, result);
    return ok(SOURCE, [{ ...facts, final: true, ...result }], {
      note: "El PNG ya está en el chat y en Creaciones. Para mandarlo usá whatsapp_send o gmail_send con este attachmentId.",
    });
  },
});

export const pngTools = [pngEdit] as const;
