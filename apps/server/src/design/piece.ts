import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { brandFonts, brandPalette, NEUTRAL_HEX, type DesignBrand } from "./brand.js";
import { FONT_FILES, FONT_NAMES, fontsDir, isFontFamily } from "./assets.js";
import { expandDevices } from "./devices.js";

export const FORMATS = {
  "post-4x5": { width: 1080, height: 1350 },
  cuadrado: { width: 1080, height: 1080 },
  historia: { width: 1080, height: 1920 },
  a4: { width: 1240, height: 1754 },
  horizontal: { width: 1920, height: 1080 },
} as const;

export type FormatName = keyof typeof FORMATS | "personalizado";

const MAX_SOURCE = 12_000_000;
const MAX_SIDE = 4000;
const MAX_PIXELS = 16_000_000;
const PREVIEW_WIDTH = 900;

export class PieceError extends Error {}

export interface Canvas {
  width: number;
  height: number;
}

export function canvasOf(format: FormatName, width?: number, height?: number): Canvas {
  if (format !== "personalizado") return FORMATS[format];
  if (!width || !height) throw new PieceError("El formato personalizado necesita ancho y alto.");
  if (width < 200 || height < 200 || width > MAX_SIDE || height > MAX_SIDE) throw new PieceError(`El ancho y el alto van entre 200 y ${MAX_SIDE}.`);
  return { width, height };
}

/** Only drawing: no scripts, no embedded pages, and no way to read a file or call an address from the server. */
export function assertSafe(svg: string): void {
  if (svg.length > MAX_SOURCE) throw new PieceError("El SVG es demasiado grande.");
  if (!/<svg[\s>]/i.test(svg)) throw new PieceError("Falta la etiqueta <svg>.");
  if (/<\s*(script|foreignObject|iframe|object|embed|animate|set)\b/i.test(svg)) throw new PieceError("El SVG no puede tener scripts, foreignObject ni animaciones: dibujá solo formas y texto.");
  if (/\son[a-z]+\s*=/i.test(svg)) throw new PieceError("El SVG no puede tener eventos.");
  if (/@import|url\(\s*(?!["']?\s*#)/i.test(svg)) throw new PieceError("Los url() solo pueden apuntar a un #id del mismo SVG.");
  for (const match of svg.matchAll(/(?:xlink:)?href\s*=\s*["']([^"']*)["']/gi)) {
    const target = match[1] ?? "";
    if (!target.startsWith("#") && !/^data:image\/(png|jpeg|webp|svg\+xml);base64,/i.test(target)) throw new PieceError("Las imágenes solo pueden venir embebidas: usá href=\"attach:ID\" con una foto del chat o data:image/…;base64.");
  }
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function lint(svg: string, canvas: Canvas, brand: DesignBrand | undefined, bounds: Bounds | undefined): string[] {
  const warnings: string[] = [];
  const box = /viewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg);
  if (!box) warnings.push(`El <svg> no tiene viewBox; usá viewBox="0 0 ${canvas.width} ${canvas.height}".`);
  else if (Math.abs(Number(box[1]) / Number(box[2]) - canvas.width / canvas.height) > 0.01) warnings.push(`El viewBox ${box[1]}×${box[2]} no tiene la proporción del formato (${canvas.width}×${canvas.height}).`);
  if (bounds && (bounds.x < -2 || bounds.y < -2 || bounds.x + bounds.width > canvas.width + 2 || bounds.y + bounds.height > canvas.height + 2) && box && Number(box[1]) === canvas.width) {
    warnings.push("Hay contenido que sale del lienzo (texto o formas cortadas por el borde); si no es intencional, reacomodalo.");
  }
  if (!/<text\b/i.test(svg)) warnings.push("No hay texto real: el texto va como <text>, nunca como imagen ni curvas.");
  const sizes = [...svg.matchAll(/font-size\s*[=:]\s*["']?\s*(\d+(?:\.\d+)?)/gi)].map((match) => Number(match[1]));
  if (sizes.length > 0) {
    const smallest = Math.min(...sizes);
    if (smallest < canvas.width * 0.018) warnings.push(`Hay texto de ${smallest}px: en un lienzo de ${canvas.width}px se vuelve ilegible en el celular (mínimo ${Math.round(canvas.width * 0.018)}px).`);
  }
  const families = new Set([...svg.matchAll(/font-family\s*[=:]\s*["']?\s*([^;"'>]+)/gi)].flatMap((match) => match[1]!.split(",").map((name) => name.trim().replace(/^['"]|['"]$/g, "")).slice(0, 1)));
  const missing = [...families].filter((family) => family && !isFontFamily(family) && !/^(sans-serif|serif)$/i.test(family));
  if (missing.length) warnings.push(`Tipografías que no tengo: ${missing.join(", ")}. Las que hay son ${FONT_NAMES.join(", ")}.`);
  const palette = brandPalette(brand);
  if (palette) {
    const colors = new Set([...svg.matchAll(/#[0-9a-f]{6}\b/gi)].map((match) => match[0].toUpperCase()));
    const off = [...colors].filter((hex) => !palette.has(hex) && !NEUTRAL_HEX.has(hex));
    if (off.length) warnings.push(`Colores fuera de la paleta pedida: ${off.join(", ")}. Usá los de la marca (o sus mezclas con opacidad).`);
  }
  const fonts = brandFonts(brand);
  if (fonts) {
    const other = [...families].filter((family) => family && !fonts.has(family.toLowerCase()) && !/^(sans-serif|serif)$/i.test(family));
    if (other.length) warnings.push(`Tipografías fuera de la marca: ${other.join(", ")}.`);
  }
  return warnings;
}

export interface PieceRender {
  canvas: Canvas;
  warnings: string[];
  preview: Buffer;
  export: () => Buffer;
  source: string;
}

function resvg(svg: string, width: number): Resvg {
  const dir = fontsDir();
  return new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    font: { fontFiles: FONT_FILES.map((file) => join(dir, file)), loadSystemFonts: false, defaultFontFamily: "Inter", sansSerifFamily: "Inter", serifFamily: "Fraunces" },
  });
}

/** Draws the piece once for a quick look and keeps what is needed to export it at full size. */
export function renderPiece(input: { svg: string; canvas: Canvas; brand?: DesignBrand | undefined; scale: 1 | 2 }): PieceRender {
  const expanded = expandDevices(input.svg, { standalone: false });
  assertSafe(expanded);
  const { canvas } = input;
  if (canvas.width * canvas.height * input.scale ** 2 > MAX_PIXELS) throw new PieceError("La pieza exportada pasa los 16 millones de píxeles: usá escala 1 o un lienzo más chico.");
  const normalized = expanded.replace(/<svg\b([^>]*)>/i, (_whole, attrs: string) => `<svg${attrs.replace(/\s(width|height)\s*=\s*["'][^"']*["']/gi, "")} width="${canvas.width}" height="${canvas.height}">`);
  let preview: Resvg;
  try {
    preview = resvg(normalized, Math.min(canvas.width, PREVIEW_WIDTH));
  } catch (error) {
    throw new PieceError(`El SVG no se pudo leer: ${error instanceof Error ? error.message : "formato inválido"}`);
  }
  const bounds = preview.getBBox() ?? undefined;
  return {
    canvas,
    warnings: lint(input.svg, canvas, input.brand, bounds),
    preview: preview.render().asPng(),
    export: () => resvg(normalized, canvas.width * input.scale).render().asPng(),
    source: normalized,
  };
}
