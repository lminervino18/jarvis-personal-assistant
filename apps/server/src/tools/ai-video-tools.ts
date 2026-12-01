import { WhatsAppQueryError } from "../integrations/whatsapp/message-reader.js";
import { bridgeConnected } from "../integrations/whatsapp/status.js";
import { fail, ok } from "./envelope.js";
import { defineTool } from "./types.js";
import { whatsappRecipient } from "./whatsapp-tools.js";

const SOURCE = { provider: "cutpro" };
const DEFAULT_SECONDS = 4;
const LEVEL_NAMES = { economico: "económico", normal: "normal", premium: "premium" } as const;

export const aiVideoCreate = defineTool({
  name: "ai_video_create",
  description: [
    "Genera un video corto con IA (cut.pro) en segundo plano y lo deja en el chat. Sirve para animar una foto o para armar una escena nueva con las personas y cosas de unas fotos, o solo con el prompt.",
    "Escribí el prompt en inglés y en detalle: qué pasa, cómo se mueve la cámara, luz, estilo y sonido. Si animás una foto, describí el movimiento, no lo que ya se ve.",
    "Fotos: sus id en attachmentIds (hasta 4). photos: animate (una sola foto, que cobra vida) o references (el video toma a las personas o cosas de las fotos y las pone en una escena nueva). Con varias fotos es references.",
    "level: economico (unos 6 créditos por 4 s, 18 con references), normal (Veo, con sonido: 15 créditos por 4 s, 42 con references) o premium (55 a 108). seconds: 4 por defecto.",
    "Los créditos son del plan de cut.pro del dueño: el gratis trae 15 por mes. Si el dueño ya dijo a quién mandarlo por WhatsApp, pasalo en sendTo (o «me»).",
  ].join(" "),
  prepare(ctx, input) {
    if (!ctx.services.aiVideos) return { refused: fail("disabled", "Los videos con IA no están configurados en el servidor (falta la clave de cut.pro).") };
    const photos = input.attachmentIds ?? [];
    for (const id of photos) {
      const attachment = ctx.services.attachments?.get(id);
      if (!attachment?.mediaType.startsWith("image/")) return { refused: fail("invalid_input", "Las fotos tienen que ser imágenes que mandó el dueño.") };
    }
    if (input.photos === "animate" && photos.length !== 1) return { refused: fail("invalid_input", "Para animar va una sola foto; con varias usá photos: references.") };
    if (!input.sendTo) return { input };
    if (!bridgeConnected(ctx.services.db, ctx.now())) return { refused: fail("not_connected", "WhatsApp no está conectado ahora: no puedo mandarlo.") };
    try {
      return { input: { ...input, sendTo: { ...input.sendTo, to: whatsappRecipient(ctx, input.sendTo.to).jid } } };
    } catch (error) {
      const message = error instanceof WhatsAppQueryError ? error.message : "No encontré ese chat de WhatsApp.";
      return { refused: fail("not_found", message) };
    }
  },
  describe(ctx, input) {
    return {
      title: "Crear video con IA",
      summary: input.prompt.slice(0, 120),
      details: [
        { label: "Nivel", value: LEVEL_NAMES[input.level ?? "normal"] },
        ...(input.sendTo ? [{ label: "Para", value: whatsappRecipient(ctx, input.sendTo.to).name }] : []),
      ],
    };
  },
  async execute(ctx, input) {
    const aiVideos = ctx.services.aiVideos;
    if (!aiVideos) return fail("disabled", "Los videos con IA no están configurados en el servidor.");
    const photoIds = input.attachmentIds ?? [];
    const photos = input.photos ?? (photoIds.length === 1 ? "animate" : "references");
    const level = input.level ?? "normal";
    const sendTo = input.sendTo ? { ...whatsappRecipient(ctx, input.sendTo.to), ...(input.sendTo.text ? { text: input.sendTo.text } : {}) } : undefined;
    aiVideos.start({ prompt: input.prompt, photoIds, photos, level, format: input.format ?? "portrait", seconds: input.seconds ?? DEFAULT_SECONDS, ...(sendTo ? { sendTo } : {}) });
    return ok(SOURCE, [{ status: "generating", level, ...(sendTo ? { sendTo: sendTo.name } : {}) }], {
      note: "Se genera en segundo plano (uno a cinco minutos) y aparece en el chat con lo que costó. No digas que ya está ni que lo mandaste.",
    });
  },
});

export const aiVideoTools = [aiVideoCreate] as const;
