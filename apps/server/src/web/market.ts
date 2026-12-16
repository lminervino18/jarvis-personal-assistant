const listing = "listado.mercadolibre.com.ar";
const product = "www.mercadolibre.com.ar";
const item = "articulo.mercadolibre.com.ar";

export function marketPage(url: URL, input: { mercadoLibre?: string; maxPesos?: number; cheapestFirst?: boolean }): string | undefined {
  if (url.protocol !== "https:" || url.port || url.username || url.password) return;
  if (input.mercadoLibre) {
    if (url.hostname !== listing) return;
    const slug = input.mercadoLibre.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!slug) return;
    return "https://" + listing + "/" + slug + (input.cheapestFirst ? "_OrderId_PRICE" : "") + (input.maxPesos ? "_PriceRange_0-" + input.maxPesos : "");
  }
  if (input.maxPesos || input.cheapestFirst) return;
  if (url.hostname === listing && /^\/[a-z0-9-]+(?:_OrderId_PRICE)?(?:_Desde_\d{1,6})?(?:_PriceRange_0-\d{1,10})?$/.test(url.pathname)) {
    if (url.search) return;
    return url.origin + url.pathname;
  }
  const id = url.hostname === product ? url.pathname.match(/^\/(?:[a-zA-Z0-9-]+\/)?p\/(MLA\d{5,15})\/?$/)?.[1] : undefined;
  const article = url.hostname === item && /^\/MLA-\d{5,15}-[a-zA-Z0-9-]+-_JM$/.test(url.pathname);
  if (!id && !article) return;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const offers = new Set<string>();
  const variants = new Set<string>();
  for (const params of [url.searchParams, fragment]) {
    for (const [key, value] of params) {
      if (key === "pdp_filters") {
        const parts = value.split("|").filter(Boolean);
        if (!parts.length || !parts.every((part) => /^item_id:MLA\d{5,15}$/.test(part))) return;
        for (const part of parts) offers.add(part.slice(8));
      } else if (["wid", "item_id"].includes(key) && /^MLA\d{5,15}$/.test(value)) offers.add(value);
      else if (key === "variation" && /^\d{1,20}$/.test(value)) variants.add(value);
      else if (/^(pdp_filters|wid|item_id|variation|variant|attributes|seller|quantity|sku)/i.test(key)) return;
    }
  }
  if (offers.size > 1 || variants.size > 1) return;
  const offer = [...offers][0];
  const variant = [...variants][0];
  if (offer && article && !url.pathname.startsWith("/MLA-" + offer.slice(3) + "-")) return;
  const result = new URL(id ? "/p/" + id : url.pathname, url.origin);
  if (offer && id) result.searchParams.set("pdp_filters", "item_id:" + offer);
  if (variant) result.searchParams.set("variation", variant);
  return result.href;
}
