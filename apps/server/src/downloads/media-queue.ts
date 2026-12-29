import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { MediaFormat } from "@jarvis/contracts";
import type { Db } from "../db/database.js";
import { JARVIS_MARK } from "../integrations/whatsapp/watcher.js";
import { WhatsAppOutbox } from "../integrations/whatsapp/outbox.js";
import { NOTIFICATION_TITLE } from "../push/notification.js";
import { safeFileName } from "../tasks/workspace.js";
import type { SendOutcome, SendRequest } from "../transfers/transfer-delivery.js";
import type { Transfer, TransferOrigin, TransferStore } from "../transfers/transfer-store.js";
import { Outbox } from "../worker/outbox.js";
import { beelupCamera, beelupCameraUrl, beelupId, type BeelupCameraId, type BeelupSource } from "./beelup.js";
import type { ConvertFormat, MediaConverter } from "./media-converter.js";
import { DownloadError, siteOf, type DownloadFailure, type MediaDownloader, type VideoSite } from "./media-downloader.js";
import { clock, padded, type Moment, type MomentFinder } from "./moment-finder.js";

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

/** What to keep of a video: the parts the owner described, or the exact times they gave. */
export interface EditSpec {
  find?: string;
  segments?: Moment[];
  /** Seconds kept before and after each moment found. */
  padding: number;
  vertical: boolean;
  /** Whether the whole video also stays in Archivos. */
  keepSource: boolean;
}
export type JobSource = "link" | "search" | "transfer";

/** Where a finished download goes in Drive: subfolders inside the Jarvis folder and the file's name. */
export interface DriveSpec {
  folderPath?: string;
  name?: string;
}

export interface MediaJob {
  id: string;
  source: JobSource;
  /** The link, the words searched on YouTube, or the id of the Archivos file to convert. */
  target: string;
  /** YouTube, X, Instagram, or Archivos for a conversion. */
  site: string;
  format: MediaFormat;
  send?: SendRequest;
  /** Present when the job cuts a video instead of keeping it whole. */
  edit?: EditSpec;
  /** Present when the result also goes to Google Drive once it is in Archivos. */
  drive?: DriveSpec;
  /** What a long job is doing now («Buscando el momento»). */
  stage?: string;
  status: JobStatus;
  progress: number;
  attempts: number;
  /** When a download YouTube blocked is tried again. */
  retryAt?: string;
  error?: string;
  transferId?: string;
  /** The owner's conversation the request came from, where its notice goes while it stays open. */
  conversationId?: string;
  /** The WhatsApp chat the owner asked from: it gets the result or the reason it failed. */
  replyChat?: string;
  createdAt: string;
}

interface Row {
  id: string;
  source: JobSource;
  target: string;
  site: string;
  format: MediaFormat;
  send_json: string | null;
  edit_json: string | null;
  drive_json: string | null;
  stage: string | null;
  status: JobStatus;
  progress: number;
  attempts: number;
  not_before: string | null;
  error: string | null;
  transfer_id: string | null;
  conversation_id: string | null;
  reply_chat: string | null;
  created_at: string;
}

/** What the owner reads when a job fails; the raw tool output never reaches them or the model. */
export const FAILURES: Record<DownloadFailure, string> = {
  blocked: "El sitio bloqueó la salida del servidor y no se destrabó después de varios intentos. Probá de nuevo más tarde.",
  offline: "No pude conectarme al sitio desde el servidor después de varios intentos. Probá de nuevo más tarde.",
  outdated: "El sitio cambió y ni la versión nueva del descargador lo entiende todavía. Probá de nuevo mañana.",
  login: "El video es privado o pide iniciar sesión.",
  unavailable: "El video no existe, lo borraron o no está disponible.",
  too_big: "El video es más grande que el máximo que bajo (8 GB).",
  unsupported: "No encontré un video en ese link.",
  unconvertible: "No pude convertir ese archivo a ese formato.",
  no_moment: "No encontré en el video lo que pediste. Si me decís el minuto, lo recorto igual.",
  timeout: "Tardó demasiado y lo corté.",
  cancelled: "Cancelada.",
  failed: "No pude bajarlo. Probá de nuevo en un rato.",
};

export const CONVERSION_SITE = "Archivos";
const RETRYING_TUNNEL = "El sitio bloqueó la salida o el túnel se cayó; ya lo estoy arreglando y lo reintento solo en unos minutos.";
const RETRYING_FAILED = "Falló y lo reintento solo en un momento.";
/** A blocked or unreachable download waits while the tunnel heals and tries again: after 3, 10 and 30 minutes. */
const TUNNEL_DELAYS_MS = [3, 10, 30].map((minutes) => minutes * 60_000);
/** Any other hiccup (a failure nobody could name, a timeout) usually passes: tried again after 30 seconds, 2 and 5 minutes. */
const HICCUP_DELAYS_MS = [30_000, 120_000, 300_000];
const RETRY_DELAYS_MS: Partial<Record<DownloadFailure, number[]>> = { blocked: TUNNEL_DELAYS_MS, offline: TUNNEL_DELAYS_MS, failed: HICCUP_DELAYS_MS, timeout: HICCUP_DELAYS_MS.slice(0, 1) };
const MEDIA_TYPES: Record<string, string> = { mp4: "video/mp4", mkv: "video/x-matroska", webm: "video/webm", mov: "video/quicktime", m4a: "audio/mp4", mp3: "audio/mpeg" };
const FORMAT_NAMES: Record<MediaFormat, string> = { iphone: "para el iPhone", max: "en máxima calidad", mp3: "en MP3", m4a: "en M4A" };
const AUDIO_FORMATS: ReadonlySet<MediaFormat> = new Set(["mp3", "m4a"]);
const RECENT_MS = 3_600_000;
const PROGRESS_STEP = 0.01;

function toJob(row: Row): MediaJob {
  return {
    id: row.id,
    source: row.source,
    target: row.target,
    site: row.site,
    format: row.format,
    ...(row.send_json ? { send: JSON.parse(row.send_json) as SendRequest } : {}),
    ...(row.edit_json ? { edit: JSON.parse(row.edit_json) as EditSpec } : {}),
    ...(row.drive_json ? { drive: JSON.parse(row.drive_json) as DriveSpec } : {}),
    ...(row.stage && row.status === "running" ? { stage: row.stage } : {}),
    status: row.status,
    progress: row.progress,
    attempts: row.attempts,
    ...(row.status === "queued" && row.not_before ? { retryAt: row.not_before } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.transfer_id ? { transferId: row.transfer_id } : {}),
    ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
    ...(row.reply_chat ? { replyChat: row.reply_chat } : {}),
    createdAt: row.created_at,
  };
}

/** A video title as a file name: symbols and emoji dropped, no trailing dots before the extension. */
export function titleForFile(title: string): string {
  const cleaned = title
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
    .replace(/[^\p{L}\p{N}._ -]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "");
  return cleaned || "video";
}

function megabytes(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toLocaleString("es-AR", { maximumFractionDigits: 1 })} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** How the sending went, for the owner's chat notice. */
function deliveryNote(send: SendRequest | undefined, sent: SendOutcome | undefined): string {
  if (!send || !sent) return "";
  const to = send.channel === "email" ? `por mail a ${send.name}` : `a ${send.name} por WhatsApp`;
  if (!sent.ok) return ` No pude mandárselo ${to}: ${sent.message}`;
  if (sent.via === "file") return ` Se lo mandé ${to}.`;
  return sent.via === "compressed" ? ` Se lo mandé comprimido ${to}, para que entre.` : ` Le mandé ${to} un link para bajarlo en calidad original.`;
}

/** The owner's notice for a cut: which parts, how long, and what happened to the whole video. Only numbers, never what the video says. */
function cutNote(job: MediaJob, moments: Moment[], transfer: Transfer, keptFull: boolean): string {
  const seconds = moments.reduce((total, moment) => total + moment.end - moment.start, 0);
  const [only] = moments;
  const parts = moments.length === 1 && only ? `del ${clock(only.start)} al ${clock(only.end)}` : `${moments.length} partes: ${moments.map((moment) => `${clock(moment.start)}–${clock(moment.end)}`).join(", ")}`;
  const whole =
    job.source === "transfer"
      ? job.edit?.keepSource
        ? ""
        : " Borré el original de Archivos."
      : keptFull
        ? " También dejé el video entero."
        : " El video entero no lo guardé.";
  return `Terminé el recorte que pediste (${parts}; ${clock(seconds)} en total, ${megabytes(transfer.size)}): está en Archivos.${whole}`;
}

/** The owner's notice for a whole Beelup match: which camera (when there are several), how long and how heavy. */
function matchNote(seconds: number | undefined, cameraLabel: string | undefined, transfer: Transfer): string {
  const details = [cameraLabel, seconds ? clock(seconds) : undefined].filter(Boolean).join(", ");
  return `Bajé el partido de Beelup entero, crudo${details ? ` (${details})` : ""}, ${megabytes(transfer.size)}: está en Archivos, en su calidad original.`;
}

/** What one job made, before it lands in Archivos. */
interface Made {
  path: string;
  name: string;
  ext: string;
  /** The video's title, for the push notification only. */
  title: string;
  height?: number;
  origin: TransferOrigin;
  sender?: string;
  /** The parts a cut kept. */
  moments?: Moment[];
  /** The whole downloaded video, when the owner wanted to keep it too. */
  full?: { path: string; name: string; ext: string };
  /** The Archivos file a cut came from, to drop when the owner did not want to keep it. */
  source?: Transfer;
  /** How long a whole Beelup match runs. */
  seconds?: number;
  /** Which court camera was downloaded, when the match has more than one. */
  cameraLabel?: string;
}

interface NewJob {
  source: JobSource;
  target: string;
  site: string;
  format: MediaFormat;
  send: SendRequest | undefined;
  edit?: EditSpec;
  drive?: DriveSpec;
  conversationId?: string;
  replyChat?: string;
}

/** A video fetched from a link, before it becomes a Archivos file. */
interface Fetched {
  path: string;
  title: string;
  ext: string;
  height?: number;
  /** Its length, when the source says it. */
  seconds?: number;
  /** Which court camera was fetched, when a Beelup match has more than one. */
  cameraLabel?: string;
}

export interface MediaQueueDeps {
  db: Db;
  store: TransferStore;
  downloader: MediaDownloader;
  converter?: MediaConverter;
  /** Matches recorded by Beelup's court cameras. */
  beelup?: Pick<BeelupSource, "match">;
  /** Sends a finished file to whoever the owner named with the request. */
  send?(transfer: Transfer, request: SendRequest): Promise<SendOutcome>;
  /** Uploads a finished download to Google Drive, in the background. */
  toDrive?(transfer: Transfer, spec: DriveSpec): void;
  /** Removes a Archivos file and its previews. */
  discard?(transfer: Transfer): void;
  /** Archivos' folder: finished files land here; work in progress goes under `downloads/`. */
  dir: string;
  /** Free bytes on the disk; a job only starts with room to spare. */
  freeBytes(): number;
  now?(): Date;
}

/**
 * The owner's media jobs, one at a time: videos or songs downloaded from YouTube, X or Instagram,
 * and conversions of Archivos files. Each result lands in Archivos and can go straight to someone.
 */
export class MediaQueue {
  private readonly outbox: Outbox;
  private running: { id: string; controller: AbortController } | undefined;
  private stopping = false;
  private wake: NodeJS.Timeout | undefined;
  private finder: MomentFinder | undefined;

  constructor(private readonly deps: MediaQueueDeps) {
    this.outbox = new Outbox(deps.db);
  }

  /** Lets cuts find moments by what is said and seen; it needs the model, which starts after the queue. */
  useFinder(finder: MomentFinder): void {
    this.finder = finder;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** Puts back in line what a restart interrupted and starts the queue. */
  resume(): void {
    this.deps.db.prepare("UPDATE media_jobs SET status = 'queued', progress = 0, updated_at = ? WHERE status = 'running'").run(this.now().toISOString());
    void this.pump();
  }

  /** Queues a download by link or by YouTube search; undefined when the link is not a YouTube, X, Instagram or Beelup page. */
  download(input: { url?: string; search?: string; format: MediaFormat; camera?: BeelupCameraId; send?: SendRequest; drive?: DriveSpec; conversationId?: string; replyChat?: string }): MediaJob | undefined {
    const extra = { format: input.format, send: input.send, ...(input.drive ? { drive: input.drive } : {}), ...(input.conversationId ? { conversationId: input.conversationId } : {}), ...(input.replyChat ? { replyChat: input.replyChat } : {}) };
    if (input.search) return this.insert({ source: "search", target: input.search, site: "YouTube", ...extra });
    const link = input.url ? siteOf(input.url) : undefined;
    if (!link) return undefined;
    const target = link.site === "Beelup" && input.camera ? beelupCameraUrl(link.url, input.camera) : link.url;
    return this.insert({ source: "link", target, site: link.site, ...extra });
  }

  downloadBeelupCameras(url: string, format: MediaFormat, cameras: readonly { id: BeelupCameraId; drive?: DriveSpec }[], send?: SendRequest, conversationId?: string, replyChat?: string): MediaJob[] {
    const ids = this.deps.db.transaction(() => cameras.map(({ id, drive }) => this.insertRow({
      source: "link",
      target: beelupCameraUrl(url, id),
      site: "Beelup",
      format,
      send,
      ...(drive ? { drive } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(replyChat ? { replyChat } : {}),
    })))();
    const jobs = ids.map((id) => this.get(id)!);
    void this.pump();
    return jobs;
  }

  /** Queues the conversion of a Archivos file; undefined when the file is gone. */
  convert(transferId: string, format: ConvertFormat, send?: SendRequest, conversationId?: string, replyChat?: string): MediaJob | undefined {
    if (!this.deps.store.get(transferId, this.now())) return undefined;
    return this.insert({ source: "transfer", target: transferId, site: CONVERSION_SITE, format, send, ...(conversationId ? { conversationId } : {}), ...(replyChat ? { replyChat } : {}) });
  }

  /** Queues a cut of a video from a link, a YouTube search or Archivos; undefined when the source is not valid. */
  edit(input: { url?: string; search?: string; transferId?: string; format: "iphone" | "mp3"; edit: EditSpec; send?: SendRequest; conversationId?: string; replyChat?: string }): MediaJob | undefined {
    const common = { format: input.format, send: input.send, edit: input.edit, ...(input.conversationId ? { conversationId: input.conversationId } : {}), ...(input.replyChat ? { replyChat: input.replyChat } : {}) };
    if (input.transferId) return this.deps.store.get(input.transferId, this.now()) ? this.insert({ source: "transfer", target: input.transferId, site: CONVERSION_SITE, ...common }) : undefined;
    if (input.search) return this.insert({ source: "search", target: input.search, site: "YouTube", ...common });
    const link = input.url ? siteOf(input.url) : undefined;
    return link ? this.insert({ source: "link", target: link.url, site: link.site, ...common }) : undefined;
  }

  /** The plain download of this same link and format asked for since `since`, unless it failed or was cancelled. */
  recentDownload(url: string, format: MediaFormat, since: Date): MediaJob | undefined {
    const link = siteOf(url);
    if (!link) return undefined;
    const row = this.deps.db
      .prepare(
        `SELECT * FROM media_jobs WHERE source = 'link' AND target = ? AND format = ? AND edit_json IS NULL AND send_json IS NULL AND drive_json IS NULL
           AND status IN ('queued', 'running', 'done') AND created_at > ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(link.url, format, since.toISOString()) as Row | undefined;
    return row ? toJob(row) : undefined;
  }

  get(id: string): MediaJob | undefined {
    const row = this.deps.db.prepare("SELECT * FROM media_jobs WHERE id = ?").get(id) as Row | undefined;
    return row ? toJob(row) : undefined;
  }

  /** What is waiting or running, and what ended in the last hour. */
  recent(): MediaJob[] {
    const since = new Date(this.now().getTime() - RECENT_MS).toISOString();
    const rows = this.deps.db
      .prepare("SELECT * FROM media_jobs WHERE status IN ('queued', 'running') OR updated_at > ? ORDER BY created_at DESC LIMIT 20")
      .all(since) as Row[];
    return rows.map(toJob);
  }

  /** Stops for a shutdown: what was running goes back in line, to start over after the restart. */
  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.wake);
    this.running?.controller.abort();
    await this.idle();
  }

  cancel(id: string): boolean {
    if (this.running?.id === id) {
      this.running.controller.abort();
      return true;
    }
    return this.deps.db.prepare("UPDATE media_jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'queued'").run(this.now().toISOString(), id).changes > 0;
  }

  /** Resolves once nothing is running; for tests. */
  async idle(): Promise<void> {
    while (this.running) await new Promise((resolve) => setTimeout(resolve, 10));
  }

  private insert(job: NewJob): MediaJob | undefined {
    const id = this.insertRow(job);
    void this.pump();
    return this.get(id);
  }

  private insertRow(job: NewJob): string {
    const id = randomUUID();
    const at = this.now().toISOString();
    this.deps.db
      .prepare(
        "INSERT INTO media_jobs (id, source, target, site, format, send_json, edit_json, drive_json, conversation_id, reply_chat, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)",
      )
      .run(
        id,
        job.source,
        job.target,
        job.site,
        job.format,
        job.send ? JSON.stringify(job.send) : null,
        job.edit ? JSON.stringify(job.edit) : null,
        job.drive ? JSON.stringify(job.drive) : null,
        job.conversationId ?? null,
        job.replyChat ?? null,
        at,
        at,
      );
    return id;
  }

  private update(id: string, patch: { status?: JobStatus; progress?: number; error?: string; transferId?: string; stage?: string }): void {
    this.deps.db
      .prepare(
        "UPDATE media_jobs SET status = COALESCE(?, status), progress = COALESCE(?, progress), error = COALESCE(?, error), transfer_id = COALESCE(?, transfer_id), stage = COALESCE(?, stage), updated_at = ? WHERE id = ?",
      )
      .run(patch.status ?? null, patch.progress ?? null, patch.error ?? null, patch.transferId ?? null, patch.stage ?? null, this.now().toISOString(), id);
  }

  private retryLater(job: MediaJob, reason: DownloadFailure, delayMs: number): void {
    const at = this.now();
    const tunnel = reason === "blocked" || reason === "offline";
    this.deps.db
      .prepare("UPDATE media_jobs SET status = 'queued', progress = 0, attempts = attempts + 1, not_before = ?, error = ?, updated_at = ? WHERE id = ?")
      .run(new Date(at.getTime() + delayMs).toISOString(), tunnel ? RETRYING_TUNNEL : RETRYING_FAILED, at.toISOString(), job.id);
    if (job.attempts === 0) this.tell(job, `${this.what(job)}: ${FAILURES[reason]} Lo reintento solo en ${delayMs >= 60_000 ? `${Math.round(delayMs / 60_000)} min` : `${Math.round(delayMs / 1000)} s`}.`, "retry");
  }

  /** Wakes the queue when the next postponed job is due. */
  private wakeForRetry(): void {
    const next = this.deps.db.prepare("SELECT MIN(not_before) AS at FROM media_jobs WHERE status = 'queued' AND not_before IS NOT NULL").get() as { at: string | null };
    if (!next.at || this.stopping) return;
    clearTimeout(this.wake);
    this.wake = setTimeout(() => void this.pump(), Math.max(1000, Date.parse(next.at) - this.now().getTime()));
    this.wake.unref();
  }

  private async pump(): Promise<void> {
    if (this.running || this.stopping) return;
    const row = this.deps.db
      .prepare("SELECT * FROM media_jobs WHERE status = 'queued' AND (not_before IS NULL OR not_before <= ?) ORDER BY created_at LIMIT 1")
      .get(this.now().toISOString()) as Row | undefined;
    if (!row) return this.wakeForRetry();
    const job = toJob(row);
    const controller = new AbortController();
    this.running = { id: job.id, controller };
    this.update(job.id, { status: "running", progress: 0 });
    const work = join(this.deps.dir, "downloads", job.id);
    let finished = false;
    try {
      if (this.deps.freeBytes() < 10 * 1024 ** 3) throw new DownloadError("too_big");
      mkdirSync(work, { recursive: true });
      let reported = 0;
      const onProgress = (fraction: number) => {
        if (fraction - reported < PROGRESS_STEP && fraction < 1) return;
        reported = fraction;
        this.update(job.id, { progress: fraction });
      };
      const made = job.edit
        ? await this.cutFile(job, job.edit, work, onProgress, controller.signal)
        : job.source === "transfer"
          ? await this.convertFile(job, work, onProgress, controller.signal)
          : await this.downloadFile(job, work, onProgress, controller.signal);
      const transfer = this.keep(job, made);
      if (made.full) this.keep({ ...job, id: `${job.id}-full` }, { ...made, ...made.full });
      if (made.source && !job.edit?.keepSource) this.deps.discard?.(made.source);
      this.update(job.id, { status: "done", progress: 1, transferId: transfer.id });
      finished = true;
      if (job.drive) this.deps.toDrive?.(transfer, job.drive);
      const sent = job.send && this.deps.send ? await this.deps.send(transfer, job.send) : undefined;
      this.notifyDone(job, made, transfer, sent);
    } catch (error) {
      if (this.stopping) {
        this.update(job.id, { status: "queued", progress: 0 });
        return;
      }
      if (finished) return;
      const reason = error instanceof DownloadError ? error.reason : "failed";
      const delayMs = RETRY_DELAYS_MS[reason]?.[job.attempts];
      if (delayMs !== undefined) {
        this.retryLater(job, reason, delayMs);
        return;
      }
      const tries = job.attempts > 0 ? ` Lo intenté ${job.attempts + 1} veces.` : "";
      this.update(job.id, { status: reason === "cancelled" ? "cancelled" : "failed", error: `${FAILURES[reason]}${tries}` });
      if (reason !== "cancelled") this.notifyFailed(job, reason, tries);
    } finally {
      rmSync(work, { recursive: true, force: true });
      this.running = undefined;
      if (!this.stopping) void this.pump();
    }
  }

  /** The video behind a link: a Beelup match read from its playlist, anything else through yt-dlp. */
  private async fetchSource(job: MediaJob, format: MediaFormat, work: string, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Fetched> {
    if (job.source === "transfer") throw new DownloadError("failed");
    if (job.site !== "Beelup") return this.deps.downloader.run({ source: job.source, target: job.target, site: job.site as VideoSite, format }, work, onProgress, signal);
    const id = beelupId(job.target);
    if (!id || !this.deps.beelup || !this.deps.converter) throw new DownloadError("unsupported");
    const camera = beelupCamera(job.target);
    const match = await this.deps.beelup.match(id, camera).catch(() => Promise.reject(new DownloadError("unavailable")));
    const playlist = join(work, "partido.m3u8");
    const path = join(work, "partido.mp4");
    writeFileSync(playlist, match.playlist);
    await this.deps.converter.remuxHls(playlist, path, match.seconds, onProgress, signal);
    const cameraLabel = camera || (match.cameraCount ?? 0) > 1 ? match.camera?.label : undefined;
    return { path, title: match.title, ext: "mp4", seconds: match.seconds, ...(cameraLabel ? { cameraLabel } : {}) };
  }

  private async downloadFile(job: MediaJob, work: string, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Made> {
    if (job.site === "Beelup") return this.matchFile(job, work, onProgress, signal);
    const fetched = await this.fetchSource(job, job.format, work, job.format === "iphone" ? (fraction) => onProgress(fraction * 0.6) : onProgress, signal);
    const fitted = job.format === "iphone" ? await this.deps.converter?.toIphone(fetched.path, fetched.ext, work, (fraction) => onProgress(0.6 + fraction * 0.4), signal).catch((error: unknown) => {
      if (signal.aborted || (error instanceof DownloadError && (error.reason === "timeout" || error.reason === "cancelled"))) throw error;
      return undefined;
    }) : undefined;
    if (job.format === "iphone") onProgress(1);
    const file = fitted ? { ...fetched, path: fitted.path, ext: fitted.ext, ...(fitted.height ? { height: fitted.height } : {}) } : fetched;
    return { path: file.path, name: `${titleForFile(file.title)}.${file.ext}`, ext: file.ext, title: file.title, ...(file.height ? { height: file.height } : {}), origin: "download", sender: job.site };
  }

  /** A whole Beelup match, raw: every minute the court camera recorded, in its original quality. */
  private async matchFile(job: MediaJob, work: string, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Made> {
    const match = await this.fetchSource(job, "max", work, onProgress, signal);
    const stem = match.cameraLabel ? `${titleForFile(match.title)} - ${titleForFile(match.cameraLabel)}` : titleForFile(match.title);
    const title = match.cameraLabel ? `${match.title} (${match.cameraLabel})` : match.title;
    return {
      path: match.path,
      name: `${stem}.mp4`,
      ext: "mp4",
      title,
      origin: "download",
      sender: job.site,
      ...(match.seconds ? { seconds: match.seconds } : {}),
      ...(match.cameraLabel ? { cameraLabel: match.cameraLabel } : {}),
    };
  }

  private async cutFile(job: MediaJob, edit: EditSpec, work: string, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Made> {
    const converter = this.deps.converter;
    if (!converter || (job.format !== "iphone" && job.format !== "mp3")) throw new DownloadError("unconvertible");
    const stage = (name: string, from: number, to: number) => {
      this.update(job.id, { stage: name, progress: from });
      return (fraction: number) => onProgress(from + fraction * (to - from));
    };
    const source = job.source === "transfer" ? this.deps.store.get(job.target, this.now()) : undefined;
    if (job.source === "transfer" && !source) throw new DownloadError("unavailable");
    const downloaded = job.source === "transfer" ? undefined : await this.fetchSource(job, "iphone", work, stage("Bajando", 0, 0.5), signal);
    const input = source ? join(this.deps.dir, source.uploadId) : (downloaded?.path ?? "");
    const title = source ? source.name.slice(0, source.name.length - extname(source.name).length) : (downloaded?.title ?? "video");
    const duration = (await converter.probe(input).catch(() => ({ duration: 0 }))).duration;

    let moments = edit.segments?.map((moment) => ({ start: moment.start, end: Math.min(moment.end, duration || moment.end) })).filter((moment) => moment.end > moment.start) ?? [];
    if (edit.find) {
      if (!this.finder) throw new DownloadError("unconvertible");
      stage("Buscando el momento", 0.5, 0.8);
      moments = padded(await this.finder.find(input, duration, edit.find, work, signal), edit.padding, duration);
    }
    if (moments.length === 0) throw new DownloadError("no_moment");
    const cut = await converter.cut(input, moments, { format: job.format, vertical: edit.vertical }, work, stage("Recortando", 0.8, 1), signal);
    const name = `${titleForFile(title)} - recorte.${cut.ext}`;
    return {
      path: cut.path,
      name,
      ext: cut.ext,
      title: downloaded?.title ?? name,
      moments,
      origin: source?.origin ?? "download",
      ...(source?.sender ? { sender: source.sender } : downloaded ? { sender: job.site } : {}),
      ...(source ? { source } : {}),
      ...(downloaded && edit.keepSource ? { full: { path: downloaded.path, name: `${titleForFile(downloaded.title)}.${downloaded.ext}`, ext: downloaded.ext } } : {}),
    };
  }

  private async convertFile(job: MediaJob, work: string, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Made> {
    const source = this.deps.store.get(job.target, this.now());
    if (!source) throw new DownloadError("unavailable");
    if (!this.deps.converter || job.format === "max") throw new DownloadError("unconvertible");
    const file = await this.deps.converter.run(join(this.deps.dir, source.uploadId), job.format, work, onProgress, signal);
    const stem = titleForFile(source.name.slice(0, source.name.length - extname(source.name).length));
    const name = job.format === "iphone" ? `${stem} - iPhone.${file.ext}` : `${stem}.${file.ext}`;
    return { path: file.path, name, ext: file.ext, title: name, ...(file.height ? { height: file.height } : {}), origin: source.origin, ...(source.sender ? { sender: source.sender } : {}) };
  }

  private keep(job: MediaJob, made: Made): Transfer {
    const uploadId = `dl-${job.id}`;
    const path = join(this.deps.dir, uploadId);
    renameSync(made.path, path);
    return this.deps.store.add(
      { origin: made.origin, ...(made.sender ? { sender: made.sender } : {}), name: safeFileName(made.name), mediaType: MEDIA_TYPES[made.ext] ?? "application/octet-stream", size: statSync(path).size, uploadId },
      this.now(),
    );
  }

  private notifyDone(job: MediaJob, made: Made, transfer: Transfer, sent: SendOutcome | undefined): void {
    const details = [made.height ? `${made.height}p` : undefined, megabytes(transfer.size)].filter(Boolean).join(", ");
    const kind = AUDIO_FORMATS.has(job.format) ? "el audio" : "el video";
    const done = made.moments
      ? cutNote(job, made.moments, transfer, Boolean(made.full))
      : job.site === "Beelup"
        ? matchNote(made.seconds, made.cameraLabel, transfer)
        : job.source === "transfer"
        ? `Terminé de convertir el archivo ${FORMAT_NAMES[job.format]} (${details}): está en Archivos.`
        : `Terminé de bajar ${kind} de ${job.site} que pediste ${FORMAT_NAMES[job.format]} (${details}): está en Archivos.`;
    const push = `Ya está «${made.title}»${job.send && sent?.ok ? ` y se lo mandé a ${job.send.name}` : ""}.`;
    this.notify(job, push, `${done}${deliveryNote(job.send, sent)}`);
    if (job.replyChat && !(job.send?.to === job.replyChat && sent?.ok)) {
      this.tell(job, sent && !sent.ok ? `${done} No pude mandarlo: ${sent.message}` : `${done}${deliveryNote(job.send, sent)}`, "done");
    }
  }

  private what(job: MediaJob): string {
    return job.edit
      ? "recortar el video"
      : job.source === "transfer"
        ? `convertir el archivo ${FORMAT_NAMES[job.format]}`
        : `bajar ${AUDIO_FORMATS.has(job.format) ? "el audio" : "el video"} de ${job.site}`;
  }

  private notifyFailed(job: MediaJob, reason: DownloadFailure, tries: string): void {
    const what = this.what(job);
    this.notify(job, `No pude ${what}.`, `No pude ${what} que pediste. ${FAILURES[reason]}${tries}`);
    this.tell(job, `No pude ${what}. ${FAILURES[reason]}${tries}`, "failed");
  }

  /** A line to the WhatsApp chat the request came from, so nobody has to open the app to learn how it went. */
  private tell(job: MediaJob, text: string, kind: string): void {
    if (!job.replyChat) return;
    new WhatsAppOutbox(this.deps.db).enqueue({ id: `download-${job.id}-${kind}`, chatJid: job.replyChat, text: `${JARVIS_MARK} ${text}` }, this.now());
  }

  private notify(job: MediaJob, push: string, chat: string): void {
    const at = this.now();
    this.outbox.enqueue({ kind: "push", dedupeKey: `download:${job.id}:push`, payload: { title: NOTIFICATION_TITLE, category: "downloads", body: push, tag: `download:${job.id}`, url: "/transferencias" } }, at);
    this.outbox.enqueue({ kind: "chat_message", dedupeKey: `download:${job.id}:chat`, payload: { text: chat, cards: [], ...(job.conversationId ? { conversationId: job.conversationId } : {}) } }, at);
  }
}
