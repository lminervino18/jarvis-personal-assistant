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
  url: string;
  links: PublicationLink[];
  state: PublicationState;
  stage?: string;
  activity?: string;
  progress?: { done: number; total: number };
  error?: string;
  removable: boolean;
  /** A file JARVIS made: how it is previewed, and what it is. */
  preview?: "image" | "video" | "audio";
  mediaType?: string;
  size?: number;
  createdAt: string;
  /** When it goes away on its own; null while the owner keeps it. */
  expiresAt: string | null;
  keepable: boolean;
  removing?: boolean;
  responses?: number;
  /** An owner-only picture of what a download link gives, when it is a photo. */
  thumbnail?: string;
  /** The editable SVG that goes with this PNG, folded in so the two are one piece. */
  vector?: Publication;
}

const stem = (title: string) => title.replace(/\.[^.]+$/, "");

/** An SVG file next to the PNG made from it (same name) is part of that PNG, not a second piece. */
export function foldVectors(items: Publication[]): Publication[] {
  const vectors = new Map<string, Publication>();
  for (const item of items) if (item.kind === "file" && item.mediaType === "image/svg+xml" && !vectors.has(stem(item.title))) vectors.set(stem(item.title), item);
  const folded = new Set<Publication>();
  const result = items.flatMap((item) => {
    if (item.kind !== "file" || item.mediaType !== "image/png") return [item];
    const vector = vectors.get(stem(item.title));
    if (!vector || folded.has(vector)) return [item];
    folded.add(vector);
    return [{ ...item, vector }];
  });
  return result.filter((item) => !folded.has(item));
}

const path = (item: Pick<Publication, "kind" | "id">) => `/api/publications/${item.kind}/${encodeURIComponent(item.id)}`;

async function request(url: string, init: RequestInit = {}): Promise<Response | null> {
  const response = await fetch(url, { credentials: "same-origin", ...init }).catch(() => null);
  return response?.ok ? response : null;
}

export async function fetchPublications(): Promise<Publication[] | null> {
  const response = await request("/api/publications");
  return response ? foldVectors(((await response.json()) as { items: Publication[] }).items) : null;
}

export async function keepPublication(item: Publication, keep: boolean): Promise<boolean> {
  return (await request(`${path(item)}/keep`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keep }) })) !== null;
}

export async function deletePublication(item: Publication): Promise<boolean> {
  return (await request(path(item), { method: "DELETE" })) !== null;
}

/** «6 días», «5 h» or «20 min» until it goes away. */
export function expiresIn(expiresAt: string, now: Date): string {
  const minutes = Math.max(0, Math.round((Date.parse(expiresAt) - now.getTime()) / 60_000));
  if (minutes >= 48 * 60) return `${Math.round(minutes / (24 * 60))} días`;
  if (minutes >= 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.max(1, minutes)} min`;
}

export const KIND_LABELS: Record<PublicationKind, string> = { page: "Página", app: "App", link: "Descarga", task: "Proyecto", file: "Archivo" };

/** What a tile says under the title: when it goes away, and the answers a page collected. */
export function publicationMeta(item: Publication, now: Date): string {
  const parts: string[] = [];
  if (item.removing) parts.push("Borrándose…");
  else if (item.state === "working") parts.push(item.stage ?? "Construyendo");
  else if (item.state === "failed") parts.push(item.expiresAt ? `Falló · se borra en ${expiresIn(item.expiresAt, now)}` : "Falló");
  else if (!item.keepable) parts.push(item.expiresAt ? `Se borra en ${expiresIn(item.expiresAt, now)}` : "Listo");
  else parts.push(item.expiresAt ? `Se borra en ${expiresIn(item.expiresAt, now)}` : "Fijada, no vence");
  if (item.responses) parts.push(item.responses === 1 ? "1 respuesta" : `${item.responses} respuestas`);
  if (item.state === "working" && item.progress) parts.push(`${item.progress.done} de ${item.progress.total} pasos`);
  return parts.join(" · ");
}

/** The second tap's words: what goes with it. */
export function deleteWarning(item: Publication): string {
  if (item.responses) return `¿Borrar para siempre, con ${item.responses === 1 ? "su respuesta" : `sus ${item.responses} respuestas`}?`;
  return "¿Borrar para siempre?";
}

export type Category = "all" | "videos" | "images" | "documents" | "pages" | "apps" | "projects" | "links";

export const CATEGORIES: { id: Category; label: string }[] = [
  { id: "all", label: "Todo" },
  { id: "videos", label: "Videos" },
  { id: "images", label: "Imágenes" },
  { id: "documents", label: "Documentos" },
  { id: "pages", label: "Páginas" },
  { id: "apps", label: "Apps" },
  { id: "projects", label: "Proyectos" },
  { id: "links", label: "Links" },
];

/** The tab a creation belongs to. */
export function categoryOf(item: Publication): Exclude<Category, "all"> {
  if (item.kind === "page") return "pages";
  if (item.kind === "app") return "apps";
  if (item.kind === "task") return "projects";
  if (item.kind === "link") return "links";
  if (item.mediaType?.startsWith("video/")) return "videos";
  if (item.mediaType?.startsWith("image/")) return "images";
  return "documents";
}

/** The tabs that have something, with how many; «Todo» is always there. */
export function tabsFor(items: readonly Publication[]): { id: Category; label: string; count: number }[] {
  return CATEGORIES.map((tab) => ({ ...tab, count: tab.id === "all" ? items.length : items.filter((item) => categoryOf(item) === tab.id).length })).filter((tab) => tab.id === "all" || tab.count > 0);
}
