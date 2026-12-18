import { blockOf, decodeEntities, type BlockReason, type PageImage } from "./html-reader.js";
import { FetchError, safeFetch, type FetchedPage } from "./safe-fetch.js";

const ENDPOINT = "https://r.jina.ai/";
const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 25_000;
const PER_MINUTE = 18;
const WINDOW_MS = 60_000;
const SECRET_PARAMS = /token|secret|signature|sig$|auth|passw|session|apikey|api_key|key$|code$|jwt|credential/i;
const MAX_IMAGES = 60;

export interface Rendered {
  title?: string;
  text: string;
  images: PageImage[];
  blocked?: BlockReason;
}

export type RenderFailure = "rate_limited" | "unavailable" | "private_link";

export class RenderError extends Error {
  constructor(readonly reason: RenderFailure) {
    super(reason);
  }
}

type Fetch = (url: string, options: { timeoutMs: number; maxBytes: number; accept: string; allowTruncated: boolean }) => Promise<FetchedPage>;

const SECRET_PATHS = /(^|[/_.-])(reset|verify|confirm|unsubscribe|invite|share|oauth|auth|login|signin|magic|token|session|activate|callback|private|secure|checkout|invoice|account)([/_.-]|$)/i;

/** Long random-looking text, as opposed to a readable slug made of words. */
export function opaque(value: string): boolean {
  const text = decodeURIComponentSafe(value);
  if (text.length < 16 || !/^[A-Za-z0-9_\-+/=.]+$/.test(text) || !/\d/.test(text) || !/[A-Za-z]/.test(text)) return false;
  const parts = text.split("-");
  return !(parts.length >= 3 && parts.filter((part) => /^[A-Za-z]{2,}$/.test(part)).length * 2 >= parts.length);
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * True when the link may carry something personal (a token or a one-time code in the path or the query, a link to
 * an account or a private share), so it never leaves for a third party. Best effort: when in doubt it holds back.
 */
export function looksPrivate(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (SECRET_PATHS.test(parsed.pathname) || parsed.pathname.split("/").some(opaque)) return true;
    for (const [key, value] of parsed.searchParams) {
      if (SECRET_PARAMS.test(key) || opaque(value) || (key.length <= 2 && value.length >= 8 && /^[A-Za-z0-9_-]+$/.test(value) && /\d/.test(value) && !/^\d+$/.test(value))) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/** Parses Jina's reply: a few header lines, then «Markdown Content:» with the page as markdown. */
export function parseRendered(raw: string, status: number): Rendered {
  const marker = raw.indexOf("Markdown Content:");
  const head = marker >= 0 ? raw.slice(0, marker) : "";
  const body = marker >= 0 ? raw.slice(marker + "Markdown Content:".length) : raw;
  const title = /^Title:\s*(.+)$/m.exec(head)?.[1]?.trim();
  const warning = /^Warning:\s*(.+)$/m.exec(head)?.[1] ?? "";
  const target = /returned error (\d{3})/i.exec(warning)?.[1];
  const text = decodeEntities(body).replace(/\n{3,}/g, "\n\n").trim();
  const images: PageImage[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)/g)) {
    const url = match[2];
    if (url && !seen.has(url) && images.length < MAX_IMAGES) {
      seen.add(url);
      images.push({ url, ...(match[1] ? { alt: match[1].slice(0, 200) } : {}) });
    }
  }
  const blocked = blockOf(target ? Number(target) : status, {}, title, text, false);
  return { ...(title ? { title } : {}), text, images, ...(blocked ? { blocked } : {}) };
}

/**
 * Jina Reader (r.jina.ai) opens a page in a browser on its side and returns it as markdown. Free and keyless, about
 * 20 requests a minute: the limit is kept here so a burst never gets the server blocked. Only public links go out.
 */
export class JinaReader {
  private readonly sent: number[] = [];

  constructor(
    private readonly fetchPage: Fetch = safeFetch,
    private readonly now: () => number = Date.now,
  ) {}

  private reserve(): boolean {
    const cutoff = this.now() - WINDOW_MS;
    while (this.sent.length > 0 && (this.sent[0] as number) < cutoff) this.sent.shift();
    if (this.sent.length >= PER_MINUTE) return false;
    this.sent.push(this.now());
    return true;
  }

  async render(url: string): Promise<Rendered> {
    if (looksPrivate(url)) throw new RenderError("private_link");
    if (!this.reserve()) throw new RenderError("rate_limited");
    let page: FetchedPage;
    try {
      page = await this.fetchPage(`${ENDPOINT}${url}`, { timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES, accept: "text/plain", allowTruncated: true });
    } catch (error) {
      if (error instanceof FetchError) throw new RenderError("unavailable");
      throw error;
    }
    if (page.status === 429 || page.status === 402) throw new RenderError("rate_limited");
    if (page.status >= 400 && page.status !== 403 && page.status !== 404) throw new RenderError("unavailable");
    return parseRendered(page.body.toString("utf8"), page.status === 200 ? 200 : page.status);
  }
}
