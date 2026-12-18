import type { ProductCondition } from "@jarvis/contracts";
import { z } from "zod";
import { decodeEntities } from "./html-reader.js";
import { marketPage } from "./market.js";
import { parsePublicUrl } from "./safe-fetch.js";

export type Availability = "available" | "paused" | "finished" | "out_of_stock" | "unknown";

/**
 * One Mercado Libre publication as JARVIS read it. `verified` is true only when its own page was read
 * at `checkedAt`; otherwise the fields are what the search listing showed. `catalog` marks a catalog
 * page that names no seller's publication. Shipping and installments only appear when the page said so.
 */
export interface MarketListing {
  id: string;
  title: string;
  url: string;
  catalog: boolean;
  price?: number;
  currency?: "ARS" | "USD";
  condition?: ProductCondition;
  image?: string;
  seller?: string;
  shipping?: string;
  installments?: string;
  variant?: string;
  availability: Availability;
  verified: boolean;
  checkedAt: string;
}

const Text = (max: number) => z.string().trim().max(max);

/** A publication as a page shows it, before JARVIS reads it into a listing: what the iPhone sends and the HTML parsers produce. */
export const RawListing = z.object({
  url: Text(600),
  title: Text(300),
  price: z.union([Text(40), z.number().nonnegative()]).optional(),
  currency: Text(10).optional(),
  image: Text(600).optional(),
  seller: Text(200).optional(),
  shipping: Text(200).optional(),
  installments: Text(200).optional(),
  condition: Text(80).optional(),
  status: Text(300).optional(),
  variant: z.record(Text(40), Text(80)).optional(),
  itemId: Text(20).optional(),
});
export type RawListing = z.infer<typeof RawListing>;

const IMAGE_HOST = "http2.mlstatic.com";
const MAX_CARD_HTML = 20_000;
const MAX_CARDS = 60;
const MAX_VARIANTS = 6;

function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^<>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Reads «150.000», «1.234,56» (how Argentine pages write prices) and «150000.5» (schema.org). */
function priceOf(value: string | number | undefined): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const digits = value?.match(/\d[\d.,]*/)?.[0];
  if (!digits) return undefined;
  const plain = digits.includes(",") ? digits.replace(/\./g, "").replace(",", ".") : /^\d{1,3}(\.\d{3})+$/.test(digits) ? digits.replace(/\./g, "") : digits;
  const parsed = Number(plain.replace(/\.$/, ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function currencyOf(value: string | undefined): "ARS" | "USD" | undefined {
  if (!value) return undefined;
  if (/US\$|U\$S|USD|d[oó]lar/i.test(value)) return "USD";
  if (/\$|ARS|peso/i.test(value)) return "ARS";
  return undefined;
}

function conditionOf(value: string | undefined): ProductCondition | undefined {
  if (!value) return undefined;
  if (/reacondicionad|refurbished/i.test(value)) return "refurbished";
  if (/usad|used/i.test(value)) return "used";
  if (/nuev|new/i.test(value)) return "new";
  return undefined;
}

/** Reads availability from words a page shows or from schema.org values. */
export function availabilityOf(value: string | undefined): Availability {
  if (!value) return "unknown";
  if (/pausad/i.test(value)) return "paused";
  if (/finaliz|ya no est[aá] disponible|no est[aá] disponible|discontinued/i.test(value)) return "finished";
  if (/sin stock|agotad|out ?of ?stock|sold ?out/i.test(value)) return "out_of_stock";
  if (/in ?stock|disponible|stock/i.test(value)) return "available";
  return "unknown";
}

function imageOf(value: string | undefined): string | undefined {
  const url = value ? parsePublicUrl(value) : undefined;
  return url && url.protocol === "https:" && url.hostname === IMAGE_HOST ? url.href : undefined;
}

function sellerOf(value: string | undefined): string | undefined {
  const seller = value?.replace(/^(vendido\s+por|por)\s+/i, "").trim();
  return seller ? seller.slice(0, 120) : undefined;
}

function variantOf(variant: Record<string, string> | undefined): string | undefined {
  const parts = Object.entries(variant ?? {}).slice(0, MAX_VARIANTS).map(([name, value]) => `${name}: ${value}`);
  return parts.length ? parts.join(" · ").slice(0, 160) : undefined;
}

/** The publication's own link: the seller's offer on a catalog page when the item id is known, never a tracking link. */
export function listingUrl(href: string, itemId?: string): string | undefined {
  const parsed = parsePublicUrl(href);
  const canonical = parsed ? marketPage(parsed, {}) : undefined;
  if (!canonical || !itemId || !/^MLA\d{5,15}$/.test(itemId)) return canonical;
  const page = new URL(canonical);
  if (!page.pathname.startsWith("/p/") || page.searchParams.has("pdp_filters")) return canonical;
  page.searchParams.set("pdp_filters", `item_id:${itemId}`);
  return marketPage(page, {}) ?? canonical;
}

function idOf(url: string): { id: string; catalog: boolean } {
  const parsed = new URL(url);
  const offer = parsed.searchParams.get("pdp_filters")?.match(/MLA\d+/)?.[0];
  const article = parsed.pathname.match(/^\/MLA-(\d+)-/)?.[1];
  const product = parsed.pathname.match(/\/p\/(MLA\d+)/)?.[1];
  const variation = parsed.searchParams.get("variation");
  const id = offer ?? (article ? `MLA${article}` : product ?? url);
  return { id: variation ? `${id}/${variation}` : id, catalog: !offer && !article };
}

/** Turns what a page showed into a listing; undefined when it has no usable Mercado Libre link or title. */
export function readListing(raw: RawListing, read: { verified: boolean; checkedAt: string }): MarketListing | undefined {
  const url = listingUrl(raw.url, raw.itemId);
  const title = raw.title.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!url || !title) return undefined;
  const price = priceOf(raw.price);
  const currency = currencyOf(raw.currency);
  const condition = conditionOf(raw.condition);
  const image = imageOf(raw.image);
  const seller = sellerOf(raw.seller);
  const shipping = raw.shipping && /env[ií]o gratis|llega gratis/i.test(raw.shipping) ? "Envío gratis" : undefined;
  const installments = raw.installments && /cuota/i.test(raw.installments) ? raw.installments.replace(/\s+/g, " ").slice(0, 120) : undefined;
  const variant = variantOf(raw.variant);
  return {
    ...idOf(url),
    title,
    url,
    ...(price !== undefined ? { price } : {}),
    ...(currency ? { currency } : {}),
    ...(condition ? { condition } : {}),
    ...(image ? { image } : {}),
    ...(seller ? { seller } : {}),
    ...(shipping ? { shipping } : {}),
    ...(installments ? { installments } : {}),
    ...(variant ? { variant } : {}),
    availability: availabilityOf(raw.status),
    verified: read.verified,
    checkedAt: read.checkedAt,
  };
}

function classed(className: string): string {
  return `class="(?:[^"]*\\s)?${className}(?:\\s[^"]*)?"`;
}

function inner(html: string, className: string): string | undefined {
  return html.match(new RegExp(`<([a-z0-9]+)\\b[^<>]*${classed(className)}[^<>]*>([\\s\\S]*?)</\\1>`, "i"))?.[2];
}

function attribute(tag: string, name: string): string | undefined {
  const value = tag.match(new RegExp(`\\b${name}="([^"]*)"`, "i"))?.[1];
  return value === undefined ? undefined : decodeEntities(value);
}

function cardStarts(html: string, className: string): number[] {
  return [...html.matchAll(new RegExp(`<(?:li|div)\\b[^<>]*${classed(className)}`, "gi"))].slice(0, MAX_CARDS).map((match) => match.index);
}

function cardSegments(html: string): string[] {
  const items = cardStarts(html, "ui-search-layout__item");
  const starts = items.length ? items : cardStarts(html, "poly-card");
  return starts.map((start, index) => html.slice(start, Math.min(starts[index + 1] ?? html.length, start + MAX_CARD_HTML)));
}

function cardOf(card: string): RawListing | undefined {
  const anchors = [...card.matchAll(/<a\b[^<>]*>/gi)].map((match) => match[0]);
  const titled = anchors.find((tag) => /poly-component__title|ui-search-link|ui-search-item__group__element/.test(tag));
  const href = [titled, ...anchors].map((tag) => (tag ? attribute(tag, "href") : undefined)).find((value) => value && listingUrl(value));
  if (!href) return undefined;
  const title = textOf(inner(card, "poly-component__title") ?? inner(card, "ui-search-item__title") ?? "");
  const current = (inner(card, "poly-price__current") ?? card).replace(/<s\b[\s\S]*?<\/s>/gi, " ");
  const fraction = current.match(/andes-money-amount__fraction[^<>]*>([\d.]+)</)?.[1];
  const cents = current.match(/andes-money-amount__cents[^<>]*>(\d{1,2})</)?.[1];
  const symbol = current.match(/andes-money-amount__currency-symbol[^<>]*>([^<]+)</)?.[1];
  const image = [...card.matchAll(/<img\b[^<>]*>/gi)].map((match) => attribute(match[0], "data-src") ?? attribute(match[0], "src")).find((src) => imageOf(src));
  const text = textOf(card);
  const seller = textOf(inner(card, "poly-component__seller") ?? "");
  const installments = textOf(inner(card, "poly-price__installments") ?? "");
  const condition = text.match(/\b(usado|reacondicionado)\b/i)?.[0];
  const status = text.match(/publicaci[oó]n pausada|pausada|sin stock|agotad[oa]|finalizada/i)?.[0];
  const raw = {
    url: href,
    title,
    ...(fraction ? { price: cents ? `${fraction},${cents}` : fraction } : {}),
    ...(symbol ? { currency: textOf(symbol) } : {}),
    ...(image ? { image } : {}),
    ...(seller ? { seller } : {}),
    ...(/env[ií]o gratis|llega gratis/i.test(text) ? { shipping: "Envío gratis" } : {}),
    ...(installments ? { installments } : {}),
    ...(condition ? { condition } : {}),
    ...(status ? { status } : {}),
  };
  const parsed = RawListing.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** The publications a search page shows, from its cards. */
export function searchListings(html: string): RawListing[] {
  return cardSegments(html).flatMap((card) => cardOf(card) ?? []);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

function textField(value: unknown, key: string): string | undefined {
  const found = field(value, key);
  if (typeof found === "string") return found;
  if (typeof found === "number") return String(found);
  return undefined;
}

function isProduct(block: unknown): boolean {
  return asArray(field(block, "@type")).some((type) => type === "Product");
}

/** A publication from a page's schema.org Product, the most reliable data a product page has. */
function structuredListing(blocks: unknown[], pageUrl: string): RawListing | undefined {
  const product = blocks.flatMap((block) => [block, ...asArray(field(block, "@graph"))]).find(isProduct);
  if (!product) return undefined;
  const offer = asArray(field(product, "offers")).flatMap((item) => [item, ...asArray(field(item, "offers"))]).find((item) => textField(item, "price") !== undefined);
  const image = asArray(field(product, "image")).find((item): item is string => typeof item === "string");
  const raw = {
    url: textField(offer, "url") ?? pageUrl,
    title: textField(product, "name") ?? "",
    ...(textField(offer, "price") ? { price: textField(offer, "price") } : {}),
    ...(textField(offer, "priceCurrency") ? { currency: textField(offer, "priceCurrency") } : {}),
    ...(image ? { image } : {}),
    ...(textField(field(offer, "seller"), "name") ? { seller: textField(field(offer, "seller"), "name") } : {}),
    ...(textField(offer, "itemCondition") ? { condition: textField(offer, "itemCondition") } : {}),
    ...(textField(offer, "availability") ? { status: textField(offer, "availability") } : {}),
  };
  const parsed = RawListing.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** The price a product page shows in its buy box, leaving out the crossed-out previous one. */
function shownPrice(html: string): { price?: string; currency?: string } {
  const at = html.search(/class="[^"]*\bui-pdp-price\b/);
  if (at < 0) return {};
  const box = html.slice(at, at + 4000).replace(/<s\b[\s\S]*?<\/s>/gi, " ");
  const fraction = box.match(/andes-money-amount__fraction[^<>]*>([\d.]+)</)?.[1];
  const symbol = box.match(/andes-money-amount__currency-symbol[^<>]*>([^<]+)</)?.[1];
  return { ...(fraction ? { price: fraction } : {}), ...(symbol ? { currency: textOf(symbol) } : {}) };
}

function variantsOf(html: string): Record<string, string> | undefined {
  const variant: Record<string, string> = {};
  for (const match of html.matchAll(/ui-pdp-variations__label[^<>]*>([\s\S]{0,300}?)<\/(?:p|span|div)>/gi)) {
    const [name, value] = textOf(match[1] ?? "").split(/:\s*/, 2);
    if (name && value && Object.keys(variant).length < MAX_VARIANTS) variant[name.slice(0, 40)] = value.slice(0, 80);
  }
  return Object.keys(variant).length ? variant : undefined;
}

/**
 * A product page read on the server: the schema.org Product when there is one, completed with what
 * the page itself says about its availability, variant, seller, installments and shipping.
 */
export function productListing(html: string, pageText: string, structured: unknown[], pageUrl: string): RawListing | undefined {
  const base = structuredListing(structured, pageUrl);
  const title = textOf(inner(html, "ui-pdp-title") ?? "") || base?.title;
  if (!title) return undefined;
  const message = [inner(html, "ui-pdp-message"), inner(html, "ui-pdp-stock-information"), inner(html, "andes-message__text")].map((part) => textOf(part ?? "")).join(" ");
  const status = availabilityOf(message) !== "unknown" ? message : base?.status;
  const shown = shownPrice(html);
  const price = base?.price ?? html.match(/<meta\b[^<>]*itemprop="price"[^<>]*content="([\d.]+)"/i)?.[1] ?? shown.price;
  const currency = base?.currency ?? html.match(/<meta\b[^<>]*itemprop="priceCurrency"[^<>]*content="([A-Z]{3})"/i)?.[1] ?? shown.currency;
  const itemId = html.match(/name="item_id"[^<>]*value="(MLA\d{5,15})"/)?.[1] ?? html.match(/"item_id":"(MLA\d{5,15})"/)?.[1];
  const seller = base?.seller ?? pageText.match(/Vendido por\s+([^\n.]{2,60})/i)?.[1];
  const installments = pageText.match(/(?:mismo precio en\s+)?\d{1,2}\s+cuotas?(?:\s+sin inter[eé]s)?(?:\s+de\s+(?:US)?\$\s?[\d.,]+)?/i)?.[0];
  const condition = base?.condition ?? textOf(inner(html, "ui-pdp-subtitle") ?? inner(html, "ui-pdp-header__subtitle") ?? "");
  const variant = variantsOf(html);
  const raw = {
    url: pageUrl,
    title,
    ...(price !== undefined ? { price } : {}),
    ...(currency ? { currency } : {}),
    ...(base?.image ? { image: base.image } : {}),
    ...(seller ? { seller } : {}),
    ...(/env[ií]o gratis|llega gratis/i.test(pageText) ? { shipping: "Envío gratis" } : {}),
    ...(installments ? { installments } : {}),
    ...(condition ? { condition } : {}),
    ...(status ? { status } : {}),
    ...(variant ? { variant } : {}),
    ...(itemId ? { itemId } : {}),
  };
  const parsed = RawListing.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export interface ShortlistFilters {
  maxPesos?: number;
  condition?: "new" | "used";
}

export interface Shortlist {
  listings: MarketListing[];
  excluded: { unavailable: number; overBudget: number; condition: number; repeated: number };
}

function wrongCondition(listing: MarketListing, wanted: ShortlistFilters["condition"]): boolean {
  if (wanted === "used") return listing.condition !== "used";
  if (wanted === "new") return listing.condition === "used" || listing.condition === "refurbished";
  return false;
}

/** Drops repeated publications, the paused or finished ones, and those over budget or in another condition, keeping the page's order. */
export function shortlist(listings: MarketListing[], filters: ShortlistFilters): Shortlist {
  const excluded = { unavailable: 0, overBudget: 0, condition: 0, repeated: 0 };
  const seen = new Set<string>();
  const kept: MarketListing[] = [];
  for (const listing of listings) {
    if (seen.has(listing.id)) excluded.repeated++;
    else if (listing.availability !== "available" && listing.availability !== "unknown") excluded.unavailable++;
    else if (filters.maxPesos !== undefined && listing.price !== undefined && listing.currency !== "USD" && listing.price > filters.maxPesos) excluded.overBudget++;
    else if (wrongCondition(listing, filters.condition)) excluded.condition++;
    else kept.push(listing);
    seen.add(listing.id);
  }
  return { listings: kept, excluded };
}

const SHELF_SIZE = 200;
const SHELF_TTL_MS = 60 * 60_000;

/** The publications JARVIS read lately, by link, so a comparison card shows what was read and nothing the model wrote. */
export class MarketShelf {
  private readonly listings = new Map<string, { at: number; listing: MarketListing }>();

  constructor(private readonly now: () => number = Date.now) {}

  keep(listings: MarketListing[]): void {
    for (const listing of listings) {
      this.listings.delete(listing.url);
      this.listings.set(listing.url, { at: this.now(), listing });
    }
    while (this.listings.size > SHELF_SIZE) this.listings.delete(this.listings.keys().next().value as string);
  }

  /** The latest read of a publication by its link, in any form `marketPage` accepts. */
  find(url: string): MarketListing | undefined {
    const parsed = parsePublicUrl(url);
    const canonical = parsed ? marketPage(parsed, {}) : undefined;
    const kept = canonical ? this.listings.get(canonical) : undefined;
    return kept && this.now() - kept.at <= SHELF_TTL_MS ? kept.listing : undefined;
  }
}
