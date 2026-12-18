import { FetchError, parsePublicUrl, safeFetch, type FetchedPage, type SafeFetchOptions } from "../web/safe-fetch.js";

/** Why a shortened link could not be followed: the site did not answer, or it leads somewhere the server must not open. */
export type LinkProblem = "unreachable" | "private";

export interface ResolvedLink {
  /** The link as it was shared. */
  shared: string;
  /** Where it leads, without tracking parameters; the shared link when it could not be followed. */
  url: string;
  problem?: LinkProblem;
}

export type PageFetcher = (url: string, options: SafeFetchOptions) => Promise<FetchedPage>;

const MAX_LINKS = 5;
const MAX_HOPS = 5;
const EXPAND_OPTIONS: SafeFetchOptions = { timeoutMs: 8000, maxBytes: 64 * 1024, allowTruncated: true, maxRedirects: MAX_HOPS };

const SHORTENERS: ReadonlySet<string> = new Set([
  "t.co",
  "bit.ly",
  "tinyurl.com",
  "ow.ly",
  "buff.ly",
  "goo.gl",
  "is.gd",
  "cutt.ly",
  "rebrand.ly",
  "shorturl.at",
  "tiny.cc",
  "lnkd.in",
  "dlvr.it",
  "ift.tt",
  "fb.me",
  "rb.gy",
  "t.ly",
  "s.id",
]);

/** Parameters that only say where a link was shared from, on any site. */
const TRACKING = new Set(["fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "twclid", "ttclid", "mc_cid", "mc_eid", "igshid", "igsh", "mibextid", "_ga"]);

const YOUTUBE_HOSTS = new Set(["youtube.com", "m.youtube.com", "music.youtube.com"]);
const X_HOSTS = new Set(["x.com", "mobile.x.com", "twitter.com", "mobile.twitter.com"]);

/** Parameters each site adds when sharing, which the page never needs. On X, `t` and `s` are the share's, not a time. */
const SITE_TRACKING: { hosts: ReadonlySet<string>; params: ReadonlySet<string> }[] = [
  { hosts: YOUTUBE_HOSTS, params: new Set(["si", "feature", "pp"]) },
  { hosts: X_HOSTS, params: new Set(["s", "t", "ref_src", "ref_url", "src"]) },
  { hosts: new Set(["instagram.com"]), params: new Set(["igsh", "igshid", "img_index_share"]) },
  { hosts: new Set(["open.spotify.com"]), params: new Set(["si"]) },
];

const LINK = /https?:\/\/[^\s<>"'«»“”]+/gi;
const CLOSING = /[.,;:!?)\]]+$/;

function bareHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, "");
}

/** Every http(s) link in a text, in order and without repeats, with the punctuation that closes a sentence left out. */
export function linksIn(text: string): string[] {
  const found = (text.match(LINK) ?? []).map((link) => link.replace(CLOSING, ""));
  return [...new Set(found)].slice(0, MAX_LINKS);
}

/**
 * The link without what only tracks where it was shared (`utm_*`, `fbclid`, YouTube's `si`, X's `s` and `t`,
 * Instagram's `igsh`), keeping what the page needs: YouTube's `v` and `t`, and `list` only on a playlist page.
 * `youtu.be` and `instagr.am` become the sites' own addresses. Unknown parameters stay.
 */
export function cleanLink(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return input;
  }
  const host = bareHost(url);
  if (host === "youtu.be") {
    const id = url.pathname.slice(1).split("/")[0] ?? "";
    if (/^[A-Za-z0-9_-]{11}$/.test(id)) {
      const watch = new URL(`https://www.youtube.com/watch?v=${id}`);
      for (const key of ["t", "start", "list"]) {
        const value = url.searchParams.get(key);
        if (value) watch.searchParams.set(key, value);
      }
      return cleanLink(watch.toString());
    }
  }
  if (host === "instagr.am") url.hostname = "www.instagram.com";
  const siteParams = SITE_TRACKING.find((site) => site.hosts.has(bareHost(url)))?.params;
  const youtubeWatch = YOUTUBE_HOSTS.has(bareHost(url)) && url.searchParams.has("v");
  for (const key of [...url.searchParams.keys()]) {
    const name = key.toLowerCase();
    const playlistOfWatch = youtubeWatch && (name === "list" || name === "index" || name === "start_radio");
    if (name.startsWith("utm_") || TRACKING.has(name) || siteParams?.has(name) || playlistOfWatch) url.searchParams.delete(key);
  }
  return url.toString();
}

function decodeEntities(text: string): string {
  return text.replace(/&amp;/gi, "&").replace(/&#x2F;/gi, "/").replace(/&#47;/g, "/").replace(/&quot;/gi, '"');
}

/** Where a page that redirects by HTML (as t.co does for browsers) sends to: its meta refresh or its `location.replace`. */
export function refreshTarget(html: string): string | undefined {
  const meta = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["']?\s*\d*\s*;\s*url=([^"'>\s]+)/i);
  const script = html.match(/location\.replace\(\s*["']([^"']+)["']\s*\)/i);
  const target = meta?.[1] ?? script?.[1]?.replace(/\\\//g, "/");
  return target && parsePublicUrl(decodeEntities(target)) ? decodeEntities(target) : undefined;
}

async function expand(link: string, fetchPage: PageFetcher): Promise<{ url: string; problem?: LinkProblem }> {
  const url = parsePublicUrl(link);
  if (!url) return { url: link, problem: "private" };
  if (!SHORTENERS.has(bareHost(url))) return { url: link };
  try {
    const page = await fetchPage(url.toString(), EXPAND_OPTIONS);
    const landed = new URL(page.url);
    if (!SHORTENERS.has(bareHost(landed))) return { url: landed.toString() };
    const target = refreshTarget(page.body.toString("utf8"));
    return target ? { url: target } : { url: link, problem: "unreachable" };
  } catch (error) {
    const reason = error instanceof FetchError ? error.reason : "failed";
    return { url: link, problem: reason === "private_address" || reason === "invalid_url" ? "private" : "unreachable" };
  }
}

/**
 * Follows a shared link to where it leads, through at most a few redirects of a known link shortener
 * (each hop with `safeFetch`'s checks), and cleans it. Never logs in, and never opens anything but public addresses.
 */
export async function resolveLink(shared: string, fetchPage: PageFetcher = safeFetch): Promise<ResolvedLink> {
  const expanded = await expand(shared, fetchPage);
  return { shared, url: expanded.problem ? shared : cleanLink(expanded.url), ...(expanded.problem ? { problem: expanded.problem } : {}) };
}

/** The shared text with each link replaced by where it leads, and the links found, in order. */
export async function resolveSharedText(text: string, fetchPage: PageFetcher = safeFetch): Promise<{ text: string; links: ResolvedLink[] }> {
  const resolved = await Promise.all(linksIn(text).map((link) => resolveLink(link, fetchPage)));
  const byShared = new Map(resolved.map((link) => [link.shared, link.url]));
  const replaced = text.replace(LINK, (match) => {
    const link = match.replace(CLOSING, "");
    return `${byShared.get(link) ?? link}${match.slice(link.length)}`;
  });
  const unique = resolved.filter((link, index) => resolved.findIndex((other) => other.url === link.url) === index);
  return { text: replaced, links: unique };
}
