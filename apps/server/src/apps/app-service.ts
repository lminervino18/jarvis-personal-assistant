import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import type { Card } from "@jarvis/contracts";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import { NOTIFICATION_TITLE, type PushNotification } from "../push/notification.js";
import { publicationExpiry } from "../publications/expiry.js";
import type { TransferStore } from "../transfers/transfer-store.js";
import type { ChatPayload } from "../worker/chat-messages.js";
import type { Outbox } from "../worker/outbox.js";
import type { AppSpool } from "./app-spool.js";
import type { App, AppStore } from "./app-store.js";

const exec = promisify(execFile);
const MAX_TARBALL_BYTES = 600 * 1024 * 1024;
const MAX_INPUT_BYTES = 4 * 1024 * 1024 * 1024;
const PACK_TIMEOUT_MS = 10 * 60_000;

export type AppCardData = Extract<Card, { kind: "app" }>;

export interface AppFiles {
  attachmentIds?: string[];
  transferIds?: string[];
}

export interface AppServiceDeps {
  store: AppStore;
  spool: AppSpool;
  /** The work volume shared with the agent runner: apps live in `<workDir>/apps/<id>`. */
  workDir: string;
  /** Origin of the pages host, where apps are served under `/a/<secret>/`. */
  baseUrl: string;
  outbox: Outbox;
  attachments?: AttachmentStore;
  transfers?: { store: TransferStore; dir?: string };
  maxActive: number;
  log: { info(data: object, message?: string): void; warn(data: object, message?: string): void };
}

export class AppError extends Error {
  constructor(
    readonly code: "limit" | "not_found" | "invalid_input" | "conflict",
    message: string,
  ) {
    super(message);
  }
}

export function slugify(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "app";
}

const SECRET_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function newSecret(): string {
  return Array.from(randomBytes(24), (byte) => SECRET_ALPHABET[byte % SECRET_ALPHABET.length]).join("");
}

function safeName(name: string): string {
  const clean = basename(name).replace(/[^\w.\- ()áéíóúñÁÉÍÓÚÑ]+/g, "_").replace(/^\.+/, "").slice(0, 120);
  return clean || "archivo";
}

/**
 * Apps on the server's side: creates them with the files the owner attached, sends what the
 * builder finished to the host as signed requests, follows the results and tells the owner.
 * It never builds anything itself; the agent runner does.
 */
export class AppService {
  private syncing = false;

  constructor(private readonly deps: AppServiceDeps) {}

  available(): boolean {
    return this.deps.spool.available();
  }

  url(app: App, path = ""): string {
    const clean = path.replace(/^\/+/, "");
    return `${this.deps.baseUrl.replace(/\/$/, "")}/a/${app.secret}/${clean}`;
  }

  folder(app: App): string {
    return join(this.deps.workDir, "apps", String(app.id));
  }

  /** The app as the owner sees it in the chat; the links only while it is live. */
  card(app: App): AppCardData {
    const live = app.status === "live";
    return {
      kind: "app",
      appId: app.id,
      title: app.title,
      status: app.status,
      ...(app.activity && !live && app.status !== "stopped" ? { activity: app.activity } : {}),
      steps: app.steps.map((step) => ({ text: step.content, status: step.status })),
      ...(live ? { url: this.url(app) } : {}),
      links: live ? app.links.map((link) => ({ label: link.label, url: this.url(app, link.path) })) : [],
      ...(app.summary ? { summary: app.summary } : {}),
      ...(app.error && app.status === "failed" ? { error: app.error } : {}),
      ...(app.pending ? { pendingChanges: true } : {}),
      updatedAt: app.updatedAt,
    };
  }

  cardById(id: number): AppCardData | undefined {
    const app = this.deps.store.get(id);
    return app ? this.card(app) : undefined;
  }

  find(ref: string): App | undefined {
    const id = /^\d+$/.test(ref) ? Number(ref) : undefined;
    return (id ? this.deps.store.get(id) : undefined) ?? this.deps.store.bySlug(ref.trim().toLowerCase());
  }

  list(limit: number): App[] {
    return this.deps.store.list(limit);
  }

  create(input: { title: string; brief: string } & AppFiles, now: Date): App {
    const { store, maxActive } = this.deps;
    if (store.activeCount() >= maxActive) throw new AppError("limit", `Ya hay ${maxActive} apps andando. Dale de baja alguna con app_stop antes de crear otra.`);
    const sources = this.resolveFiles(input, now);
    const base = slugify(input.title);
    let slug = base;
    for (let n = 2; store.slugTaken(slug); n++) slug = `${base}-${n}`;
    const app = store.create({ slug, title: input.title.trim(), secret: newSecret(), request: input.brief.trim() }, now);
    mkdirSync(join(this.folder(app), "app"), { recursive: true });
    this.copyFiles(app, sources);
    this.deps.log.info({ app: app.id, files: sources.length }, "app created");
    return app;
  }

  update(app: App, change: string, files: AppFiles, now: Date): App {
    if (app.status === "stopping" || app.status === "stopped") throw new AppError("conflict", "Esa app ya está dada de baja; para algo nuevo creá otra.");
    const sources = this.resolveFiles(files, now);
    this.copyFiles(app, sources);
    const names = sources.map((source) => source.name);
    const note = names.length > 0 ? `\n\n(Archivos nuevos en input/: ${names.join(", ")})` : "";
    return this.deps.store.enqueue(app.id, `${change.trim()}${note}`, now);
  }

  /** Takes an app down: a never-deployed one stops at once, a deployed one is archived by the host. */
  stop(app: App, now: Date): App {
    if (app.status === "stopping" || app.status === "stopped") return app;
    if (app.version === 0 && app.status !== "deploying" && app.status !== "built") {
      return this.deps.store.update(app.id, { status: "stopped", stoppedAt: now.toISOString(), pending: undefined, activity: undefined }, now);
    }
    return this.deps.store.update(app.id, { status: "stopping", pending: undefined, stopRequestId: undefined }, now);
  }

  /**
   * Deletes an app for good, from Creaciones or when its week is over: the host removes its
   * container, code, data and archives, and its folder here goes too. Nothing is kept.
   */
  remove(app: App, now: Date): App {
    if (app.status === "stopped" || (app.status === "stopping" && app.purge)) return app;
    if (app.version === 0 && app.status !== "deploying" && app.status !== "built") {
      rmSync(this.folder(app), { recursive: true, force: true });
      return this.deps.store.update(app.id, { status: "stopped", purge: true, stoppedAt: now.toISOString(), pending: undefined, activity: undefined, expiresAt: undefined }, now);
    }
    return this.deps.store.update(app.id, { status: "stopping", purge: true, pending: undefined, stopRequestId: undefined, activity: "Borrándola…", expiresAt: undefined }, now);
  }

  /** Keeps a live app until the owner deletes it, or gives it a week again. */
  keep(app: App, keep: boolean, now: Date): App {
    return this.deps.store.update(app.id, { expiresAt: keep ? undefined : publicationExpiry(now) }, now);
  }

  expired(now: Date): App[] {
    return this.deps.store.expired(now);
  }

  /** One pass over the apps in flight: ships what is built, follows results and asks for take-downs. */
  async sync(now: Date): Promise<void> {
    if (this.syncing || !this.available()) return;
    this.syncing = true;
    try {
      for (const app of this.deps.store.withStatus("built")) await this.ship(app, now);
      for (const app of this.deps.store.withStatus("deploying")) this.followDeploy(app, now);
      for (const app of this.deps.store.withStatus("stopping")) this.followStop(app, now);
      for (const status of ["live", "failed"] as const) {
        for (const app of this.deps.store.withStatus(status)) if (app.pending) this.deps.store.update(app.id, { status: "queued" }, now);
      }
    } finally {
      this.syncing = false;
    }
  }

  private async ship(app: App, now: Date): Promise<void> {
    const { spool, store, log } = this.deps;
    const id = randomUUID();
    const target = spool.tarPath(id);
    const partial = `${target}.part`;
    try {
      mkdirSync(spool.requestsDir, { recursive: true });
      await exec("tar", ["-czf", partial, "--exclude=./.claude", "-C", join(this.folder(app), "app"), "."], { timeout: PACK_TIMEOUT_MS });
      if (statSync(partial).size > MAX_TARBALL_BYTES) throw new Error("la app pesa más de 600 MB comprimida");
      const tarSha256 = await sha256File(partial);
      renameSync(partial, target);
      spool.submit({ id, kind: "deploy", appId: app.id, secret: app.secret, version: app.version + 1, tarSha256, requestedAt: now.toISOString() });
      store.update(app.id, { status: "deploying", deployRequestId: id, activity: "Publicando…" }, now);
    } catch (error) {
      rmSync(partial, { force: true });
      const message = error instanceof Error ? error.message : String(error);
      log.warn({ app: app.id, err: message.slice(0, 200) }, "app packing failed");
      store.update(app.id, { status: "failed", error: `No pude empaquetarla: ${message.slice(0, 300)}`, activity: undefined }, now);
      this.notify(app, `failed:pack:${now.getTime()}`, `No pude publicar «${app.title}»: ${message.slice(0, 200)}.`, [this.card(store.require(app.id))]);
    }
  }

  private followDeploy(app: App, now: Date): void {
    const { spool, store } = this.deps;
    if (!app.deployRequestId) return;
    const result = spool.result(app.deployRequestId);
    if (!result || result.status === "stopped") return;
    if (result.status === "failed") {
      const failed = store.update(app.id, { status: "failed", error: result.message ?? "el servidor no pudo arrancarla", activity: undefined }, now);
      this.notify(app, `failed:${app.deployRequestId}`, `«${app.title}» no arrancó en el servidor: ${result.message ?? "sin detalle"}. Si querés que la arregle, pedímelo con app_update en la próxima hora; después se limpia sola.`, [this.card(failed)]);
      return;
    }
    const version = app.version + 1;
    const live = store.update(
      app.id,
      { status: app.pending ? "queued" : "live", version, liveAt: now.toISOString(), error: undefined, activity: undefined, ...(app.expiresAt ? { expiresAt: publicationExpiry(now) } : {}) },
      now,
    );
    const verb = version > 1 ? "Actualicé" : "Ya está andando";
    this.notify(live, `live:${version}`, `${verb} «${live.title}»: ${this.url(live)}`, [this.card(live)]);
  }

  private followStop(app: App, now: Date): void {
    const { spool, store } = this.deps;
    if (!app.stopRequestId) {
      const kind = app.purge ? "delete" : "stop";
      const request = spool.submit({ id: randomUUID(), kind, appId: app.id, secret: app.secret, version: app.version, requestedAt: now.toISOString() });
      store.update(app.id, { stopRequestId: request.id, activity: app.purge ? "Borrándola…" : "Dándola de baja…" }, now);
      return;
    }
    const result = spool.result(app.stopRequestId);
    if (!result) return;
    if (result.status !== "stopped") {
      store.update(app.id, { stopRequestId: undefined, error: result.message ?? "no se pudo bajar" }, now);
      return;
    }
    if (app.purge) {
      rmSync(this.folder(app), { recursive: true, force: true });
      store.update(app.id, { status: "stopped", archive: undefined, stoppedAt: now.toISOString(), activity: undefined }, now);
      return;
    }
    const stopped = store.update(app.id, { status: "stopped", archive: result.archive, stoppedAt: now.toISOString(), activity: undefined }, now);
    this.notify(app, "stopped", `Di de baja «${app.title}». El link ya no anda y quedó archivada como recuerdo.`, [this.card(stopped)]);
  }

  private resolveFiles(files: AppFiles, now: Date): { name: string; path?: string; data?: Buffer }[] {
    const { attachments, transfers } = this.deps;
    const sources: { name: string; path?: string; data?: Buffer }[] = [];
    let total = 0;
    for (const id of files.attachmentIds ?? []) {
      const stored = attachments?.read(id);
      if (!stored) throw new AppError("not_found", `No encuentro el adjunto ${id}.`);
      total += stored.data.length;
      sources.push({ name: stored.attachment.name, data: stored.data });
    }
    for (const id of files.transferIds ?? []) {
      const transfer = transfers?.store.get(id, now);
      const path = transfer && transfers?.dir ? join(transfers.dir, transfer.uploadId) : undefined;
      if (!transfer || !path || !existsSync(path)) throw new AppError("not_found", `Ese archivo ya no está en Archivos (${id}).`);
      total += transfer.size;
      sources.push({ name: transfer.name, path });
    }
    if (total > MAX_INPUT_BYTES) throw new AppError("invalid_input", "Los archivos suman más de 4 GB: elegí menos.");
    return sources;
  }

  private copyFiles(app: App, sources: { name: string; path?: string; data?: Buffer }[]): void {
    const input = join(this.folder(app), "input");
    mkdirSync(input, { recursive: true });
    for (const source of sources) {
      const name = safeName(source.name);
      let target = join(input, name);
      for (let n = 2; existsSync(target); n++) target = join(input, name.replace(/(\.[^.]*)?$/, ` (${n})$1`));
      if (source.data) writeFileSync(target, source.data);
      else if (source.path) copyFileSync(source.path, target);
    }
  }

  private notify(app: App, key: string, text: string, cards: Card[]): void {
    const now = new Date();
    const dedupe = `app:${app.id}:${key}`;
    const chat: ChatPayload = { text, cards };
    const push: PushNotification = { title: NOTIFICATION_TITLE, body: text.split("\n")[0]!.slice(0, 140), tag: `app:${app.id}`, url: "/", category: "creations" };
    this.deps.outbox.enqueue({ kind: "chat_message", dedupeKey: `${dedupe}:chat`, payload: chat }, now);
    this.deps.outbox.enqueue({ kind: "push", dedupeKey: `${dedupe}:push`, payload: push }, now);
  }
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });
}
