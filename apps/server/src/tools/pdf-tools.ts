import { safeFileName } from "../tasks/workspace.js";
import { pageCount, renderPdf, type PdfImage } from "../pdfs/pdf-document.js";
import { assemblePdf, PdfEditError, type PdfSource } from "../pdfs/pdf-edit.js";
import { saveToTransfers } from "../transfers/transfer-output.js";
import { fail, ok } from "./envelope.js";
import { defineTool } from "./types.js";

const SOURCE = { provider: "pdf" };
const EMBEDDABLE = new Set(["image/jpeg", "image/png"]);

export const pdfCreate = defineTool({
  name: "pdf_create",
  description:
    "Arma un PDF nuevo desde cero con lo que pida el dueño, en bloques y en orden: heading, text, list, table (columnas y filas), chart (bar, line o pie con labels y series), image (una foto del chat, JPEG o PNG, por attachmentId), note (un recuadro para lo más importante), link y pagebreak. Sale blanco y simple, sin ninguna marca ni firma de Jarvis; solo lleva la marca con branded: true si el dueño la pide. Con showTitle: false empieza directo con los bloques, sin título ni fecha. Para unir, recortar o reordenar PDFs que ya existen, o poner fotos en un PDF, usá pdf_edit. Escribí todo el contenido vos, prolijo y en rioplatense, con datos confirmados: si salen de WebSearch, poné la fecha de la búsqueda y las fuentes como links. Queda como archivo en el chat; para mandarlo usá whatsapp_send o gmail_send con su attachmentId.",
  prepare(ctx, input) {
    if (!ctx.services.attachments) return { refused: fail("disabled", "Los archivos del chat no están configurados en el servidor.") };
    for (const block of input.blocks) {
      if (block.type !== "image") continue;
      const attachment = ctx.services.attachments.get(block.attachmentId);
      if (!attachment) return { refused: fail("not_found", "Una de las fotos ya no está en el chat.") };
      if (!EMBEDDABLE.has(attachment.mediaType)) return { refused: fail("invalid_input", `«${attachment.name}» no es JPEG ni PNG: el PDF no puede llevarla.`) };
    }
    return { input };
  },
  async execute(ctx, input) {
    const attachments = ctx.services.attachments;
    if (!attachments) return fail("disabled", "Los archivos del chat no están configurados en el servidor.");
    const images = new Map<string, PdfImage>();
    for (const block of input.blocks) {
      if (block.type !== "image" || images.has(block.attachmentId)) continue;
      const stored = attachments.read(block.attachmentId);
      if (stored) images.set(block.attachmentId, { dataUrl: `data:${stored.attachment.mediaType};base64,${stored.data.toString("base64")}` });
    }
    const date = new Intl.DateTimeFormat("es-AR", { dateStyle: "long", timeZone: ctx.services.timezone }).format(ctx.now());
    const pdf = await renderPdf({
      title: input.title,
      ...(input.subtitle ? { subtitle: input.subtitle } : {}),
      blocks: input.blocks,
      ownerName: ctx.services.ownerName ?? "su dueño",
      date,
      images,
      ...(input.branded ? { branded: true } : {}),
      ...(input.showTitle === false ? { showTitle: false } : {}),
    });
    const saved = attachments.save({ name: safeFileName(`${input.fileName ?? input.title}.pdf`), mediaType: "application/pdf", data: pdf }, ctx.now());
    if (!saved) return fail("invalid_input", "El PDF quedó demasiado pesado. Sacale fotos o achicá tablas.");
    saveToTransfers(ctx.services.transfers, { sender: "PDF de Jarvis", name: saved.name, mediaType: "application/pdf", data: pdf }, ctx.now());
    ctx.emitCard(attachments.card(saved));
    return ok(SOURCE, [{ attachmentId: saved.id, name: saved.name, pages: pageCount(pdf), size: saved.size }], {
      note: "El PDF ya está en el chat. Para mandarlo a alguien usá whatsapp_send o gmail_send con este attachmentId.",
    });
  },
});

const IMAGE_TYPES = { "image/jpeg": "image/jpeg", "image/png": "image/png" } as const;

export const pdfEdit = defineTool({
  name: "pdf_edit",
  description:
    "Arma un PDF nuevo con piezas de archivos que ya están en el chat, sin marca ni nada agregado: unir varios PDFs, quedarse con algunas páginas (pages: «1-3,5», «2-», «último»), sacar páginas (without: «1» saca la primera), reordenar, girar (rotate) y poner fotos JPEG o PNG como páginas. Las partes van en el orden que las pongas y el original no se toca. Los ids salen de los adjuntos del mensaje o de chat_files (también los escaneos). Queda como archivo en el chat; para mandarlo usá whatsapp_send o gmail_send con su attachmentId.",
  prepare(ctx, input) {
    if (!ctx.services.attachments) return { refused: fail("disabled", "Los archivos del chat no están configurados en el servidor.") };
    for (const part of input.parts) {
      const attachment = ctx.services.attachments.get(part.attachmentId);
      if (!attachment) return { refused: fail("not_found", "Uno de los archivos ya no está en el chat.") };
      if (attachment.mediaType !== "application/pdf" && !(attachment.mediaType in IMAGE_TYPES)) {
        return { refused: fail("invalid_input", `«${attachment.name}» no es un PDF ni una foto JPEG o PNG.`) };
      }
    }
    return { input };
  },
  async execute(ctx, input) {
    const attachments = ctx.services.attachments;
    if (!attachments) return fail("disabled", "Los archivos del chat no están configurados en el servidor.");
    const sources: PdfSource[] = [];
    for (const part of input.parts) {
      const stored = attachments.read(part.attachmentId);
      if (!stored) return fail("not_found", "Uno de los archivos ya no está en el chat.");
      const { attachment, data } = stored;
      const rotate = part.rotate ? { rotate: part.rotate } : {};
      if (attachment.mediaType === "application/pdf") {
        sources.push({ kind: "pdf", name: attachment.name, data, ...(part.pages ? { pages: part.pages } : {}), ...(part.without ? { without: part.without } : {}), ...rotate });
      } else {
        sources.push({ kind: "image", name: attachment.name, data, mediaType: IMAGE_TYPES[attachment.mediaType as keyof typeof IMAGE_TYPES], ...rotate });
      }
    }
    let built;
    try {
      built = await assemblePdf(sources);
    } catch (error) {
      if (error instanceof PdfEditError) return fail("invalid_input", error.message);
      throw error;
    }
    const first = attachments.get(input.parts[0]!.attachmentId);
    const base = input.fileName ?? first?.name.replace(/\.[^.]+$/, "") ?? "PDF";
    const saved = attachments.save({ name: safeFileName(`${base}.pdf`), mediaType: "application/pdf", data: built.data }, ctx.now());
    if (!saved) return fail("invalid_input", "El PDF quedó demasiado pesado.");
    saveToTransfers(ctx.services.transfers, { sender: "PDF de Jarvis", name: saved.name, mediaType: "application/pdf", data: built.data }, ctx.now());
    ctx.emitCard(attachments.card(saved));
    return ok(SOURCE, [{ attachmentId: saved.id, name: saved.name, pages: built.pages, size: saved.size }], {
      note: "El PDF ya está en el chat. Para mandarlo a alguien usá whatsapp_send o gmail_send con este attachmentId.",
    });
  },
});

export const pdfTools = [pdfCreate, pdfEdit] as const;
