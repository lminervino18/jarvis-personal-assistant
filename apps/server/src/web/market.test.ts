import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readHtml } from "./html-reader.js";
import { MarketShelf, availabilityOf, listingUrl, productListing, readListing, searchListings, shortlist, type MarketListing } from "./market-listings.js";

const fixture = (name: string) => readFileSync(new URL(`../../fixtures/synthetic/market/${name}`, import.meta.url), "utf8");
const read = { verified: false, checkedAt: "2026-12-18T15:00:00.000Z" };
const UNO = "https://www.mercadolibre.com.ar/p/MLA90000001?pdp_filters=item_id%3AMLA1000000001";

function listings(html: string): MarketListing[] {
  return searchListings(html).flatMap((raw) => readListing(raw, read) ?? []);
}

describe("Mercado Libre listings", () => {
  it("reads each card of a search: its own publication link, price, image, seller and what it confirms", () => {
    const found = listings(fixture("search.html"));
    expect(found.map((listing) => listing.url)).toEqual([
      UNO,
      "https://articulo.mercadolibre.com.ar/MLA-1000000002-auriculares-sinteticos-dos-_JM",
      UNO,
      "https://articulo.mercadolibre.com.ar/MLA-1000000003-auriculares-sinteticos-tres-_JM",
      "https://articulo.mercadolibre.com.ar/MLA-1000000004-auriculares-sinteticos-cuatro-_JM",
      "https://articulo.mercadolibre.com.ar/MLA-1000000005-auriculares-sinteticos-cinco-_JM",
    ]);
    expect(found[0]).toEqual({
      id: "MLA1000000001",
      catalog: false,
      title: "Auriculares Sintéticos Uno Bluetooth Negro",
      url: UNO,
      price: 38999.5,
      currency: "ARS",
      image: "https://http2.mlstatic.com/D_Q_NP_900001-MLA0000000001_012026-E.webp",
      seller: "Tienda Ficticia",
      shipping: "Envío gratis",
      installments: "Mismo precio en 6 cuotas de $ 6.500",
      availability: "unknown",
      verified: false,
      checkedAt: "2026-12-18T15:00:00.000Z",
    });
    expect(found[1]).toMatchObject({ condition: "used", price: 12000 });
    expect(found[1]?.shipping).toBeUndefined();
    expect(found[3]?.availability).toBe("paused");
    expect(found[5]).toMatchObject({ price: 40, currency: "USD" });
  });

  it("keeps one of each publication and drops paused ones, those over budget and those in another condition", () => {
    const { listings: kept, excluded } = shortlist(listings(fixture("search.html")), { maxPesos: 100_000, condition: "new" });
    expect(kept.map((listing) => listing.id)).toEqual(["MLA1000000001", "MLA1000000005"]);
    expect(excluded).toEqual({ unavailable: 1, overBudget: 1, condition: 1, repeated: 1 });
    expect(shortlist(listings(fixture("search.html")), { condition: "used" }).listings.map((listing) => listing.id)).toEqual(["MLA1000000002"]);
  });

  it("reads a publication from its schema.org Product and what the page says about it", () => {
    const html = fixture("product.html");
    const page = readHtml(html, UNO);
    const raw = productListing(html, page.text, page.structuredData, UNO);
    expect(raw && readListing(raw, { verified: true, checkedAt: read.checkedAt })).toMatchObject({
      id: "MLA1000000001",
      url: UNO,
      title: "Auriculares Sintéticos Uno Bluetooth Negro",
      price: 37999,
      seller: "TIENDA FICTICIA",
      currency: "ARS",
      condition: "new",
      availability: "available",
      variant: "Color: Negro",
      shipping: "Envío gratis",
      installments: expect.stringContaining("6 cuotas"),
      image: "https://http2.mlstatic.com/D_NQ_NP_900001-MLA0000000001_012026-O.webp",
      verified: true,
    });
  });

  it("notices a paused publication and fixes the seller's offer on a catalog page", () => {
    const html = fixture("paused.html");
    const page = readHtml(html, "https://articulo.mercadolibre.com.ar/MLA-1000000004-auriculares-sinteticos-cuatro-_JM");
    const raw = productListing(html, page.text, page.structuredData, "https://articulo.mercadolibre.com.ar/MLA-1000000004-auriculares-sinteticos-cuatro-_JM");
    expect(raw && readListing(raw, read)).toMatchObject({ availability: "paused", price: 99000 });
    expect(listingUrl("https://www.mercadolibre.com.ar/p/MLA90000001", "MLA1000000001")).toBe(UNO);
    expect(listingUrl("https://www.mercadolibre.com.ar/p/MLA90000001")).toBe("https://www.mercadolibre.com.ar/p/MLA90000001");
    expect(readListing({ url: "https://www.mercadolibre.com.ar/p/MLA90000001", title: "Catálogo" }, read)).toMatchObject({ catalog: true, id: "MLA90000001" });
    expect(readListing({ url: "https://evil.example.com/MLA-1", title: "Otra" }, read)).toBeUndefined();
    expect(readListing({ url: UNO, title: "Uno", image: "https://evil.example.com/x.jpg" }, read)?.image).toBeUndefined();
  });

  it("reads availability from words and schema.org values", () => {
    expect(["https://schema.org/InStock", "Publicación pausada", "Publicación finalizada", "Sin stock", "https://schema.org/OutOfStock", "algo"].map(availabilityOf)).toEqual([
      "available", "paused", "finished", "out_of_stock", "out_of_stock", "unknown",
    ]);
  });

  it("finds a publication read in the last hour by any form of its link", () => {
    let now = 0;
    const shelf = new MarketShelf(() => now);
    const [first] = listings(fixture("search.html"));
    shelf.keep(first ? [first] : []);
    expect(shelf.find("https://www.mercadolibre.com.ar/auriculares-sinteticos-uno/p/MLA90000001#wid=MLA1000000001")?.title).toBe("Auriculares Sintéticos Uno Bluetooth Negro");
    now = 61 * 60_000;
    expect(shelf.find(UNO)).toBeUndefined();
  });
});
