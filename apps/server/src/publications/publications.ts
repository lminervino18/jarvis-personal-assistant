import type { AppService } from "../apps/app-service.js";
import type { App } from "../apps/app-store.js";
import type { FileLinks } from "../files/file-links.js";
import type { PageStore } from "../pages/page-store.js";
import { NOTIFICATION_TITLE } from "../push/notification.js";
import type { Outbox } from "../worker/outbox.js";
import { publicationExpiry } from "./expiry.js";

export type PublicationKind = "page" | "app" | "link";

export interface Publication {
  kind: PublicationKind;
  id: string;
  title: string;
  url: string;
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
  fileLinks: FileLinks;
  outbox: Outbox;
}

/** The owner hears about a page or app this long before it goes away on its own. */
const WARN_BEFORE_MS = 24 * 3_600_000;

function published(app: App): boolean {
  return app.version > 0 && (app.status !== "stopping" || app.purge) && app.status !== "stopped";
}

/**
 * Everything JARVIS has online on the public domain: pages, apps and download links. The owner
 * sees it in Publicaciones, keeps what should stay, and deletes the rest for good. Pages and apps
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
      createdAt: page.createdAt,
      expiresAt: page.expiresAt,
      keepable: true,
      responses: page.responses,
    }));
    const apps: Publication[] = (this.deps.apps?.list(200) ?? []).filter(published).map((app) => ({
      kind: "app",
      id: String(app.id),
      title: app.title,
      url: this.deps.apps!.url(app),
      createdAt: app.createdAt,
      expiresAt: app.expiresAt ?? null,
      keepable: true,
      ...(app.status === "stopping" ? { removing: true } : {}),
    }));
    const links: Publication[] = this.deps.fileLinks.live(now).map((link) => ({
      kind: "link",
      id: link.token,
      title: link.name,
      url: `${base}/d/${link.token}`,
      createdAt: link.createdAt,
      expiresAt: link.expiresAt,
      keepable: false,
      ...(link.mediaType.startsWith("image/") ? { thumbnail: `/api/attachments/${link.attachmentId}` } : {}),
    }));
    return [...pages, ...apps, ...links].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Keeps a page or an app until the owner deletes it, or gives it a week again. */
  keep(kind: PublicationKind, id: string, keep: boolean, now: Date): boolean {
    if (kind === "page") return this.deps.pages?.setExpiry(id, keep ? null : publicationExpiry(now)) ?? false;
    const app = kind === "app" ? this.app(id) : undefined;
    if (!app) return false;
    this.deps.apps!.keep(app, keep, now);
    return true;
  }

  /** Deletes for good: the link stops working and nothing of it is kept. */
  remove(kind: PublicationKind, id: string, now: Date): boolean {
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
    this.deps.fileLinks.purgeExpired(now);
    const soon = new Date(now.getTime() + WARN_BEFORE_MS).toISOString();
    for (const item of this.list(now)) if (item.keepable && !item.removing && item.expiresAt && item.expiresAt <= soon) this.warn(item, now);
  }

  private app(id: string): App | undefined {
    const app = /^\d+$/.test(id) ? this.deps.apps?.find(id) : undefined;
    return app && published(app) ? app : undefined;
  }

  private warn(item: Publication, now: Date): void {
    const what = item.kind === "page" ? "la página" : "la app";
    const text = `Mañana se borra ${what} «${item.title}». Si la querés más tiempo, fijala con el pin en Publicaciones.`;
    const key = `publication-expiry:${item.kind}:${item.id}:${item.expiresAt}`;
    this.deps.outbox.enqueue({ kind: "chat_message", dedupeKey: `${key}:chat`, payload: { text, cards: [] } }, now);
    this.deps.outbox.enqueue({ kind: "push", dedupeKey: `${key}:push`, payload: { title: NOTIFICATION_TITLE, body: text, tag: `publication:${item.kind}:${item.id}`, url: "/publicaciones" } }, now);
  }
}
