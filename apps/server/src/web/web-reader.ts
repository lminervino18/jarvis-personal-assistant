import { decodeHtml, readHtml, type BlockReason, type EmbeddedData, type PageImage, type PageLink, type PageRead, type PageVideo } from "./html-reader.js";
import { JinaReader, RenderError, type RenderFailure } from "./jina-reader.js";
import { FetchError, parsePublicUrl, safeFetch, type FetchedPage, type FetchFailure } from "./safe-fetch.js";

const DIRECT_TIMEOUT_MS = 8000;
const DIRECT_MAX_BYTES = 3_000_000;
const GOOD_RENDER = 200;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_SIZE = 30;
const TEXT_TYPES = /^(text\/(plain|csv|markdown|xml)|application\/(json|xml|rss\+xml|atom\+xml|ld\+json))/;
const RENDERABLE: ReadonlySet<BlockReason> = new Set(["bot_protection", "forbidden", "rate_limited"]);

export type WebFailure = FetchFailure | "blocked";

/** What a page gave and how: `via` says which layer produced the text. */
export interface WebPage {
  kind: "page";
  url: string;
  status: number;
  via: "direct" | "render";
  title?: string;
  description?: string;
  language?: string;
  canonical?: string;
  siteName?: string;
  author?: string;
  publishedAt?: string;
  openGraph: Record<string, string>;
  twitter: Record<string, string>;
  structuredData: unknown[];
  embeddedData: EmbeddedData[];
  text: string;
  links: PageLink[];
  images: PageImage[];
  videos: PageVideo[];
  /** Why the browser-side read did not happen or did not help, when the page looked incomplete. */
  incomplete?: RenderFailure | "still_thin";
}

export interface WebText {
  kind: "text";
  url: string;
  status: number;
  contentType: string;
  text: string;
}

export interface WebFile {
  kind: "file";
  url: string;
  status: number;
  contentType: string;
  size: number;
}

export interface WebBlocked {
  kind: "blocked";
  url: string;
  status: number;
  reason: BlockReason;
  /** True when the browser-side read was tried too. */
  rendered: boolean;
}

export type WebResult = WebPage | WebText | WebFile | WebBlocked;

export class WebError extends Error {
  constructor(readonly reason: FetchFailure) {
    super(reason);
  }
}

export interface WebReaderOptions {
  fetchPage?: (url: string, options: { timeoutMs: number; maxBytes: number; allowTruncated: boolean }) => Promise<FetchedPage>;
  jina?: Pick<JinaReader, "render">;
  now?: () => number;
}

function isHtml(page: FetchedPage): boolean {
  if (page.contentType.includes("html")) return true;
  return page.contentType === "" && /^\s*(<!doctype html|<html)/i.test(page.body.subarray(0, 512).toString("utf8"));
}

function fromRead(url: string, status: number, read: PageRead): WebPage {
  const { blocked: _blocked, needsRender: _needsRender, ...page } = read;
  return { kind: "page", url, status, via: "direct", ...page };
}

/**
 * Reads a link in layers, quickest first: the server fetches the HTML and reads it itself (well under a second for a normal
 * page); only when that comes back nearly empty or walled does it ask Jina Reader to open the page in a browser of theirs.
 */
export class WebReader {
  private readonly cache = new Map<string, { at: number; value: WebResult }>();
  private readonly fetchPage: NonNullable<WebReaderOptions["fetchPage"]>;
  private readonly jina: Pick<JinaReader, "render">;
  private readonly now: () => number;

  constructor(options: WebReaderOptions = {}) {
    this.fetchPage = options.fetchPage ?? ((url, fetchOptions) => safeFetch(url, fetchOptions));
    this.jina = options.jina ?? new JinaReader();
    this.now = options.now ?? Date.now;
  }

  async read(url: string, options: { render?: boolean; fresh?: boolean } = {}): Promise<WebResult> {
    if (!parsePublicUrl(url)) throw new WebError("invalid_url");
    if (options.fresh) {
      const page = await this.fetchPage(url, { timeoutMs: 5000, maxBytes: DIRECT_MAX_BYTES, allowTruncated: true }).catch((error: unknown) => {
        if (error instanceof FetchError) throw new WebError(error.reason);
        throw error;
      });
      if (!isHtml(page)) return this.plain(page);
      const read = readHtml(decodeHtml(page.body, page.contentType), page.url, page.status, page.headers);
      if (read.blocked) return { kind: "blocked", url: page.url, status: page.status, reason: read.blocked, rendered: false };
      return fromRead(page.url, page.status, read);
    }
    const key = `${options.render ? "r" : "d"} ${url}`;
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < CACHE_TTL_MS) return cached.value;
    const value = await this.load(url, options.render === true);
    this.cache.set(key, { at: this.now(), value });
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
    return value;
  }

  private async load(url: string, forceRender: boolean): Promise<WebResult> {
    let direct: FetchedPage | undefined;
    if (!forceRender) {
      try {
        direct = await this.fetchPage(url, { timeoutMs: DIRECT_TIMEOUT_MS, maxBytes: DIRECT_MAX_BYTES, allowTruncated: true });
      } catch (error) {
        if (!(error instanceof FetchError)) throw error;
        if (error.reason === "invalid_url" || error.reason === "private_address" || error.reason === "offline") throw new WebError(error.reason);
        const rendered = await this.render(url);
        if (rendered.result) return rendered.result;
        throw new WebError(error.reason);
      }
      if (!isHtml(direct)) return this.plain(direct);
    }
    const read = direct ? readHtml(decodeHtml(direct.body, direct.contentType), direct.url, direct.status, direct.headers) : undefined;
    const finalUrl = direct?.url ?? url;
    const status = direct?.status ?? 200;
    const canRender = forceRender || (read !== undefined && (read.needsRender || (read.blocked !== undefined && RENDERABLE.has(read.blocked))));
    if (!canRender && read) return read.blocked && read.text.length < GOOD_RENDER ? { kind: "blocked", url: finalUrl, status, reason: read.blocked, rendered: false } : fromRead(finalUrl, status, read);
    const rendered = await this.render(finalUrl, read);
    if (rendered.result) return rendered.result;
    if (!read) throw new WebError("failed");
    if (read.blocked) return { kind: "blocked", url: finalUrl, status, reason: read.blocked, rendered: true };
    return { ...fromRead(finalUrl, status, read), incomplete: rendered.failure ?? "still_thin" };
  }

  private async render(url: string, direct?: PageRead): Promise<{ result?: WebResult; failure?: RenderFailure }> {
    if (!parsePublicUrl(url)) return { failure: "private_link" };
    try {
      const rendered = await this.jina.render(url);
      if (rendered.blocked && rendered.text.length < GOOD_RENDER) return { result: { kind: "blocked", url, status: 200, reason: rendered.blocked, rendered: true } };
      if (rendered.text.length < GOOD_RENDER && (direct?.text.length ?? 0) >= rendered.text.length) return {};
      const base = direct ? fromRead(url, 200, direct) : undefined;
      const images = [...(base?.images ?? [])];
      for (const image of rendered.images) if (!images.some((known) => known.url === image.url)) images.push(image);
      const title = rendered.title ?? base?.title;
      return {
        result: {
          ...(base ?? { openGraph: {}, twitter: {}, structuredData: [], embeddedData: [], links: [], videos: [] }),
          kind: "page",
          url,
          status: 200,
          via: "render",
          ...(title ? { title } : {}),
          text: rendered.text,
          images: images.slice(0, 60),
        },
      };
    } catch (error) {
      if (!(error instanceof RenderError)) throw error;
      return { failure: error.reason };
    }
  }

  private plain(page: FetchedPage): WebResult {
    if (TEXT_TYPES.test(page.contentType)) return { kind: "text", url: page.url, status: page.status, contentType: page.contentType.split(";")[0] as string, text: decodeHtml(page.body, page.contentType) };
    return { kind: "file", url: page.url, status: page.status, contentType: page.contentType.split(";")[0] || "desconocido", size: page.body.length };
  }
}
