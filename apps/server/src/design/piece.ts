import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import type { DesignBrand } from "./brand.js";
import { FONT_FILES, fontsDir } from "./assets.js";
import { lint, type Canvas, type TextLine } from "./lint.js";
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
    font: { fontFiles: FONT_FILES().map((file) => join(dir, file)), loadSystemFonts: false, defaultFontFamily: "Inter", sansSerifFamily: "Inter", serifFamily: "Fraunces" },
  });
}

const escapeText = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function measureLine(line: TextLine): number | undefined {
  try {
    const probe = `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="1000"><text x="0" y="600" font-family="${line.family}" font-weight="${line.weight}" font-size="${line.size}" letter-spacing="${line.letterSpacing}">${escapeText(line.text)}</text></svg>`;
    return resvg(probe, 4000).getBBox()?.width;
  } catch {
    return undefined;
  }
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
  const drawn = preview.render();
  const previewWidth = Math.min(canvas.width, PREVIEW_WIDTH);
  const withoutText = resvg(normalized.replace(/<text\b[\s\S]*?<\/text>/gi, ""), previewWidth).render();
  return {
    canvas,
    warnings: lint({ svg: input.svg, canvas, brand: input.brand, bounds, measure: measureLine, background: { pixels: { width: withoutText.width, height: withoutText.height, data: withoutText.pixels }, scale: previewWidth / canvas.width } }),
    preview: drawn.asPng(),
    export: () => resvg(normalized, canvas.width * input.scale).render().asPng(),
    source: normalized,
  };
}
