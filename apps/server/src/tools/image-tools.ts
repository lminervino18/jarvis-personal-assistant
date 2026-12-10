import type { ToolInput } from "@jarvis/contracts";
import type { ImageFile } from "../images/codex-image.js";
import { WhatsAppQueryError } from "../integrations/whatsapp/message-reader.js";
import { bridgeConnected } from "../integrations/whatsapp/status.js";
import { fail, ok } from "./envelope.js";
import { imageSource } from "./png-tools.js";
import { defineTool, type ToolContext } from "./types.js";
import { whatsappRecipient } from "./whatsapp-tools.js";

const SOURCE = { provider: "images" };
const QUALITY_NAMES = { low: "baja", medium: "media", high: "alta" } as const;
const MAX_REFERENCES = 4;

function references(ctx: ToolContext, input: ToolInput<"image_create">): ImageFile[] | string {
  const sources = [...(input.attachmentIds ?? []).map((attachmentId) => ({ attachmentId })), ...(input.transferIds ?? []).map((transferId) => ({ transferId }))];
  if (sources.length > MAX_REFERENCES) return `Puedo usar hasta ${MAX_REFERENCES} imágenes de referencia.`;
  const files: ImageFile[] = [];
  for (const source of sources) {
    const file = imageSource(ctx, source);
    if (typeof file === "string") return file;
    files.push(file);
  }
  return files;
}

export const imageCreate = defineTool({
  name: "image_create",
  description:
    "Genera una imagen con el plan de ChatGPT del dueño (si no tiene cuota, con la API de OpenAI) en segundo plano, y la deja en el chat y en Creaciones. Para editar o crear a partir de imágenes, pasá hasta 4 referencias: attachmentIds (fotos del chat, de WhatsApp con whatsapp_get_file, de Drive con drive_download, o imágenes que ya generaste) o transferIds (de Archivos o Creaciones). format: square, portrait (vertical, para historias y reels) o landscape. Si el dueño ya dijo a quién mandarla por WhatsApp, pasalo en sendTo (o «me» para su propio chat): se manda sola apenas está lista. Si pidió hacer algo más con ella cuando esté (meterla en una edición, subirla a Drive, ponerla en una página, hacerla PNG transparente, mandarla por mail…), escribilo en then, completo y con los ids que hagan falta: cuando esté lista vas a seguir vos solo con eso. Escribí el prompt en detalle, en el idioma que mejor describa la imagen.",
  prepare(ctx, input) {
    if (!ctx.services.images) return { refused: fail("disabled", "La generación de imágenes no está configurada en el servidor.") };
    const files = references(ctx, input);
    if (typeof files === "string") return { refused: fail("invalid_input", files) };
    if (!input.sendTo) return { input };
    if (!bridgeConnected(ctx.services.db, ctx.now())) return { refused: fail("not_connected", "WhatsApp no está conectado ahora: no puedo mandarla.") };
    try {
      return { input: { ...input, sendTo: { ...input.sendTo, to: whatsappRecipient(ctx, input.sendTo.to).jid } } };
    } catch (error) {
      const message = error instanceof WhatsAppQueryError ? error.message : "No encontré ese chat de WhatsApp.";
      return { refused: fail("not_found", message) };
    }
  },
  needsConfirmation: (input) => input.sendTo !== undefined || input.then !== undefined,
  describe(ctx, input) {
    return {
      title: "Crear imagen",
      summary: input.prompt.slice(0, 120),
      details: [
        { label: "Calidad", value: QUALITY_NAMES[input.quality ?? "medium"] },
        ...(input.sendTo ? [{ label: "Para", value: whatsappRecipient(ctx, input.sendTo.to).name }] : []),
        ...(input.then ? [{ label: "Después", value: input.then }] : []),
      ],
    };
  },
  async execute(ctx, input) {
    const images = ctx.services.images;
    if (!images) return fail("disabled", "La generación de imágenes no está configurada en el servidor.");
    const files = references(ctx, input);
    if (typeof files === "string") return fail("invalid_input", files);
    const sendTo = input.sendTo ? { ...whatsappRecipient(ctx, input.sendTo.to), ...(input.sendTo.text ? { text: input.sendTo.text } : {}) } : undefined;
    images.start({
      prompt: input.prompt,
      references: files,
      quality: input.quality ?? "medium",
      format: input.format ?? "square",
      ...(sendTo ? { sendTo } : {}),
      ...(input.then ? { then: input.then } : {}),
      skipConfirmations: ctx.security.skipConfirmations === true,
    });
    return ok(SOURCE, [{ status: "generating", references: files.length, ...(sendTo ? { sendTo: sendTo.name } : {}), ...(input.then ? { then: input.then } : {}) }], {
      note: input.then
        ? "Se genera en segundo plano (1 a 4 minutos). Cuando esté lista vas a recibir un aviso y ahí hacés lo de then: no lo hagas ahora ni digas que ya está."
        : "Se genera en segundo plano (1 a 4 minutos) y aparece en el chat. No digas que ya está ni que la mandaste.",
    });
  },
});

export const imageTools = [imageCreate] as const;
