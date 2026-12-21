import type { PageStore } from "../pages/page-store.js";
import { guideHtml } from "./extension-pages.js";

const GUIDES = [
  { slug: "guia-extension-jarvis", title: "Instalar JARVIS y el Grabador de reuniones en Chrome", kind: "owner" },
  { slug: "guia-grabador-de-reuniones", title: "Instalar el Grabador de reuniones en Chrome", kind: "recorder" },
] as const;

/** Keeps the install guides online as pages that never expire, so they show in Creaciones; the owner may delete them. */
export function ensureGuidePages(pages: PageStore, jarvisOrigin: string, hasFiles: boolean, now: Date): void {
  for (const guide of GUIDES) {
    const html = guideHtml(guide.kind, hasFiles, jarvisOrigin.replace(/\/+$/, ""));
    const page = pages.get(guide.slug) ?? pages.create({ slug: guide.slug, title: guide.title, brief: "Guía paso a paso de instalación de las extensiones de Chrome" }, now);
    if (page.html === html && page.expiresAt === null) continue;
    pages.publish(page.id, html, now);
    pages.setExpiry(page.id, null);
  }
}
