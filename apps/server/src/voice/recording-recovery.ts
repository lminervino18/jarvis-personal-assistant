import { NOTIFICATION_TITLE } from "../push/notification.js";
import type { Outbox } from "../worker/outbox.js";
import type { RecordingVault, SavedRecording } from "./recording-vault.js";

const PER_RUN = 3;

export interface RecoveryDeps {
  vault: RecordingVault;
  transcribe(file: { data: Uint8Array; mediaType: string; fileName: string }): Promise<string>;
  outbox: Outbox;
  timezone: string;
  now?: () => Date;
  log: { warn(fields: object, message: string): void; info(fields: object, message: string): void };
}

function when(item: SavedRecording, timezone: string): string {
  return new Date(item.createdAt).toLocaleString("es-AR", { timeZone: timezone, day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Transcribes the saved recordings that are still waiting and sends the owner their text; returns how many it could. */
export async function recoverRecordings(deps: RecoveryDeps): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    return await recoverWaiting(deps);
  } finally {
    running = false;
  }
}

let running = false;

async function recoverWaiting(deps: RecoveryDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  let recovered = 0;
  for (const item of deps.vault.pending().slice(0, PER_RUN)) {
    const data = deps.vault.audio(item.id);
    if (!data) {
      deps.vault.failed(item.id);
      deps.log.warn({ id: item.id }, "saved recording has no audio file");
      continue;
    }
    try {
      const text = (await deps.transcribe({ data, mediaType: "audio/wav", fileName: `${item.id}.wav` })).trim();
      const label = `${when(item, deps.timezone)} (${item.seconds} s)`;
      const chat = text ? `Recuperé tu grabación del ${label} que no se había podido transcribir:\n\n${text}` : `Tu grabación del ${label} no tenía voz que se entendiera.`;
      deps.outbox.enqueue({ kind: "push", dedupeKey: `recording:${item.id}:push`, payload: { title: NOTIFICATION_TITLE, category: "downloads", body: text ? "Recuperé una grabación que no se había podido transcribir." : "Una grabación guardada no tenía voz.", tag: `recording:${item.id}`, url: "/" } }, now);
      deps.outbox.enqueue({ kind: "chat_message", dedupeKey: `recording:${item.id}:chat`, payload: { text: chat, cards: [] } }, now);
      deps.vault.complete(item.id, text);
      deps.log.info({ id: item.id, seconds: item.seconds }, "saved recording transcribed");
      recovered += 1;
    } catch (error) {
      deps.vault.failed(item.id);
      deps.log.warn({ id: item.id, attempts: item.attempts + 1, err: error instanceof Error ? error.message : "unknown" }, "saved recording still not transcribed");
    }
  }
  return recovered;
}
