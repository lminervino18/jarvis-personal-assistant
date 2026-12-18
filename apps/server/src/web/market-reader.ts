import { z } from "zod";
import type { PhoneActions } from "../phone/phone-actions.js";
import type { WebServices } from "../tools/web-tools.js";
import { decodeHtml, readHtml, type BlockReason } from "./html-reader.js";
import { RawListing, productListing, readListing, searchListings, type MarketListing } from "./market-listings.js";
import { marketPage } from "./market.js";
import { FetchError, parsePublicUrl, type FetchedPage, type FetchFailure } from "./safe-fetch.js";

const PHONE_WAIT_MS = 8_500;
const SERVER_TIMEOUT_MS = 5_000;
const MAX_PAGE_BYTES = 3_000_000;
const TEXT_PARTS = 24;
const JSON_PARTS = 48;
const PART_CHARS = 500;
const SEARCH_HOST = "listado.mercadolibre.com.ar";
const WALL_HOST = "www.mercadolibre.com.ar";

export type MarketVia = "iphone" | "server";

/**
 * What reading a Mercado Libre page gave: the publications of a search, one publication, only its
 * text (iPhone app versions that send no structured data), or why it could not be trusted or read.
 */
export type MarketOutcome =
  | { kind: "listings"; via: MarketVia; url: string; listings: MarketListing[]; text: string }
  | { kind: "product"; via: MarketVia; url: string; listing?: MarketListing; text: string }
  | { kind: "text"; via: "iphone"; url: string; text: string }
  | { kind: "refused"; reason: "offer_changed" | "login" | "not_a_page" }
  | { kind: "blocked"; reason: BlockReason }
  | { kind: "unreachable"; reason: FetchFailure };

export interface MarketDeps {
  web: WebServices;
  phone?: Pick<PhoneActions, "run">;
  now(): Date;
}

const PhonePage = z.union([
  z.object({ page: z.literal("listing"), items: z.array(z.unknown()).max(40) }),
  z.object({ page: z.literal("product"), item: z.unknown() }),
]);

function joined(result: Record<string, string | number | boolean>, prefix: string, parts: number): string {
  return Array.from({ length: parts }, (_, index) => String(result[`${prefix}${index}`] ?? "").slice(0, PART_CHARS)).join("");
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function listingsOf(items: unknown[], read: { verified: boolean; checkedAt: string }): MarketListing[] {
  return items.flatMap((item) => {
    const raw = RawListing.safeParse(item);
    return raw.success ? readListing(raw.data, read) ?? [] : [];
  });
}

function fromPhone(url: string, result: Record<string, string | number | boolean>, checkedAt: string): MarketOutcome {
  const text = joined(result, "part", TEXT_PARTS);
  const page = PhonePage.safeParse(parsedJson(joined(result, "json", JSON_PARTS)));
  if (!page.success) return { kind: "text", via: "iphone", url, text };
  if (page.data.page === "listing") return { kind: "listings", via: "iphone", url, listings: listingsOf(page.data.items, { verified: false, checkedAt }), text };
  const [listing] = listingsOf([page.data.item], { verified: true, checkedAt });
  return { kind: "product", via: "iphone", url, ...(listing ? { listing } : {}), text };
}

function wallOf(page: URL): "bot_protection" | "login" | undefined {
  if (page.hostname !== WALL_HOST) return undefined;
  if (page.pathname.startsWith("/gz/account-verification")) return "bot_protection";
  if (page.pathname.includes("/lgz/login")) return "login";
  return undefined;
}

async function readOnPhone(deps: MarketDeps, url: string, scroll: number): Promise<MarketOutcome | undefined> {
  if (!deps.phone || url.length > PART_CHARS) return undefined;
  const visit = await deps.phone.run("market_read", { url, scroll }, { waitMs: PHONE_WAIT_MS });
  if (visit.state === "failed" && visit.error === "offer_changed") return { kind: "refused", reason: "offer_changed" };
  if (visit.state === "failed" && visit.error === "login") return { kind: "refused", reason: "login" };
  if (visit.state !== "done") return undefined;
  const final = parsePublicUrl(String(visit.result.page ?? ""));
  const wall = final && wallOf(final);
  if (wall === "login") return { kind: "refused", reason: "login" };
  if (wall) return { kind: "blocked", reason: wall };
  if (!final || marketPage(final, {}) !== url) return { kind: "refused", reason: "offer_changed" };
  const outcome = fromPhone(url, visit.result, deps.now().toISOString());
  return outcome.kind !== "text" || outcome.text.trim() ? outcome : undefined;
}

async function readOnServer(deps: MarketDeps, url: string): Promise<MarketOutcome> {
  let page: FetchedPage;
  try {
    page = await deps.web.fetchFile(url, { timeoutMs: SERVER_TIMEOUT_MS, maxBytes: MAX_PAGE_BYTES, accept: "text/html,application/xhtml+xml", allowTruncated: true });
  } catch (error) {
    if (error instanceof FetchError) return { kind: "unreachable", reason: error.reason };
    throw error;
  }
  const final = parsePublicUrl(page.url);
  const wall = final && wallOf(final);
  if (wall === "login") return { kind: "refused", reason: "login" };
  if (wall) return { kind: "blocked", reason: wall };
  if (!final || marketPage(final, {}) !== url) return { kind: "refused", reason: "offer_changed" };
  if (!page.contentType.includes("html")) return { kind: "refused", reason: "not_a_page" };
  const html = decodeHtml(page.body, page.contentType);
  const read = readHtml(html, page.url, page.status, page.headers);
  if (read.blocked === "login") return { kind: "refused", reason: "login" };
  if (read.blocked) return { kind: "blocked", reason: read.blocked };
  const checkedAt = deps.now().toISOString();
  if (final.hostname === SEARCH_HOST) return { kind: "listings", via: "server", url, listings: listingsOf(searchListings(html), { verified: false, checkedAt }), text: read.text };
  const raw = productListing(html, read.text, read.structuredData, url);
  const listing = raw ? readListing(raw, { verified: true, checkedAt }) : undefined;
  return { kind: "product", via: "server", url, ...(listing ? { listing } : {}), text: read.text };
}

/**
 * Reads a canonical Mercado Libre link (`marketPage`): on the owner's iPhone when its app is awake,
 * which sees what a person sees, and otherwise from the server. Nothing goes to an external browser.
 */
export async function readMarket(deps: MarketDeps, url: string, scroll = 0): Promise<MarketOutcome> {
  return (await readOnPhone(deps, url, scroll)) ?? readOnServer(deps, url);
}

/**
 * Opens the first `count` publications one by one until `deadlineMs` passes or Mercado Libre stops
 * answering, and returns the list with what their own pages say now; those it could not open stay as
 * the search showed them.
 */
export async function verifyListings(deps: MarketDeps, listings: MarketListing[], count: number, deadlineMs: number): Promise<MarketListing[]> {
  const until = Date.now() + deadlineMs;
  const verified = [...listings];
  for (let index = 0; index < Math.min(count, listings.length) && Date.now() < until; index++) {
    const listing = listings[index] as MarketListing;
    const outcome = await readMarket(deps, listing.url);
    if (outcome.kind === "blocked" || outcome.kind === "unreachable") break;
    if (outcome.kind !== "product" || !outcome.listing) continue;
    verified[index] = { ...outcome.listing, ...(outcome.listing.image || !listing.image ? {} : { image: listing.image }) };
  }
  return verified;
}
