import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeSticker, prepareLayer, STICKER_SIDE } from "../images/sticker.js";
import { decodePng, encodePng, type Raster } from "../images/png-codec.js";
import { previewOf } from "../images/png-edit.js";
import { WhatsAppQueryError } from "../integrations/whatsapp/message-reader.js";
import { STICKER_SUFFIX } from "../integrations/whatsapp/bridge.js";
import { WhatsAppOutbox } from "../integrations/whatsapp/outbox.js";
import { bridgeConnected } from "../integrations/whatsapp/status.js";
import { safeFileName } from "../tasks/workspace.js";
import { saveToTransfers } from "../transfers/transfer-output.js";
import { defaultExec, type Exec } from "../videos/video-qa.js";
import { fail, ok } from "./envelope.js";
import { idempotencyKey } from "./runner.js";
import { imageSource, toRaster } from "./png-tools.js";
import { defineTool } from "./types.js";
import { whatsappRecipient } from "./whatsapp-tools.js";

const SOURCE = { provider: "stickers" };
const STICKER_TYPE = "image/webp";
const MAX_STICKER_BYTES = 100 * 1024;
const QUALITIES = [85, 65, 45, 30, 15];
const POSITIONS = { top: 18, center: 50, bottom: 82 } as const;
const NOT_CONNECTED = "WhatsApp no está conectado ahora: no puedo mandar el sticker.";
const saved = new Map<string, { attachmentId: string; name: string; size: number }>();

/** A sticker WebP of 512 by 512 under WhatsApp's 100 KB, or undefined when not even the lowest quality fits. */
export async function toStickerWebp(png: Buffer, exec: Exec): Promise<Buffer | undefined> {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-sticker-"));
  try {
    writeFileSync(join(dir, "in.png"), png);
    for (const quality of QUALITIES) {
      await exec("ffmpeg", ["-v", "error", "-y", "-i", join(dir, "in.png"), "-vf", `scale=${STICKER_SIDE}:${STICKER_SIDE}`, "-c:v", "libwebp", "-lossless", "0", "-q:v", String(quality), "-compression_level", "6", "-loop", "0", "-an", join(dir, "out.webp")]);
      const webp = readFileSync(join(dir, "out.webp"));
      if (webp.length <= MAX_STICKER_BYTES) return webp;
    }
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface ReadyStickerSpec {
  text?: string;
  textPosition?: keyof typeof POSITIONS;
  removeBackground?: boolean;
}

/** A finished picture as a sticker WebP: its background out (unless told otherwise) and the text on it; undefined when it does not fit WhatsApp's limit. */
export async function stickerFromPicture(file: { name: string; mediaType: string; data: Buffer }, spec: ReadyStickerSpec, exec: Exec): Promise<Buffer | undefined> {
  const layer = prepareLayer(await toRaster(file, exec), spec.removeBackground !== false);
  const png = composeSticker({
    layers: [layer],
    layout: "auto",
    ...(spec.text ? { text: { text: spec.text, font: "Anton", color: "#ffffff", outline: "#000000", y: POSITIONS[spec.textPosition ?? "bottom"] } } : {}),
  });
  return toStickerWebp(png, exec);
}

export const stickerMake = defineTool({
  name: "sticker_make",
  description:
    "Arma un sticker de WhatsApp (WebP 512×512, fondo transparente) con total libertad: a partir de una o varias imágenes (fotos del dueño, de WhatsApp, generadas con image_create o un PNG ya recortado con png_edit), con o sin fondo, con texto o solo texto. Varias imágenes se juntan en una sola (fila, columna o grilla). Con removeBackground saca el fondo parejo solo; si el recorte es difícil, hacelo antes con png_edit y pasá ese PNG. Para un sticker de una imagen inventada NO la hagas en dos pasos: llamá a image_create con su opción sticker (se arma y se manda sola al terminar). Usá esta herramienta con imágenes que ya existen. Mirá siempre el borrador (final: false, que solo ves vos, con una grilla roja de 10 %): el texto corto, grande y con contorno, NUNCA encima de la cara ni de lo que importa del dibujo (cambiá textPosition o textY y volvé a mirar), bien escrito y legible. Elegí vos la letra y los colores para que combinen con la imagen. Solo cuando esté bien repetí con final: true: se guarda, se muestra en el chat y, si el dueño dijo a quién, se manda como sticker con sendTo (o «me» a su propio chat). Si el dueño lo pide desde un @jarvis en un chat, mandalo a ese mismo chat con sendTo.",
  changesState: (input) => input.final === true,
  prepare(ctx, input) {
    if (!ctx.services.attachments) return { refused: fail("disabled", "Los archivos del chat no están configurados en el servidor.") };
    const count = (input.attachmentIds?.length ?? 0) + (input.transferIds?.length ?? 0);
    if (count > 4) return { refused: fail("invalid_input", "Puedo juntar hasta 4 imágenes en un sticker.") };
    if (count === 0 && !input.text) return { refused: fail("invalid_input", "Pasame imágenes, un texto o las dos cosas.") };
    if (input.sendTo && !input.final) return { refused: fail("invalid_input", "sendTo va con final: true, cuando el sticker ya está bien.") };
    if (!input.sendTo) return { input };
    if (!bridgeConnected(ctx.services.db, ctx.now())) return { refused: fail("not_connected", NOT_CONNECTED) };
    try {
      return { input: { ...input, sendTo: { to: whatsappRecipient(ctx, input.sendTo.to).jid } } };
    } catch (error) {
      return { refused: fail("not_found", error instanceof WhatsAppQueryError ? error.message : "No encontré ese chat de WhatsApp.") };
    }
  },
  async execute(ctx, input) {
    const attachments = ctx.services.attachments;
    if (!attachments) return fail("disabled", "Los archivos del chat no están configurados en el servidor.");
    const exec = ctx.services.exec ?? defaultExec;
    const sources = [...(input.attachmentIds ?? []).map((attachmentId) => ({ attachmentId })), ...(input.transferIds ?? []).map((transferId) => ({ transferId }))];
    const layers: Raster[] = [];
    for (const source of sources) {
      const file = imageSource(ctx, source);
      if (typeof file === "string") return fail("not_found", file);
      let raster: Raster;
      try {
        raster = await toRaster(file, exec);
      } catch {
        return fail("invalid_input", `No pude leer «${file.name}» como imagen.`);
      }
      try {
        layers.push(prepareLayer(raster, input.removeBackground === true));
      } catch {
        return fail("invalid_input", `Al sacar el fondo de «${file.name}» no quedó nada visible: probá sin removeBackground o recortala con png_edit.`);
      }
    }
    const png = composeSticker({
      layers,
      layout: input.layout ?? "auto",
      ...(input.background ? { background: input.background } : {}),
      ...(input.text ? { text: { text: input.text, font: input.textFont ?? "Anton", color: input.textColor ?? "#ffffff", outline: input.outlineColor ?? "#000000", y: input.textY ?? POSITIONS[input.textPosition ?? "bottom"] } } : {}),
    });
    if (!input.final) {
      const preview = encodePng(previewOf(decodePng(png), "checker", STICKER_SIDE));
      return ok(SOURCE, [{ final: false, images: [{ mediaType: "image/png", data: preview.toString("base64") }] }], {
        note: "Es un borrador: el dueño no lo ve (la grilla roja es solo para ubicarte). Fijate que el texto se lea, esté bien escrito y no tape la cara ni lo importante; si no, corregí y llamá de nuevo. Si está bien, repetí lo mismo con final: true.",
      });
    }
    const key = `${ctx.turnId}:${JSON.stringify(input)}`;
    let result = saved.get(key);
    if (!result) {
      let webp: Buffer | undefined;
      try {
        webp = await toStickerWebp(png, exec);
      } catch {
        return fail("upstream_error", "No pude convertir el sticker a WebP; probá de nuevo en un rato.", true);
      }
      if (!webp) return fail("invalid_input", "El sticker quedó demasiado pesado para WhatsApp (más de 100 KB): probá con menos imágenes o un fondo más simple.");
      const name = safeFileName(`${input.name ?? (input.text ? input.text.slice(0, 40) : "sticker")}${STICKER_SUFFIX}`);
      const stored = attachments.save({ name, mediaType: STICKER_TYPE, data: webp }, ctx.now());
      if (!stored) return fail("internal", "No pude guardar el sticker.");
      saveToTransfers(ctx.services.transfers, { sender: "Sticker de Jarvis", name: stored.name, mediaType: STICKER_TYPE, data: webp }, ctx.now());
      ctx.emitCard(attachments.card(stored));
      result = { attachmentId: stored.id, name: stored.name, size: stored.size };
      if (saved.size > 200) saved.clear();
      saved.set(key, result);
    }
    if (!input.sendTo) return ok(SOURCE, [{ final: true, ...result }], { note: "El sticker ya está en el chat y en Creaciones. Para mandarlo, llamá otra vez con el mismo pedido y sendTo." });
    if (!bridgeConnected(ctx.services.db, ctx.now())) return fail("not_connected", NOT_CONNECTED);
    const chatJid = input.sendTo.to;
    const id = idempotencyKey(ctx.turnId, "sticker_make", { chat: chatJid, attachmentId: result.attachmentId });
    new WhatsAppOutbox(ctx.services.db).enqueue({ id, chatJid, text: "", attachmentId: result.attachmentId }, ctx.now());
    return ok(SOURCE, [{ final: true, ...result, outboxId: id, status: "queued" }], { note: "El sticker quedó en cola y el puente lo manda en unos segundos. No afirmes que llegó ni que lo vieron." });
  },
});

export const stickerTools = [stickerMake] as const;
