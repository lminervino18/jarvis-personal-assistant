import type { AppService } from "../apps/app-service.js";
import type { App } from "../apps/app-store.js";
import type { FileLinks } from "../files/file-links.js";
import { previewKind, type PreviewKind } from "../transfers/transfer-previews.js";
import type { TransferStore } from "../transfers/transfer-store.js";
import type { PageStore } from "../pages/page-store.js";
import { NOTIFICATION_TITLE } from "../push/notification.js";
import type { TaskStore, Task } from "../tasks/task-store.js";
import type { Outbox } from "../worker/outbox.js";
import { publicationExpiry } from "./expiry.js";

export type PublicationKind = "page" | "app" | "link" | "task" | "file";
export type PublicationState = "working" | "live" | "failed";

export interface PublicationLink {
  label: string;
  url: string;
}

export interface Publication {
  kind: PublicationKind;
  id: string;
  title: string;
  /** The main link; empty while it is still being built. */
  url: string;
  /** Every link the creation has (public, admin, repository...), each with its label. */
  links: PublicationLink[];
  /** `working` while it is being built or published, `live` once it has its links, `failed` until it is cleaned up. */
  state: PublicationState;
  /** Where a creation in progress is, in the owner's words. */
  stage?: string;
  activity?: string;
  progress?: { done: number; total: number };
  error?: string;
  /** What a file creation looks like: a photo, a video or a song; nothing for a document. */
  preview?: PreviewKind;
  mediaType?: string;
  /** Tasks are cancelled from the chat or Construir, not deleted from here. */
  removable: boolean;
  createdAt: string;
  /** When it goes away on its own; null while the owner keeps it. */
  expiresAt: string | null;
  /** Pages and apps can be kept; a download link always lasts its week. */
  keepable: boolean;
  /** The host is still taking it down. */
  removing?: boolean;
  /** Answers a page collected, which go with it. */
  responses?: number;
  /** An owner-only picture of what a download link gives, when it is a photo. */
  thumbnail?: string;
}

export interface PublicationsDeps {
  /** Origin of the public domain: pages at `/<slug>`, download links at `/d/<token>`. */
  baseUrl: string;
  pages?: PageStore;
  apps?: AppService;
  tasks?: TaskStore;
  /** Where the videos, images and PDFs JARVIS made are kept. */
  files?: TransferStore;
  fileLinks: FileLinks;
  outbox: Outbox;
}

/** The owner hears about a page or app this long before it goes away on its own. */
const WARN_BEFORE_MS = 24 * 3_600_000;
/** An app that never got online and failed stays visible this long, then it is cleaned up. */
const FAILED_KEEP_MS = 3_600_000;

const APP_STAGES: Partial<Record<App["status"], string>> = {
  queued: "Iniciando",
  building: "Construyendo",
  built: "Revisada, por publicar",
  deploying: "Publicando",
};

const TASK_PHASES = { plan: "Planeando", execute: "Construyendo", review: "Revisando" } as const;
const SHIP_LABELS = { jarvis: "JARVIS", pr: "Pull request", main: "Repositorio", new: "Sitio" } as const;

function neverLive(app: App): boolean {
  return app.version === 0 && app.status !== "stopped" && app.status !== "stopping";
}

function taskStage(task: Task, publishing: boolean): string {
  if (publishing) return "Publicando";
  if (task.status === "queued") return "Iniciando";
  if (task.status === "ready") return "Listo para publicar";
  if (task.status === "awaiting_owner") return "Esperando tu respuesta";
  return task.phase ? TASK_PHASES[task.phase] : "Construyendo";
}

function published(app: App): boolean {
  return app.version > 0 && (app.status !== "stopping" || app.purge) && app.status !== "stopped";
}

/**
 * Everything JARVIS has online on the public domain: pages, apps and download links. The owner
 * sees it in Creaciones, keeps what should stay, and deletes the rest for good. Pages and apps
 * go away on their own a week after their last change, with a warning the day before.
 */
export class Publications {
  constructor(private readonly deps: PublicationsDeps) {}

  list(now: Date): Publication[] {
    const base = this.deps.baseUrl.replace(/\/+$/, "");
    const pages: Publication[] = (this.deps.pages?.published() ?? []).map((page) => ({
      kind: "page",
      id: page.id,
      title: page.title,
      url: `${base}/${page.slug}`,
      links: [{ label: "Página", url: `${base}/${page.slug}` }],
      state: "live",
      removable: true,
      createdAt: page.createdAt,
      expiresAt: page.expiresAt,
      keepable: true,
      responses: page.responses,
    }));
    const apps: Publication[] = (this.deps.apps?.list(200) ?? []).filter((app) => published(app) || neverLive(app)).map((app) => this.appItem(app));
    const links: Publication[] = this.deps.fileLinks.live(now).map((link) => ({
      kind: "link",
      id: link.token,
      title: link.name,
      url: `${base}/d/${link.token}`,
      links: [{ label: "Descarga", url: `${base}/d/${link.token}` }],
      state: "live",
      removable: true,
      createdAt: link.createdAt,
      expiresAt: link.expiresAt,
      keepable: false,
      ...(link.mediaType.startsWith("image/") ? { thumbnail: `/api/attachments/${link.attachmentId}` } : {}),
    }));
    const rank = (item: Publication) => (item.state === "live" ? 1 : 0);
    return [...pages, ...apps, ...this.taskItems(), ...this.fileItems(now), ...links].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));
  }

  private appItem(app: App): Publication {
    const apps = this.deps.apps!;
    const live = published(app);
    const url = live ? apps.url(app) : "";
    const links: PublicationLink[] = live ? [{ label: "Público", url }] : [];
    if (live) for (const link of app.links) if (!links.some((item) => item.url === apps.url(app, link.path))) links.push({ label: link.label, url: apps.url(app, link.path) });
    const failed = !live && app.status === "failed";
    const total = app.steps.length;
    return {
      kind: "app",
      id: String(app.id),
      title: app.title,
      url,
      links,
      state: live ? "live" : failed ? "failed" : "working",
      removable: true,
      ...(!live && !failed ? { stage: APP_STAGES[app.status] ?? "Construyendo" } : {}),
      ...(!live && !failed && app.activity ? { activity: app.activity } : {}),
      ...(!live && total ? { progress: { done: app.steps.filter((step) => step.status === "completed").length, total } } : {}),
      ...(failed && app.error ? { error: app.error } : {}),
      createdAt: app.createdAt,
      expiresAt: live ? (app.expiresAt ?? null) : failed ? new Date(Date.parse(app.updatedAt) + FAILED_KEEP_MS).toISOString() : null,
      keepable: live,
      ...(app.status === "stopping" ? { removing: true } : {}),
    };
  }

  /** The videos, images and PDFs JARVIS made for the owner. They go away on their own after a week. */
  private fileItems(now: Date): Publication[] {
    return (this.deps.files?.list(now, true) ?? []).map((file) => {
      const preview = previewKind(file);
      return {
        kind: "file",
        id: file.id,
        title: file.name,
        url: `/api/transfers/${file.id}/content`,
        links: [],
        state: "live",
        removable: true,
        ...(preview ? { preview } : {}),
        mediaType: file.mediaType,
        createdAt: file.createdAt,
        expiresAt: file.expiresAt,
        keepable: false,
      };
    });
  }

  /** Projects in the works, and the ones already shipped with their links; failed and cancelled ones are not shown. */
  private taskItems(): Publication[] {
    const store = this.deps.tasks;
    if (!store) return [];
    const items: Publication[] = [];
    for (const task of [...store.list("active", 100), ...store.list("finished", 100).filter((item) => item.status === "accepted")]) {
      if (!task.target || task.archivedAt) continue;
      const shipped = store.publication(task.id);
      const published = shipped?.status === "published" && shipped.url;
      const publishing = shipped?.status === "queued" || shipped?.status === "running";
      if (task.status === "accepted" && !published) continue;
      const url = published ? shipped.url! : "";
      items.push({
        kind: "task",
        id: task.id,
        title: task.title,
        url,
        links: published ? [{ label: SHIP_LABELS[shipped.kind], url }] : [],
        state: published ? "live" : "working",
        removable: false,
        ...(published ? {} : { stage: taskStage(task, publishing) }),
        ...(!published && publishing && shipped?.step ? { activity: shipped.step } : {}),
        createdAt: task.createdAt,
        expiresAt: null,
        keepable: false,
      });
    }
    return items;
  }

  /** Keeps a page or an app until the owner deletes it, or gives it a week again. */
  keep(kind: PublicationKind, id: string, keep: boolean, now: Date): boolean {
    if (kind === "task" || kind === "link" || kind === "file") return false;
    if (kind === "page") return this.deps.pages?.setExpiry(id, keep ? null : publicationExpiry(now)) ?? false;
    const app = kind === "app" ? this.app(id) : undefined;
    if (!app || !published(app)) return false;
    this.deps.apps!.keep(app, keep, now);
    return true;
  }

  /** Deletes for good: the link stops working and nothing of it is kept. */
  remove(kind: PublicationKind, id: string, now: Date): boolean {
    if (kind === "task" || kind === "file") return false;
    if (kind === "page") return this.deps.pages?.delete(id) ?? false;
    if (kind === "link") return this.deps.fileLinks.revoke(id);
    const app = this.app(id);
    if (!app) return false;
    this.deps.apps!.remove(app, now);
    return true;
  }

  /** Deletes what is past its week and warns about what goes away within a day. */
  sweep(now: Date): void {
    for (const page of this.deps.pages?.expired(now) ?? []) this.deps.pages!.delete(page.id);
    for (const app of this.deps.apps?.expired(now) ?? []) this.deps.apps!.remove(app, now);
    for (const app of this.deps.apps?.list(200) ?? []) if (app.version === 0 && app.status === "failed" && Date.parse(app.updatedAt) + FAILED_KEEP_MS <= now.getTime()) this.deps.apps!.remove(app, now);
    this.deps.fileLinks.purgeExpired(now);
    const soon = new Date(now.getTime() + WARN_BEFORE_MS).toISOString();
    for (const item of this.list(now)) if (item.keepable && !item.removing && item.expiresAt && item.expiresAt <= soon) this.warn(item, now);
  }

  private app(id: string): App | undefined {
    const app = /^\d+$/.test(id) ? this.deps.apps?.find(id) : undefined;
    return app && (published(app) || neverLive(app)) ? app : undefined;
  }

  private warn(item: Publication, now: Date): void {
    const what = item.kind === "page" ? "la página" : "la app";
    const text = `Mañana se borra ${what} «${item.title}». Si la querés más tiempo, fijala con el pin en Creaciones.`;
    const key = `publication-expiry:${item.kind}:${item.id}:${item.expiresAt}`;
    this.deps.outbox.enqueue({ kind: "chat_message", dedupeKey: `${key}:chat`, payload: { text, cards: [] } }, now);
    this.deps.outbox.enqueue({ kind: "push", dedupeKey: `${key}:push`, payload: { title: NOTIFICATION_TITLE, category: "creations", body: text, tag: `publication:${item.kind}:${item.id}`, url: "/publicaciones" } }, now);
  }
}
