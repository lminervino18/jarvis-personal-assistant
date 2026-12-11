import { randomUUID } from "node:crypto";
import type { Card } from "@jarvis/contracts";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import { saveToTransfers, type TransferSink } from "../transfers/transfer-output.js";
import type { Outbox } from "../worker/outbox.js";
import { CodexImageError, imageType, type CodexImages, type ImageFile } from "./codex-image.js";

const API = "https://api.openai.com/v1/images";
const DEFAULT_MODEL = "gpt-image-2";
const TIMEOUT_MS = 3 * 60_000;
const NOTIFICATION_TITLE = "J.A.R.V.IS";

const SIZES = { square: "1024x1024", portrait: "1024x1536", landscape: "1536x1024" } as const;
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export type ImageQuality = "low" | "medium" | "high";
export type ImageFormat = keyof typeof SIZES;

export interface ImageRequest {
  prompt: string;
  /** Pictures to edit or build on, already read from the chat, WhatsApp, Drive or Archivos. */
  references: ImageFile[];
  quality: ImageQuality;
  format: ImageFormat;
  /** A resolved WhatsApp chat that gets the image when it is ready. */
  sendTo?: { jid: string; name: string; text?: string };
  /** What the owner asked to do with the image once it is ready: JARVIS carries on with it by itself. */
  then?: string;
  /** The request came from the owner's WhatsApp, so the follow-up does not wait for confirmations either. */
  skipConfirmations?: boolean;
}

export interface ImageServiceDeps {
  /** Generation on the owner's ChatGPT plan, always tried first. */
  codex?: Pick<CodexImages, "generate">;
  /** OpenAI API key, used only when ChatGPT has no quota left or Codex is down. */
  apiKey?: string;
  attachments: AttachmentStore;
  transfers?: TransferSink;
  outbox: Outbox;
  /** Queues the image for a WhatsApp chat; the bridge sends it at most once. */
  sendWhatsApp(input: { jid: string; text: string; attachmentId: string }): void;
  /** Starts a JARVIS turn that carries on with the ready image. */
  followUp?(input: { text: string; skipConfirmations: boolean }): void;
  log: { info(data: object, message: string): void; warn(data: object, message: string): void };
  model?: string;
  fetchFn?: typeof fetch;
  now?(): Date;
}

/** A refusal or failure, in words the owner can act on. */
export class ImageError extends Error {}

function failure(status: number, code: string | undefined): string {
  if (code === "insufficient_quota" || code === "credit_balance_exhausted") return "OpenAI no tiene crédito: cargalo en platform.openai.com › Billing.";
  if (code === "moderation_blocked" || code === "content_policy_violation") return "OpenAI rechazó el pedido por su política de contenido.";
  if (status === 401 || status === 403) return "OpenAI no aceptó la clave de la API.";
  if (status === 429) return "OpenAI está limitando los pedidos; probá en un rato.";
  return "OpenAI no pudo generar la imagen.";
}

/** The turn that carries on with a ready image, as the system tells it to JARVIS. */
export function imageFollowUpPrompt(attachmentId: string, transferId: string | undefined, then: string): string {
  const creations = transferId ? ` y en Creaciones con transferId ${transferId}` : "";
  return [
    `[Aviso del sistema] Ya está la imagen que generaste: está en el chat con attachmentId ${attachmentId}${creations}.`,
    `Cuando la pediste quedó esto por hacer con ella: «${then}». Hacelo ahora con tus herramientas, sin generarla de nuevo, y contá en una frase qué hiciste. Si una herramienta te deja la acción esperando su OK en una tarjeta, decíselo en una frase.`,
  ].join("\n");
}

/** Generates images in the background, on ChatGPT first, and leaves them in the chat (and WhatsApp when asked). */
export class ImageService {
  private readonly jobs = new Set<Promise<void>>();

  constructor(private readonly deps: ImageServiceDeps) {}

  /** Starts one generation and returns at once; the chat hears when it ends. */
  start(request: ImageRequest): string {
    const id = randomUUID();
    const job = this.generate(id, request).finally(() => this.jobs.delete(job));
    this.jobs.add(job);
    return id;
  }

  /** Resolves when every running generation ended (for tests and shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.jobs]);
  }

  private async generate(id: string, request: ImageRequest): Promise<void> {
    const started = Date.now();
    try {
      const { data, via } = await this.create(request);
      const mediaType = imageType(data);
      if (!mediaType) throw new ImageError("La imagen llegó dañada.");
      const now = this.now();
      const saved = this.deps.attachments.save({ name: `imagen-${id.slice(0, 8)}.${EXTENSIONS[mediaType]}`, mediaType, data }, now);
      if (!saved) throw new ImageError("No pude guardar la imagen.");
      const kept = saveToTransfers(this.deps.transfers, { sender: "Imagen de Jarvis", name: saved.name, mediaType: saved.mediaType, data }, now);
      this.deps.log.info({ via, quality: request.quality, references: request.references.length, ms: Date.now() - started }, "image created");
      const card: Card = { kind: "attachment", attachmentId: saved.id, name: saved.name, mediaType: saved.mediaType, size: saved.size };
      if (request.sendTo) this.deps.sendWhatsApp({ jid: request.sendTo.jid, text: request.sendTo.text ?? "", attachmentId: saved.id });
      const sent = request.sendTo ? ` y se la mandé a ${request.sendTo.name}` : "";
      const paid = via === "api" ? " (con la API de OpenAI: ChatGPT Plus no tenía cuota)" : "";
      this.notify(`image-ready:${id}`, { text: `Lista la imagen${sent}${paid}. [imagen ${saved.id}]`, cards: [card] }, `Lista la imagen${sent}`);
      if (request.then) this.deps.followUp?.({ text: imageFollowUpPrompt(saved.id, kept?.id, request.then), skipConfirmations: request.skipConfirmations === true });
    } catch (error) {
      const message = error instanceof ImageError ? error.message : "No pude generar la imagen.";
      this.deps.log.warn({ err: message }, "image failed");
      this.notify(`image-failed:${id}`, { text: `No pude hacer la imagen: ${message}`, cards: [] }, "No pude hacer la imagen");
    }
  }

  private async create(request: ImageRequest): Promise<{ data: Buffer; via: "chatgpt" | "api" }> {
    const { codex, apiKey } = this.deps;
    if (codex) {
      try {
        return { data: await codex.generate({ prompt: request.prompt, references: request.references, format: request.format }), via: "chatgpt" };
      } catch (error) {
        if (!(error instanceof CodexImageError)) throw error;
        if (!apiKey || error.code === "refused") throw new ImageError(error.message);
        this.deps.log.warn({ code: error.code }, "codex image unavailable, using the API");
      }
    }
    if (!apiKey) throw new ImageError("No hay con qué generar imágenes en el servidor.");
    return { data: await this.callApi(request, apiKey), via: "api" };
  }

  private async callApi(request: ImageRequest, apiKey: string): Promise<Buffer> {
    const model = this.deps.model ?? DEFAULT_MODEL;
    const fields = { model, prompt: request.prompt, size: SIZES[request.format], quality: request.quality, n: "1" };
    let body: FormData | string;
    let headers: Record<string, string> = { authorization: `Bearer ${apiKey}` };
    let url = `${API}/generations`;
    if (request.references.length > 0) {
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) form.append(key, value);
      for (const file of request.references) form.append("image[]", new Blob([new Uint8Array(file.data)], { type: file.mediaType }), file.name);
      body = form;
      url = `${API}/edits`;
    } else {
      body = JSON.stringify({ ...fields, n: 1 });
      headers = { ...headers, "content-type": "application/json" };
    }
    let response: Response;
    try {
      response = await (this.deps.fetchFn ?? fetch)(url, { method: "POST", headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new ImageError("OpenAI no respondió a tiempo.");
    }
    const json = (await response.json().catch(() => undefined)) as { data?: { b64_json?: string }[]; error?: { code?: string } } | undefined;
    if (!response.ok) throw new ImageError(failure(response.status, json?.error?.code));
    const encoded = json?.data?.[0]?.b64_json;
    if (!encoded) throw new ImageError("OpenAI no devolvió ninguna imagen.");
    return Buffer.from(encoded, "base64");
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
