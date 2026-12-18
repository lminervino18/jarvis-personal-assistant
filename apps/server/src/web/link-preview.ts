import { createHash } from "node:crypto";
import { LINK_PREVIEW_IMAGE_PATH, type LinkPreview } from "@jarvis/contracts";
import { blockOf, decodeHtml, readMeta } from "./html-reader.js";
import { opaque } from "./jina-reader.js";
import { FetchError, parsePublicUrl, safeFetch, type FetchedPage, type SafeFetchOptions } from "./safe-fetch.js";

const PAGE_TIMEOUT_MS = 5000;
const PAGE_MAX_BYTES = 512 * 1024;
const IMAGE_TIMEOUT_MS = 5000;
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const FOUND_TTL_MS = 24 * 3_600_000;
const MISSING_TTL_MS = 3_600_000;
const CACHE_SIZE = 500;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 300;
const MAX_SITE_NAME = 100;
const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);
const IMAGE_ACCEPT = "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9";
const ONE_TIME_PARAMS = /token|secret|passw|session|jwt|otp|nonce|^(code|key|sig|signature|auth|ticket|hash|state)$/i;
const ACTION_PATHS = /(^|[_.-])(unsubscribe|optout|opt-out|verify|verification|confirm|confirmation|approve|decline|cancel|delete|remove|reset|activate|invite|magic|login|signin|sign-in|logout|auth|oauth|callback)([_.-]|$)/i;

/** What a page declares about itself, ready to show; only what it says, never a guess. */
export interface PageMeta {
  title: string;
  description?: string;
  siteName?: string;
  /** The page's own picture, only as an absolute https address. */
  image?: string;
}

export interface PreviewImage {
  type: string;
  body: Buffer;
}

export type PageFetcher = (url: string, options: SafeFetchOptions) => Promise<FetchedPage>;

function shorten(value: string | undefined, max: number): string | undefined {
  const text = value?.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function httpsUrl(value: string | undefined): string | undefined {
  try {
    const url = new URL(value?.trim() ?? "");
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The title, description, site name and picture a page declares; undefined when it declares no title. */
export function previewMeta(html: string): PageMeta | undefined {
  const { title, named, openGraph, twitter } = readMeta(html);
  const shown = shorten(openGraph.title ?? twitter.title ?? title, MAX_TITLE);
  if (!shown) return undefined;
  const description = shorten(openGraph.description ?? twitter.description ?? named.description, MAX_DESCRIPTION);
  const siteName = shorten(openGraph.site_name, MAX_SITE_NAME);
  const image = httpsUrl(openGraph["image:secure_url"] ?? openGraph.image);
  return { title: shown, ...(description ? { description } : {}), ...(siteName ? { siteName } : {}), ...(image ? { image } : {}) };
}

/**
 * A link that may do something just by being opened: a one-time login, an unsubscribe, a confirmation, or a
 * tracking link with a random-looking code. It is never opened for a preview; when in doubt it holds back.
 */
export function mayAct(url: URL): boolean {
  const segments = url.pathname.split("/");
  if (segments.some((segment) => ACTION_PATHS.test(segment) || opaque(segment))) return true;
  return [...url.searchParams].some(([name, value]) => ONE_TIME_PARAMS.test(name) || opaque(value));
}

function hostOf(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

function imageId(url: string): string {
  return createHash("sha256").update(url).digest("base64url").slice(0, 32);
}

/**
 * Previews of the links in the chat: each page is fetched once with `safeFetch` (public addresses only,
 * small and quick), and what it declares is kept for a day; a link that gave nothing is tried again after
 * an hour. Pictures are served from here, and only the ones a preview found.
 */
export class LinkPreviews {
  private readonly cache = new Map<string, { at: number; preview: LinkPreview | undefined }>();
  private readonly loading = new Map<string, Promise<LinkPreview | undefined>>();
  private readonly images = new Map<string, string>();
  private readonly fetchPage: PageFetcher;
  private readonly now: () => number;

  constructor(options: { fetchPage?: PageFetcher; now?: () => number } = {}) {
    this.fetchPage = options.fetchPage ?? safeFetch;
    this.now = options.now ?? Date.now;
  }

  /** The preview of a public link; undefined when its page cannot be read, declares nothing reliable or may act when opened. */
  async preview(link: string): Promise<LinkPreview | undefined> {
    const parsed = parsePublicUrl(link);
    if (!parsed || mayAct(parsed)) return undefined;
    const url = parsed.toString();
    const cached = this.cache.get(url);
    if (cached && this.now() - cached.at < (cached.preview ? FOUND_TTL_MS : MISSING_TTL_MS)) return cached.preview;
    const pending = this.loading.get(url) ?? this.load(url).finally(() => this.loading.delete(url));
    this.loading.set(url, pending);
    return pending;
  }

  /** A preview's picture, fetched with the same checks, only when it is a real picture of a sensible size. */
  async image(id: string): Promise<PreviewImage | undefined> {
    const url = this.images.get(id);
    if (!url) return undefined;
    const page = await this.fetchPage(url, { timeoutMs: IMAGE_TIMEOUT_MS, maxBytes: IMAGE_MAX_BYTES, maxRedirects: MAX_REDIRECTS, accept: IMAGE_ACCEPT }).catch(unlessFetchError);
    const type = page?.contentType.split(";")[0]?.trim() ?? "";
    if (!page || page.status !== 200 || !IMAGE_TYPES.has(type)) return undefined;
    return { type, body: page.body };
  }

  private async load(url: string): Promise<LinkPreview | undefined> {
    const preview = await this.read(url);
    this.cache.delete(url);
    this.cache.set(url, { at: this.now(), preview });
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
    return preview;
  }

  private async read(url: string): Promise<LinkPreview | undefined> {
    const page = await this.fetchPage(url, { timeoutMs: PAGE_TIMEOUT_MS, maxBytes: PAGE_MAX_BYTES, maxRedirects: MAX_REDIRECTS, allowTruncated: true }).catch(unlessFetchError);
    if (!page || page.status < 200 || page.status >= 300 || !page.contentType.includes("html")) return undefined;
    const meta = previewMeta(decodeHtml(page.body, page.contentType));
    if (!meta || blockOf(page.status, page.headers, meta.title, "", false)) return undefined;
    const { image, ...rest } = meta;
    return { url, site: hostOf(page.url), ...rest, ...(image ? { image: `${LINK_PREVIEW_IMAGE_PATH}${this.keepImage(image)}` } : {}) };
  }

  private keepImage(url: string): string {
    const id = imageId(url);
    this.images.delete(id);
    this.images.set(id, url);
    if (this.images.size > CACHE_SIZE) this.images.delete(this.images.keys().next().value as string);
    return id;
  }
}

function unlessFetchError(error: unknown): undefined {
  if (error instanceof FetchError) return undefined;
  throw error;
}
