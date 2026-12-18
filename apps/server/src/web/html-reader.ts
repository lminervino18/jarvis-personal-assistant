export type BlockReason = "bot_protection" | "login" | "forbidden" | "rate_limited" | "not_found" | "legal" | "server_error";

export interface PageLink {
  url: string;
  text: string;
}

export interface PageImage {
  url: string;
  alt?: string;
}

export interface PageVideo {
  url: string;
  kind: string;
}

export interface EmbeddedData {
  source: string;
  preview: string;
}

export interface PageRead {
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
  blocked?: BlockReason;
  /** The page has scripts and almost no text of its own: a browser would show more. */
  needsRender: boolean;
}

const MAX_LINKS = 80;
const MAX_IMAGES = 60;
const MAX_VIDEOS = 20;
const MAX_STRUCTURED = 5;
const MAX_PREVIEW = 5000;
const THIN_TEXT = 300;
const THIN_DATA = 800;
const SHORT_PAGE = 2000;
const CHALLENGE_PAGE = 600;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»", iexcl: "¡", iquest: "¿", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", uuml: "ü", copy: "©", reg: "®", euro: "€", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·" };

const VIDEO_HOSTS: [RegExp, string][] = [
  [/(^|\.)youtube(-nocookie)?\.com$|(^|\.)youtu\.be$/, "YouTube"],
  [/(^|\.)vimeo\.com$/, "Vimeo"],
  [/(^|\.)dailymotion\.com$/, "Dailymotion"],
  [/(^|\.)twitch\.tv$/, "Twitch"],
  [/(^|\.)tiktok\.com$/, "TikTok"],
  [/(^|\.)facebook\.com$/, "Facebook"],
  [/(^|\.)instagram\.com$/, "Instagram"],
  [/(^|\.)loom\.com$/, "Loom"],
  [/(^|\.)wistia\.(com|net)$/, "Wistia"],
  [/(^|\.)streamable\.com$/, "Streamable"],
  [/(^|\.)player\.twitter\.com$|(^|\.)x\.com$/, "X"],
];

const BOT_MARKERS = /just a moment|checking your browser|cf-browser-verification|cf-chl|attention required|enable javascript and cookies|verify (that )?you are (a )?human|are you a robot|captcha|unusual traffic|access denied|request blocked|px-captcha|datadome|incapsula|pardon our interruption|bot detection|acceso denegado|verificando (que )?(sos|eres) (un )?humano/i;
const LOGIN_MARKERS = /sign in to|log in to|login to continue|please (sign|log) in|inici(a|á) sesi(o|ó)n para|ingres(a|á) para continuar|ingres(a|á) a tu cuenta|you must be logged in/i;

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code = name[1]?.toLowerCase() === "x" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** Reads the bytes as text using the charset the server or the page declares; UTF-8 when unknown. */
export function decodeHtml(body: Buffer, contentType: string): string {
  const declared = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 4096).toString("latin1"))?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

const lowerAscii = (text: string) => text.replace(/[A-Z]/g, (char) => char.toLowerCase());

interface Block {
  /** Everything between the opening tag and its closer. */
  inner: string;
  /** The opening tag with its attributes. */
  open: string;
  start: number;
  end: number;
}

/**
 * Every `<tag ...>...</tag>` in order, found with plain scans so a hostile page with thousands of unclosed tags
 * costs one pass: once a closer is missing, no later opening can have one either.
 */
function* blocks(html: string, lower: string, tag: string): Generator<Block> {
  const opener = `<${tag}`;
  const closer = `</${tag}`;
  let from = 0;
  for (;;) {
    let start = lower.indexOf(opener, from);
    while (start >= 0 && !/[\s>/]/.test(lower[start + opener.length] ?? "")) start = lower.indexOf(opener, start + 1);
    if (start < 0) return;
    const openEnd = lower.indexOf(">", start);
    if (openEnd < 0) return;
    let closeStart = lower.indexOf(closer, openEnd);
    while (closeStart >= 0 && !/[\s>]/.test(lower[closeStart + closer.length] ?? ">")) closeStart = lower.indexOf(closer, closeStart + 1);
    if (closeStart < 0) return;
    const closeEnd = lower.indexOf(">", closeStart);
    const end = closeEnd < 0 ? closeStart + closer.length : closeEnd + 1;
    yield { inner: html.slice(openEnd + 1, closeStart), open: html.slice(start, openEnd + 1), start, end };
    from = end;
  }
}

/** The page without these elements (and what they hold). */
function withoutBlocks(html: string, tags: string[]): string {
  let result = html;
  for (const tag of tags) {
    const lower = lowerAscii(result);
    let cursor = 0;
    let out = "";
    for (const block of blocks(result, lower, tag)) {
      out += `${result.slice(cursor, block.start)} `;
      cursor = block.end;
    }
    result = out + result.slice(cursor);
  }
  return result;
}

function withoutComments(html: string): string {
  let out = "";
  let cursor = 0;
  for (;;) {
    const start = html.indexOf("<!--", cursor);
    if (start < 0) break;
    const end = html.indexOf("-->", start + 4);
    out += `${html.slice(cursor, start)} `;
    if (end < 0) return out;
    cursor = end + 3;
  }
  return out + html.slice(cursor);
}

function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (const match of tag.replace(/^<[^\s>/]+/, "").matchAll(pattern)) {
    const name = match[1]?.toLowerCase();
    if (name) found[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return found;
}

function absolute(value: string | undefined, base: string): string | undefined {
  const raw = value?.trim();
  if (!raw || raw.startsWith("data:") || raw.startsWith("javascript:") || raw.startsWith("blob:")) return undefined;
  try {
    const url = new URL(raw, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function bestOfSrcset(srcset: string | undefined): string | undefined {
  if (!srcset) return undefined;
  let best: { url: string; weight: number } | undefined;
  for (const part of srcset.split(",")) {
    const [url, descriptor] = part.trim().split(/\s+/);
    if (!url) continue;
    const weight = Number.parseFloat(descriptor ?? "1") || 1;
    if (!best || weight > best.weight) best = { url, weight };
  }
  return best?.url;
}

function clean(text: string): string {
  return decodeEntities(text).replace(/[ \t\u00a0]+/g, " ").trim();
}

function shorten(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (Array.isArray(value)) return depth > 5 ? [] : value.slice(0, 20).map((item) => shorten(item, depth + 1));
  if (value && typeof value === "object") {
    if (depth > 5) return {};
    return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, item]) => [key, shorten(item, depth + 1)]));
  }
  return value;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    return undefined;
  }
}

/** The JSON object that starts at `start`, found by matching braces outside strings; undefined if it never closes. */
function balancedJson(source: string, start: number): string | undefined {
  const open = source[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  for (let index = start; index < source.length && index - start < 2_000_000; index++) {
    const char = source[index];
    if (inString) {
      if (char === "\\") index++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return source.slice(start, index + 1);
  }
  return undefined;
}

/** Sentences and phrases a person would read inside a JSON blob, so the data a page embeds becomes text. */
function readableStrings(value: unknown, into: string[], seen: Set<string>, budget: { left: number }): void {
  if (budget.left <= 0) return;
  if (typeof value === "string") {
    const text = clean(value.replace(/<[^<>]+>/g, " "));
    if (text.length >= 25 && /\s/.test(text) && !/^https?:\/\//.test(text) && !seen.has(text)) {
      seen.add(text);
      into.push(text);
      budget.left -= text.length;
    }
  } else if (Array.isArray(value)) for (const item of value) readableStrings(item, into, seen, budget);
  else if (value && typeof value === "object") for (const item of Object.values(value)) readableStrings(item, into, seen, budget);
}

function embeddedPreview(value: unknown): string {
  const lines: string[] = [];
  readableStrings(value, lines, new Set(), { left: MAX_PREVIEW });
  return lines.join("\n").slice(0, MAX_PREVIEW);
}

const STATE_ASSIGNMENTS = /(?:window\.)?(__(?:INITIAL|PRELOADED|APOLLO|REDUX)_STATE__|__NUXT__|__remixContext|__INITIAL_DATA__)\s*=\s*/g;

function collectScripts(html: string): { structured: unknown[]; embedded: EmbeddedData[] } {
  const structured: unknown[] = [];
  const embedded: EmbeddedData[] = [];
  for (const block of blocks(html, lowerAscii(html), "script")) {
    const attrs = attributes(block.open);
    const body = block.inner;
    const type = (attrs.type ?? "").toLowerCase();
    if (type === "application/ld+json") {
      const parsed = parseJson(body);
      const blocks = parsed && typeof parsed === "object" && "@graph" in parsed && Array.isArray((parsed as { "@graph": unknown[] })["@graph"]) ? (parsed as { "@graph": unknown[] })["@graph"] : Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
      for (const block of blocks) if (structured.length < MAX_STRUCTURED) structured.push(shorten(block));
    } else if (type === "application/json" || type === "application/json+nextdata" || attrs.id === "__NEXT_DATA__" || attrs.id === "__NUXT_DATA__") {
      const parsed = parseJson(body);
      const preview = parsed === undefined ? "" : embeddedPreview(parsed);
      if (preview) embedded.push({ source: attrs.id ?? "script json", preview });
    } else if (!attrs.src && body.length > 50) {
      for (const assignment of body.matchAll(STATE_ASSIGNMENTS)) {
        const start = (assignment.index ?? 0) + assignment[0].length;
        if (body[start] !== "{" && body[start] !== "[") continue;
        const json = balancedJson(body, start);
        const parsed = json ? parseJson(json) : undefined;
        const preview = parsed === undefined ? "" : embeddedPreview(parsed);
        if (preview) embedded.push({ source: assignment[1] ?? "state", preview });
      }
    }
  }
  return { structured, embedded: embedded.slice(0, 4) };
}

function metaTags(html: string): { named: Record<string, string>; openGraph: Record<string, string>; twitter: Record<string, string> } {
  const named: Record<string, string> = {};
  const openGraph: Record<string, string> = {};
  const twitter: Record<string, string> = {};
  for (const match of html.matchAll(/<meta\b[^<>]*>/gi)) {
    const attrs = attributes(match[0]);
    const key = (attrs.property ?? attrs.name ?? attrs.itemprop ?? "").toLowerCase();
    const content = attrs.content?.trim();
    if (!key || !content) continue;
    if (key.startsWith("og:")) openGraph[key.slice(3)] ??= content.slice(0, 500);
    else if (key.startsWith("twitter:")) twitter[key.slice(8)] ??= content.slice(0, 500);
    else named[key] ??= content.slice(0, 500);
  }
  return { named, openGraph, twitter };
}

function videoKind(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return VIDEO_HOSTS.find(([pattern]) => pattern.test(host))?.[1] ?? "video";
  } catch {
    return "video";
  }
}

function collectVideos(html: string, base: string, openGraph: Record<string, string>, twitter: Record<string, string>, structured: unknown[]): PageVideo[] {
  const videos = new Map<string, PageVideo>();
  const add = (value: string | undefined, kind?: string) => {
    const url = absolute(value, base);
    if (url && !videos.has(url) && videos.size < MAX_VIDEOS) videos.set(url, { url, kind: kind ?? videoKind(url) });
  };
  for (const key of ["video", "video:url", "video:secure_url"]) add(openGraph[key]);
  add(twitter.player);
  add(twitter["player:stream"]);
  for (const block of structured) {
    const node = block as { "@type"?: unknown; contentUrl?: unknown; embedUrl?: unknown };
    if (node && String(node["@type"] ?? "").includes("VideoObject")) {
      if (typeof node.contentUrl === "string") add(node.contentUrl);
      if (typeof node.embedUrl === "string") add(node.embedUrl);
    }
  }
  for (const match of html.matchAll(/<(video|source|iframe|embed)\b[^<>]*>/gi)) {
    const attrs = attributes(match[0]);
    const tag = match[1]?.toLowerCase();
    const src = attrs.src ?? attrs["data-src"];
    if (tag === "video") add(src, "video");
    else if (tag === "source" && (attrs.type ?? "").startsWith("video/")) add(src, "video");
    else if (tag === "iframe" || tag === "embed") {
      const url = absolute(src, base);
      if (url && videoKind(url) !== "video") add(url);
    }
  }
  return [...videos.values()];
}

function collectImages(html: string, base: string, openGraph: Record<string, string>, twitter: Record<string, string>): PageImage[] {
  const images = new Map<string, PageImage>();
  const add = (value: string | undefined, alt?: string) => {
    const url = absolute(value, base);
    if (url && !images.has(url) && images.size < MAX_IMAGES) images.set(url, { url, ...(alt ? { alt: alt.slice(0, 200) } : {}) });
  };
  add(openGraph.image);
  add(openGraph["image:secure_url"]);
  add(twitter.image);
  for (const match of html.matchAll(/<(img|source)\b[^<>]*>/gi)) {
    const attrs = attributes(match[0]);
    if (match[1]?.toLowerCase() === "source" && !attrs.srcset && !attrs["data-srcset"]) continue;
    const width = Number.parseInt(attrs.width ?? "", 10);
    const height = Number.parseInt(attrs.height ?? "", 10);
    if ((Number.isFinite(width) && width <= 2) || (Number.isFinite(height) && height <= 2)) continue;
    const pick = bestOfSrcset(attrs.srcset ?? attrs["data-srcset"]) ?? attrs["data-src"] ?? attrs["data-lazy-src"] ?? attrs["data-original"] ?? attrs.src;
    add(pick, attrs.alt);
  }
  return [...images.values()];
}

function collectLinks(html: string, base: string): PageLink[] {
  const links = new Map<string, PageLink>();
  for (const block of blocks(html, lowerAscii(html), "a")) {
    if (links.size >= MAX_LINKS) break;
    const attrs = attributes(block.open);
    const url = absolute(attrs.href, base);
    if (!url || links.has(url)) continue;
    const text = clean(block.inner.replace(/<[^<>]+>/g, " ")).slice(0, 120) || attrs["aria-label"] || attrs.title || "";
    links.set(url, { url, text });
  }
  return [...links.values()];
}

function visibleText(html: string): string {
  const body = withoutBlocks(withoutComments(withoutBlocks(html, ["script", "style"])), ["noscript", "svg", "template", "head", "iframe", "select", "button"]);
  const lower = lowerAscii(body);
  const main = blocks(body, lower, "main").next().value;
  if (main) {
    const text = toText(main.inner);
    if (text.length >= 200) return text;
  }
  const articles = [...blocks(body, lower, "article")];
  if (articles.length === 1) {
    const text = toText((articles[0] as Block).inner);
    if (text.length >= 200) return text;
  }
  return toText(withoutBlocks(body, ["nav", "footer", "aside", "header", "form"]));
}

function toText(fragment: string): string {
  const withBreaks = fragment
    .replace(/<h([1-6])\b[^<>]*>/gi, (_, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<li\b[^<>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|ul|ol|table|tr|h[1-6]|blockquote|figure|figcaption|dd|dt|pre)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<[^<>]+>/g, " ");
  const lines = decodeEntities(withBreaks)
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").replace(/(\|\s*)+$/, "").trim());
  const kept: string[] = [];
  for (const line of lines) {
    if (line === "" && kept[kept.length - 1] === "") continue;
    if (line !== "" && line === kept[kept.length - 1]) continue;
    kept.push(line);
  }
  return kept.join("\n").trim();
}

/** Why a response is a wall and not the page: by status, by header, or by what a challenge page says. */
export function blockOf(status: number, headers: Record<string, string>, title: string | undefined, text: string, hasPassword: boolean): BlockReason | undefined {
  if (status === 401) return "login";
  if (status === 403) return BOT_MARKERS.test(`${title ?? ""} ${text}`) || headers["cf-mitigated"] ? "bot_protection" : "forbidden";
  if (status === 429) return "rate_limited";
  if (status === 451) return "legal";
  if (status === 404 || status === 410) return "not_found";
  if (status >= 500) return "server_error";
  if (headers["cf-mitigated"] === "challenge") return "bot_protection";
  if (BOT_MARKERS.test(title ?? "") || (text.length < CHALLENGE_PAGE && BOT_MARKERS.test(text))) return "bot_protection";
  if (text.length < SHORT_PAGE && (hasPassword || LOGIN_MARKERS.test(text))) return "login";
  return undefined;
}

/** Only the page's `<title>` and its meta tags (Open Graph, Twitter and the plain ones), without reading the rest. */
export function readMeta(html: string): { title?: string; named: Record<string, string>; openGraph: Record<string, string>; twitter: Record<string, string> } {
  const title = clean(blocks(html, lowerAscii(html), "title").next().value?.inner ?? "");
  return { ...(title ? { title } : {}), ...metaTags(html) };
}

/** Reads what a page says without running it: text, metadata, data embedded for scripts, links, images and videos. */
export function readHtml(html: string, baseUrl: string, status = 200, headers: Record<string, string> = {}): PageRead {
  const { named, openGraph, twitter } = metaTags(html);
  const base = absolute(/<base\b[^<>]*href=["']([^"']+)["']/i.exec(html)?.[1], baseUrl) ?? baseUrl;
  const { structured, embedded } = collectScripts(html);
  const title = clean(blocks(html, lowerAscii(html), "title").next().value?.inner ?? "") || openGraph.title || twitter.title;
  const text = visibleText(html);
  const canonicalTag = /<link\b[^<>]*rel=["']canonical["'][^<>]*>/i.exec(html)?.[0];
  const canonical = canonicalTag ? absolute(attributes(canonicalTag).href, base) : undefined;
  const hasPassword = /<input\b[^<>]*type=["']?password/i.test(html);
  const blocked = blockOf(status, headers, title, text, hasPassword);
  const language = /<html\b[^<>]*\blang=["']?([\w-]+)/i.exec(html)?.[1];
  const description = named.description ?? openGraph.description ?? twitter.description;
  const siteName = openGraph.site_name;
  const author = named.author ?? named["article:author"];
  const publishedAt = named["article:published_time"] ?? named.datepublished ?? named["date"];
  const embeddedChars = embedded.reduce((sum, item) => sum + item.preview.length, 0);
  const hasScripts = /<script\b/i.test(html);
  return {
    ...(title ? { title: title.slice(0, 300) } : {}),
    ...(description ? { description } : {}),
    ...(language ? { language } : {}),
    ...(canonical ? { canonical } : {}),
    ...(siteName ? { siteName } : {}),
    ...(author ? { author } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    openGraph,
    twitter,
    structuredData: structured,
    embeddedData: embedded,
    text,
    links: collectLinks(html, base),
    images: collectImages(html, base, openGraph, twitter),
    videos: collectVideos(html, base, openGraph, twitter, structured),
    ...(blocked ? { blocked } : {}),
    needsRender: !blocked && hasScripts && text.length < THIN_TEXT && embeddedChars < THIN_DATA,
  };
}
