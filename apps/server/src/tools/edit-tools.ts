import type { ToolFailure } from "@jarvis/contracts";
import { editInTransfers } from "../edits/edit-files.js";
import type { EditSource, EditStore } from "../edits/edit-store.js";
import { fail, ok } from "./envelope.js";
import { defineTool, type ToolContext } from "./types.js";

const SOURCE = { provider: "edits" };
const DISABLED = "El editor de video no está configurado en el servidor.";
const MEDIA = /^(video|audio|image)\//;
const MEDIA_NAME = /\.(mp4|mov|m4v|mkv|webm|avi|3gp|mp3|m4a|wav|aac|ogg|opus|flac|jpe?g|png|webp|heic|gif)$/i;
const WORK_NOTE =
  "Se edita en segundo plano: análisis del material, plan, preparación, render y control de calidad. Tarda varios minutos (un minuto de video puede llevar de 10 a 20) y el chat avisa cuando está listo con la tarjeta para verlo y descargarlo. No digas que ya está.";

function clock(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function store(ctx: ToolContext): EditStore | undefined {
  return ctx.services.edits;
}

/** The files the owner pointed to, checked to exist and to be video, sound or pictures. */
function sources(ctx: ToolContext, files: readonly ({ attachmentId: string } | { transferId: string })[]): EditSource[] | ToolFailure {
  const found: EditSource[] = [];
  for (const file of files) {
    if ("attachmentId" in file) {
      const attachment = ctx.services.attachments?.get(file.attachmentId);
      if (!attachment) return fail("not_found", "Uno de los adjuntos ya no está: pedile al dueño que lo mande de nuevo.");
      if (!MEDIA.test(attachment.mediaType) && !MEDIA_NAME.test(attachment.name)) return fail("invalid_input", `«${attachment.name}» no es un video, un audio ni una foto.`);
      found.push({ kind: "attachment", id: attachment.id, name: attachment.name });
    } else {
      const transfer = ctx.services.transfers?.store.get(file.transferId, ctx.now());
      if (!transfer) return fail("not_found", "Uno de los archivos ya no está en Transferencias (se borran a las 24 horas).");
      if (!MEDIA.test(transfer.mediaType) && !MEDIA_NAME.test(transfer.name)) return fail("invalid_input", `«${transfer.name}» no es un video, un audio ni una foto.`);
      found.push({ kind: "transfer", id: transfer.id, name: transfer.name });
    }
  }
  return found;
}

export const videoEdit = defineTool({
  name: "video_edit",
  description:
    "Edita un video con el material crudo del dueño (videos, fotos, audios, música, logos), como un editor profesional: analiza qué se dice y cómo suena la música, arma el corte, el encuadre, los subtítulos, los gráficos con los datos, la música y los efectos, y lo renderiza con control de calidad. Sirve para gente hablando a cámara, resúmenes de deportes, juntadas, viajes y eventos, y piezas para clientes o redes. El material viene de adjuntos del chat, de WhatsApp (bajalo antes con whatsapp_get_file) o de Transferencias. Pasá en instructions el pedido completo con las palabras del dueño (para qué es, estilo, duración, formato, textos, datos). Música solo la que el dueño pasa o nombra: si nombra un tema, bajalo primero de YouTube a Transferencias y sumalo a files. No es video_create (ese es el video narrado por Jarvis).",
  async execute(ctx, input) {
    const edits = store(ctx);
    if (!edits) return fail("disabled", DISABLED);
    const found = sources(ctx, input.files);
    if (!Array.isArray(found)) return found;
    const version = edits.create({ title: input.title ?? "Video editado", instructions: input.instructions, sources: found }, ctx.now());
    const card = edits.card(version.editId);
    if (card) ctx.emitCard(card);
    return ok(SOURCE, [{ editId: version.editId, version: version.version, status: version.status, files: found.length }], { note: WORK_NOTE });
  },
});

export const videoEditStatus = defineTool({
  name: "video_edit_status",
  description: "Estado de un video editado (avance, duración, lo que decidió el editor, avisos y controles de calidad) o, sin editId, la lista de los últimos.",
  async execute(ctx, input) {
    const edits = store(ctx);
    if (!edits) return fail("disabled", DISABLED);
    if (!input.editId) return ok(SOURCE, edits.list(10).map((edit) => ({ editId: edit.id, title: edit.title, version: edit.currentVersion, status: edit.status, updatedAt: edit.updatedAt })));
    const current = edits.version(input.editId);
    const edit = edits.get(input.editId);
    if (!current || !edit) return fail("not_found", "No encuentro ese video editado.");
    const ready = edits.latestReady(input.editId);
    return ok(SOURCE, [
      {
        editId: edit.id,
        title: current.plan?.title ?? edit.title,
        version: current.version,
        status: current.status,
        progress: Math.round(current.progress * 100),
        ...(current.error ? { error: current.error } : {}),
        ...(ready?.result
          ? {
              readyVersion: ready.version,
              duration: clock(ready.result.durationMs),
              notes: ready.result.notes,
              warnings: ready.result.warnings,
              checks: ready.result.checks.map((check) => `${check.ok ? "✓" : "✗"} ${check.name}: ${check.detail}`),
            }
          : {}),
        ...(current.plan ? { plan: { format: current.plan.format, clips: current.plan.clips.length, subtitles: current.plan.subtitles.enabled, music: current.plan.music.map((part) => part.source), graphics: current.plan.graphics.length } } : {}),
        sources: edit.sources.map((source) => source.name),
      },
    ]);
  },
});

export const videoEditRevise = defineTool({
  name: "video_edit_revise",
  description:
    "Hace una versión nueva de un video editado con los cambios que pide el dueño, con sus palabras («más corto», «sin subtítulos», «otra música», «sacá la parte donde…», «en horizontal»); se puede sumar material nuevo en files. El editor cambia solo lo pedido y vuelve a renderizar; la versión anterior sigue disponible hasta que la nueva está lista.",
  async execute(ctx, input) {
    const edits = store(ctx);
    if (!edits) return fail("disabled", DISABLED);
    const found = sources(ctx, input.files ?? []);
    if (!Array.isArray(found)) return found;
    const version = edits.revise(input.editId, input.changes, found, ctx.now());
    if (!version) return fail("not_found", "No encuentro ese video editado.");
    const card = edits.card(version.editId);
    if (card) ctx.emitCard(card);
    return ok(SOURCE, [{ editId: version.editId, version: version.version, status: version.status }], { note: WORK_NOTE });
  },
});

export const videoEditFile = defineTool({
  name: "video_edit_file",
  description:
    "Deja la última versión lista de un video editado en Transferencias, en calidad original, y devuelve su transferId para mandarla con transfer_send. Por WhatsApp el dueño la quiere como link de descarga sin pérdida: usá asLink: true.",
  async execute(ctx, input) {
    const edits = store(ctx);
    const transfers = ctx.services.transfers;
    if (!edits || !transfers?.dir) return fail("disabled", DISABLED);
    const transfer = editInTransfers(edits, { store: transfers.store, dir: transfers.dir }, input.editId, ctx.now());
    if (!transfer) return fail("not_found", edits.get(input.editId) ? "Todavía no hay una versión lista de ese video." : "No encuentro ese video editado.");
    return ok(SOURCE, [{ transferId: transfer.id, name: transfer.name, size: transfer.size, expiresAt: transfer.expiresAt }]);
  },
});

export const editTools = [videoEdit, videoEditStatus, videoEditRevise, videoEditFile] as const;
