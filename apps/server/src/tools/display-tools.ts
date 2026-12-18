import { distanceMeters, mapsDirectionsUrl, mapsSearchUrl, type PlaceCard, type ProductOption } from "@jarvis/contracts";
import type { MarketListing } from "../web/market-listings.js";
import { fail, ok } from "./envelope.js";
import { defineTool } from "./types.js";

const SOURCE = { provider: "display" };
/** A reading of where the owner is counts as the origin of a distance for this long. */
const ORIGIN_MAX_AGE_MS = 10 * 60_000;

export const showChart = defineTool({
  name: "show_chart",
  description:
    "Muestra un gráfico en el chat con datos que ya tenés (de otras herramientas o del dueño): barras, líneas, área, torta o progreso (valores en %). Cada serie lleva un valor por etiqueta; la torta usa una sola serie. No inventes datos.",
  async execute(ctx, input) {
    const mismatch = input.series.find((series) => series.values.length !== input.labels.length);
    if (mismatch) return fail("invalid_input", `La serie «${mismatch.name}» tiene ${mismatch.values.length} valores y hay ${input.labels.length} etiquetas.`);
    if (input.chart === "pie" && input.series.length > 1) return fail("invalid_input", "Una torta muestra una sola serie.");
    ctx.emitCard({ kind: "chart", ...input });
    return ok(SOURCE, [{ shown: "chart", title: input.title }], { note: "El gráfico ya está en la tarjeta del chat; no repitas los números salvo que te los pidan." });
  },
});

export const showTable = defineTool({
  name: "show_table",
  description: "Muestra una tabla en el chat (hasta 8 columnas y 50 filas, celdas de texto) con datos que ya tenés. Útil para comparar o listar con varios campos.",
  async execute(ctx, input) {
    const wide = input.rows.findIndex((row) => row.length > input.columns.length);
    if (wide >= 0) return fail("invalid_input", `La fila ${wide + 1} tiene más celdas que columnas.`);
    ctx.emitCard({ kind: "table", ...input });
    return ok(SOURCE, [{ shown: "table", title: input.title, rows: input.rows.length }], { note: "La tabla ya está en la tarjeta del chat; resumila en una frase." });
  },
});

export const showDocument = defineTool({
  name: "show_document",
  description:
    "Muestra en un panel aparte, para leer y copiar, un texto que el dueño te pidió para usar afuera: un mail, un mensaje largo, un guion, un discurso, una carta, un post, una descripción, un resumen para pegar. Pasá el texto completo y listo para pegar (Markdown permitido), sin saludos ni comentarios tuyos adentro. En el chat decí solo una frase corta, sin repetir el texto.",
  async execute(ctx, input) {
    ctx.emitCard({ kind: "document", ...input });
    return ok(SOURCE, [{ shown: "document", title: input.title, characters: input.text.length }], { note: "El texto ya está en un panel del chat con botón de copiar; no lo repitas en tu respuesta, decí una frase corta." });
  },
});

export const showPlace = defineTool({
  name: "show_place",
  description:
    "Muestra en el chat un lugar que encontraste o que dio el dueño: nombre, dirección y, si hay coordenadas, un mapa chico; con botones para abrirlo en Google Maps, ver cómo llegar, copiar la dirección y compartirlo. Pasá solo datos que trajo una fuente (WebSearch, web_read, el dueño): coordenadas y place id nunca inventados. Si leíste hace poco dónde está el dueño, la tarjeta dice a qué distancia queda. Un lugar por llamada.",
  async execute(ctx, input) {
    if ((input.lat === undefined) !== (input.lng === undefined)) return fail("invalid_input", "Pasá lat y lng juntas, o ninguna.");
    if (input.lat === undefined && !input.address && !input.name) return fail("invalid_input", "Falta el lugar: pasá la dirección, el nombre o las coordenadas.");
    const card: PlaceCard = {
      kind: "place",
      ...(input.name ? { name: input.name } : {}),
      ...(input.address ? { address: input.address } : {}),
      ...(input.lat !== undefined && input.lng !== undefined ? { lat: input.lat, lng: input.lng } : {}),
      ...(input.placeId ? { placeId: input.placeId } : {}),
      source: input.source ?? "search",
    };
    const origin = ctx.services.phone?.recentPlace(ORIGIN_MAX_AGE_MS);
    if (origin && card.lat !== undefined && card.lng !== undefined) card.distanceMeters = Math.round(distanceMeters(origin, { lat: card.lat, lng: card.lng }));
    ctx.emitCard(card);
    const shown = { shown: "place", name: card.name ?? null, distanceMeters: card.distanceMeters ?? null, mapsUrl: mapsSearchUrl(card), directionsUrl: mapsDirectionsUrl(card) };
    return ok(SOURCE, [shown], { note: "El lugar ya está en una tarjeta del chat con el mapa y los links de Google Maps; no repitas la dirección completa, decí una frase corta." });
  },
});

function productOption(listing: MarketListing, reason: string | undefined): ProductOption {
  return {
    title: listing.title,
    url: listing.url,
    ...(listing.image ? { image: listing.image } : {}),
    ...(listing.price !== undefined ? { price: listing.price } : {}),
    ...(listing.currency ? { currency: listing.currency } : {}),
    ...(listing.condition ? { condition: listing.condition } : {}),
    ...(listing.variant ? { variant: listing.variant } : {}),
    ...(listing.seller ? { seller: listing.seller } : {}),
    ...(listing.shipping ? { shipping: listing.shipping } : {}),
    ...(listing.installments ? { installments: listing.installments } : {}),
    verified: listing.verified,
    checkedAt: listing.checkedAt,
    ...(reason ? { reason } : {}),
  };
}

export const showProducts = defineTool({
  name: "show_products",
  description:
    "Muestra en el chat de 1 a 4 publicaciones de Mercado Libre lado a lado para comparar y abrir: foto, precio, condición, variante, vendedor, envío, cuotas y si se verificó en la publicación o es según el listado. Pasá los url tal como vinieron en web_read (búsqueda o publicación) y un motivo corto para cada una; los datos salen de lo que se leyó, nunca de vos. Mostrá 2 a 4 opciones bien elegidas, no todo el listado.",
  async execute(ctx, input) {
    const shelf = ctx.services.web?.market;
    if (!shelf) return fail("disabled", "La lectura de Mercado Libre no está configurada en el servidor.");
    const options: ProductOption[] = [];
    for (const item of input.items) {
      const listing = shelf.find(item.url);
      if (!listing) return fail("invalid_input", `No leí ${item.url} en esta charla: abrila o buscala con web_read primero.`);
      if (listing.availability !== "available" && listing.availability !== "unknown") return fail("invalid_input", `«${listing.title}» no está disponible (pausada, finalizada o sin stock): elegí otra.`);
      if (listing.catalog) return fail("invalid_input", `«${listing.title}» es una página de catálogo sin vendedor fijo: abrila con web_read para fijar la publicación.`);
      if (options.some((option) => option.url === listing.url)) continue;
      options.push(productOption(listing, item.reason));
    }
    ctx.emitCard({ kind: "product", source: "mercadolibre", ...(input.title ? { title: input.title } : {}), options });
    const unverified = options.filter((option) => !option.verified).length;
    return ok(SOURCE, [{ shown: "product", options: options.length, unverified }], {
      note: `La comparación ya está en una tarjeta del chat con fotos, precios y links: no repitas cada dato, decí en una frase cuál recomendás y por qué.${unverified ? ` ${unverified} no se verificaron en su publicación: aclaralo.` : ""}`,
    });
  },
});

export const displayTools = [showChart, showTable, showDocument, showPlace, showProducts];
