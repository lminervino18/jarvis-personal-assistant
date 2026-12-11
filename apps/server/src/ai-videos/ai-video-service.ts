import { randomUUID } from "node:crypto";
import type { Card } from "@jarvis/contracts";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import { saveToTransfers, type TransferSink } from "../transfers/transfer-output.js";
import type { Outbox } from "../worker/outbox.js";

const API = "https://api.cut.pro/api/v1";
const NOTIFICATION_TITLE = "J.A.R.V.IS";
const REQUEST_TIMEOUT_MS = 90_000;
/** Each status check waits this long on cut.pro's side before answering «still processing». */
const WAIT_SECONDS = 60;
const MAX_WAIT_MS = 25 * 60_000;
const RESOLUTION = "720p";

export type AiVideoLevel = "economico" | "normal" | "premium";
export type AiVideoFormat = "portrait" | "landscape";
/** What the photos are for: the first frame that comes alive, or people and things the new video takes. */
export type AiVideoPhotos = "animate" | "references";
type Mode = "text" | "image" | "references";

/**
 * The model for each level and input. Credits at 720p quoted on 2026-12-01: economico 9 for 6 s
 * (18 for 5 s with references), normal 15 for 4 s with sound (42 for 5 s with references),
 * premium 55 to 86 for 4 s (108 for 5 s with references).
 */
const MODELS: Record<AiVideoLevel, Record<Mode, string>> = {
  economico: { text: "xai/grok-imagine-video-1.5-lite", image: "xai/grok-imagine-video-1.5-lite", references: "bytedance/seedance-2-mini" },
  normal: { text: "google/veo-3.1-lite", image: "google/veo-3.1-lite", references: "bytedance/seedance-2-fast" },
  premium: { text: "google/veo-3.1-fast", image: "google/veo-3.1-fast", references: "bytedance/seedance-2" },
};
const RATIOS: Record<AiVideoFormat, string> = { portrait: "9:16", landscape: "16:9" };

export interface AiVideoRequest {
  prompt: string;
  photoIds: string[];
  photos: AiVideoPhotos;
  level: AiVideoLevel;
  format: AiVideoFormat;
  seconds: number;
  /** A resolved WhatsApp chat that gets the video when it is ready. */
  sendTo?: { jid: string; name: string; text?: string };
}

export interface AiVideoServiceDeps {
  apiKey: string;
  attachments: AttachmentStore;
  transfers?: TransferSink;
  outbox: Outbox;
  /** Queues the video for a WhatsApp chat; the bridge sends it at most once. */
  sendWhatsApp(input: { jid: string; text: string; attachmentId: string }): void;
  log: { info(data: object, message: string): void; warn(data: object, message: string): void };
  fetchFn?: typeof fetch;
  now?(): Date;
  sleep?(ms: number): Promise<void>;
}

/** A refusal or failure from cut.pro, in words the owner can act on. */
export class AiVideoError extends Error {}

interface ApiError {
  code?: string;
}

interface ApiResult {
  ok: boolean;
  status: number;
  json: Record<string, unknown>;
  error?: ApiError;
}

const REASONS: Record<string, string> = {
  INSUFFICIENT_CREDITS: "No alcanzan los créditos de cut.pro: cargá más o pasá a un plan pago en cut.pro.",
  REAL_FACES_BLOCKED: "cut.pro lo bloqueó porque reconoció caras de personas reales. Probá con otra foto o sin caras.",
  SAFETY_BLOCKED: "cut.pro lo rechazó por su política de contenido.",
  COPYRIGHT_BLOCKED: "cut.pro lo rechazó por derechos de autor.",
  MODEL_UNAVAILABLE: "Ese modelo de cut.pro no está disponible ahora.",
  TOO_MANY_RUNNING: "cut.pro ya está generando otros videos; probá en un rato.",
  STORAGE_LIMIT_EXCEEDED: "Se llenó el espacio de la cuenta de cut.pro.",
  TIMEOUT: "cut.pro tardó demasiado y lo canceló; se devuelven los créditos.",
  MEDIA_FAILED: "cut.pro no pudo generarlo; se devuelven los créditos.",
};

function failure(status: number, error: ApiError | undefined): string {
  const reason = error?.code ? REASONS[error.code] : undefined;
  if (reason) return reason;
  if (status === 401 || status === 403) return "cut.pro no aceptó la clave de la API.";
  if (status === 429) return "cut.pro está limitando los pedidos; probá en un rato.";
  return `cut.pro no pudo generar el video${error?.code ? ` (${error.code})` : ""}.`;
}

function modeOf(request: AiVideoRequest): Mode {
  if (request.photoIds.length === 0) return "text";
  return request.photos === "animate" ? "image" : "references";
}

/** Generates short AI videos with cut.pro in the background and leaves them in the chat (and WhatsApp when asked). */
export class AiVideoService {
  private readonly jobs = new Set<Promise<void>>();

  constructor(private readonly deps: AiVideoServiceDeps) {}

  /** Starts one generation and returns at once; the chat hears when it ends. */
  start(request: AiVideoRequest): string {
    const id = randomUUID();
    const job = this.generate(id, request).finally(() => this.jobs.delete(job));
    this.jobs.add(job);
    return id;
  }

  /** Resolves when every running generation ended (for tests and shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.jobs]);
  }

  private async generate(id: string, request: AiVideoRequest): Promise<void> {
    const started = Date.now();
    try {
      const { generationId, credits } = await this.submit(id, request);
      const data = await this.result(generationId);
      const now = this.now();
      const saved = this.deps.attachments.save({ name: `video-ia-${id.slice(0, 8)}.mp4`, mediaType: "video/mp4", data }, now);
      if (!saved) throw new AiVideoError("El video salió demasiado grande para guardarlo.");
      saveToTransfers(this.deps.transfers, { sender: "Video con IA", name: saved.name, mediaType: saved.mediaType, data }, now);
      this.deps.log.info({ level: request.level, photos: request.photoIds.length, seconds: request.seconds, credits, ms: Date.now() - started }, "ai video created");
      const card: Card = { kind: "attachment", attachmentId: saved.id, name: saved.name, mediaType: saved.mediaType, size: saved.size };
      if (request.sendTo) this.deps.sendWhatsApp({ jid: request.sendTo.jid, text: request.sendTo.text ?? "", attachmentId: saved.id });
      const sent = request.sendTo ? ` y se lo mandé a ${request.sendTo.name}` : "";
      this.notify(`ai-video-ready:${id}`, { text: `Listo el video${sent} (${credits} créditos de cut.pro). [video ${saved.id}]`, cards: [card] }, `Listo el video${sent}`);
    } catch (error) {
      const message = error instanceof AiVideoError ? error.message : "No pude generar el video.";
      this.deps.log.warn({ err: message }, "ai video failed");
      this.notify(`ai-video-failed:${id}`, { text: `No pude hacer el video: ${message}`, cards: [] }, "No pude hacer el video");
    }
  }

  /**
   * Uploads the photos, asks the price, checks the balance covers it and starts the generation at that
   * price. cut.pro rounds a length its model does not offer up to the next one, and the quote says which.
   */
  private async submit(id: string, request: AiVideoRequest): Promise<{ generationId: string; credits: number }> {
    const imageIds: string[] = [];
    for (const photoId of request.photoIds) imageIds.push(await this.upload(photoId));
    const mode = modeOf(request);
    const body: Record<string, unknown> = {
      kind: "video",
      model: MODELS[request.level][mode],
      mode,
      prompt: request.prompt,
      seconds: request.seconds,
      aspect_ratio: RATIOS[request.format],
      resolution: RESOLUTION,
      ...(imageIds.length ? { image_ids: imageIds } : {}),
    };
    const quote = await this.call("POST", "/generations/quote", body);
    if (!quote.ok) throw new AiVideoError(failure(quote.status, quote.error));
    const credits = Number(quote.json.credits);
    if (typeof quote.json.seconds === "number") body.seconds = quote.json.seconds;
    const balance = await this.call("GET", "/balance");
    if (balance.ok && balance.json.unlimited !== true && Number(balance.json.balance) < credits) {
      throw new AiVideoError(`Cuesta ${credits} créditos de cut.pro y quedan ${Number(balance.json.balance)}. Probá en nivel económico, más corto, o cargá créditos en cut.pro.`);
    }
    const created = await this.call("POST", "/generations", { ...body, credits }, { "idempotency-key": id });
    if (!created.ok) throw new AiVideoError(failure(created.status, created.error));
    const generationId = String(created.json.id ?? "");
    if (!generationId) throw new AiVideoError("cut.pro no devolvió la generación.");
    return { generationId, credits };
  }

  private async upload(photoId: string): Promise<string> {
    const file = this.deps.attachments.read(photoId);
    if (!file) throw new AiVideoError("No encontré una de las fotos.");
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(file.data)], { type: file.attachment.mediaType }), file.attachment.name);
    const uploaded = await this.call("POST", "/generations/media", form);
    if (!uploaded.ok || !uploaded.json.id) throw new AiVideoError(failure(uploaded.status, uploaded.error));
    return String(uploaded.json.id);
  }

  /** Waits until the generation is ready and downloads the full-quality file. */
  private async result(generationId: string): Promise<Buffer> {
    const deadline = Date.now() + MAX_WAIT_MS;
    for (;;) {
      const state = await this.call("GET", `/generations/${encodeURIComponent(generationId)}?wait=${WAIT_SECONDS}`);
      if (state.ok && state.json.status === "ready") break;
      if (state.ok && state.json.status === "failed") throw new AiVideoError(failure(200, { code: String(state.json.error_code ?? "") }));
      if (!state.ok && state.status !== 429 && state.status < 500) throw new AiVideoError(failure(state.status, state.error));
      if (Date.now() > deadline) throw new AiVideoError("cut.pro sigue procesando después de 25 minutos; el video va a quedar en tu cuenta de cut.pro.");
      if (!state.ok) await (this.deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))))(10_000);
    }
    const download = await this.call("GET", `/generations/${encodeURIComponent(generationId)}/download`);
    const url = download.ok && typeof download.json.url === "string" ? download.json.url : "";
    if (!url) throw new AiVideoError(failure(download.status, download.error));
    const response = await (this.deps.fetchFn ?? fetch)(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => undefined);
    if (!response?.ok) throw new AiVideoError("No pude bajar el video de cut.pro.");
    return Buffer.from(await response.arrayBuffer());
  }

  private async call(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown> | FormData,
    extraHeaders: Record<string, string> = {},
  ): Promise<ApiResult> {
    const isJson = body !== undefined && !(body instanceof FormData);
    const headers: Record<string, string> = { "x-api-key": this.deps.apiKey, ...(isJson ? { "content-type": "application/json" } : {}), ...extraHeaders };
    let response: Response;
    try {
      response = await (this.deps.fetchFn ?? fetch)(`${API}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: isJson ? JSON.stringify(body) : (body as FormData) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, status: 0, json: {} };
    }
    const json = ((await response.json().catch(() => undefined)) ?? {}) as Record<string, unknown>;
    return { ok: response.ok, status: response.status, json, ...(response.ok ? {} : { error: { code: typeof json.code === "string" ? json.code : undefined } }) };
  }

  private notify(key: string, chat: { text: string; cards: Card[] }, push: string): void {
    const now = this.now();
    this.deps.outbox.enqueue({ kind: "chat_message", dedupeKey: `${key}:chat`, payload: chat }, now);
    this.deps.outbox.enqueue({ kind: "push", dedupeKey: `${key}:push`, payload: { title: NOTIFICATION_TITLE, category: "creations", body: push, tag: key, url: "/" } }, now);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}
