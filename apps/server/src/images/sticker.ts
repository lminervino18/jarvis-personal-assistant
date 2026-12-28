import { Resvg } from "@resvg/resvg-js";
import { join } from "node:path";
import { FONT_FILES, fontsDir } from "../design/assets.js";
import { encodePng, type Raster } from "./png-codec.js";
import { applyOps, resize } from "./png-edit.js";

export const STICKER_SIDE = 512;
const MARGIN = 10;
const TEXT_WIDTH = 480;
const MAX_TEXT_SIZE = 150;
const MAX_LINES = 3;
const LAYER_SIDE = 1024;

export type StickerLayout = "auto" | "row" | "column" | "grid";

export interface StickerText {
  text: string;
  font: string;
  color: string;
  outline: string;
  /** Center of the text, in % of the sticker from the top. */
  y: number;
}

export interface StickerSpec {
  layers: Raster[];
  layout: StickerLayout;
  background?: string;
  text?: StickerText;
}

const escapeText = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function resvg(svg: string): Resvg {
  const dir = fontsDir();
  return new Resvg(svg, { font: { fontFiles: FONT_FILES().map((file) => join(dir, file)), loadSystemFonts: false, defaultFontFamily: "Inter", sansSerifFamily: "Inter", serifFamily: "Fraunces" } });
}

function textWidth(line: string, font: string): number {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="400"><text x="0" y="250" font-family="${font}" font-weight="${font === "Montserrat" ? 800 : 400}" font-size="100">${escapeText(line)}</text></svg>`;
  return resvg(svg).getBBox()?.width ?? line.length * 55;
}

function wraps(words: string[], lines: number): string[] {
  if (lines === 1) return [words.join(" ")];
  const total = words.join(" ").length;
  const out: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (current && next.length > total / lines + 1 && out.length < lines - 1) {
      out.push(current);
      current = word;
    } else current = next;
  }
  out.push(current);
  return out;
}

/** The wrapping that lets the text grow the most, with the size that fits it in the sticker. */
export function fitText(text: string, font: string): { lines: string[]; size: number } {
  const words = text.split(/\s+/).filter(Boolean);
  let best: { lines: string[]; size: number } | undefined;
  for (let count = 1; count <= Math.min(MAX_LINES, words.length); count++) {
    const lines = wraps(words, count);
    const widest = Math.max(...lines.map((line) => textWidth(line, font)));
    const size = Math.min(MAX_TEXT_SIZE, (TEXT_WIDTH / widest) * 100, (STICKER_SIDE * 0.42) / (lines.length * 1.1));
    if (!best || size > best.size * 1.08) best = { lines, size };
  }
  return best ?? { lines: [text], size: 60 };
}

function cells(count: number, layout: StickerLayout): { x: number; y: number; w: number; h: number }[] {
  const area = STICKER_SIDE - MARGIN * 2;
  const mode = layout === "auto" ? (count <= 1 ? "row" : count === 2 ? "row" : "grid") : layout;
  const cols = mode === "row" ? count : mode === "column" ? 1 : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const w = area / cols;
  const h = area / rows;
  return Array.from({ length: count }, (_, index) => ({ x: MARGIN + (index % cols) * w, y: MARGIN + Math.floor(index / cols) * h, w, h }));
}

/** Trims a raster to what is visible and keeps it at a size the sticker can use. */
export function prepareLayer(raster: Raster, removeBackground: boolean): Raster {
  const worked = removeBackground ? applyOps(raster, [{ op: "remove_background" }, { op: "trim" }]).image : applyOps(raster, [{ op: "trim" }]).image;
  const long = Math.max(worked.width, worked.height);
  if (long <= LAYER_SIDE) return worked;
  const scale = LAYER_SIDE / long;
  return resize(worked, Math.round(worked.width * scale), Math.round(worked.height * scale));
}

function textSvg(text: StickerText): string {
  const { lines, size } = fitText(text.text, text.font);
  const lineHeight = size * 1.08;
  const top = (text.y / 100) * STICKER_SIDE - (lines.length * lineHeight) / 2;
  const half = size * 0.34;
  const clamped = Math.min(Math.max(top, size * 0.1), STICKER_SIDE - lines.length * lineHeight - size * 0.1);
  const weight = text.font === "Montserrat" ? 800 : 400;
  return lines
    .map(
      (line, index) =>
        `<text x="${STICKER_SIDE / 2}" y="${(clamped + lineHeight * index + lineHeight / 2 + half).toFixed(1)}" text-anchor="middle" font-family="${text.font}" font-weight="${weight}" font-size="${size.toFixed(1)}" fill="${text.color}" stroke="${text.outline}" stroke-width="${(size * 0.16).toFixed(1)}" stroke-linejoin="round" paint-order="stroke">${escapeText(line)}</text>`,
    )
    .join("");
}

/** The sticker as a 512 by 512 PNG: the pictures laid out, an optional flat background and the text on top. */
export function composeSticker(spec: StickerSpec): Buffer {
  const slots = cells(Math.max(spec.layers.length, 1), spec.layout);
  const images = spec.layers
    .map((layer, index) => {
      const slot = slots[index] as { x: number; y: number; w: number; h: number };
      const scale = Math.min(slot.w / layer.width, slot.h / layer.height);
      const w = layer.width * scale;
      const h = layer.height * scale;
      const data = encodePng(layer).toString("base64");
      return `<image x="${(slot.x + (slot.w - w) / 2).toFixed(1)}" y="${(slot.y + (slot.h - h) / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" href="data:image/png;base64,${data}"/>`;
    })
    .join("");
  const background = spec.background ? `<rect width="${STICKER_SIDE}" height="${STICKER_SIDE}" fill="${spec.background}"/>` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${STICKER_SIDE}" height="${STICKER_SIDE}" viewBox="0 0 ${STICKER_SIDE} ${STICKER_SIDE}">${background}${images}${spec.text ? textSvg(spec.text) : ""}</svg>`;
  return Buffer.from(resvg(svg).render().asPng());
}
