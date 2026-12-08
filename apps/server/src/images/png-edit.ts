import type { PngOp } from "@jarvis/contracts";
import type { Raster } from "./png-codec.js";

const MAX_DISTANCE = Math.sqrt(3 * 255 * 255);
const OPAQUE = 8;

export interface EditReport {
  applied: string[];
  background?: string;
}

const clone = (image: Raster): Raster => ({ width: image.width, height: image.height, data: new Uint8Array(image.data) });
const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const threshold = (tolerance: number) => (tolerance / 100) * MAX_DISTANCE;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function distance(data: Uint8Array, index: number, color: readonly [number, number, number]): number {
  const i = index * 4;
  return Math.hypot((data[i] as number) - color[0], (data[i + 1] as number) - color[1], (data[i + 2] as number) - color[2]);
}

/** The most common color along the border, or the one the owner named. */
export function backgroundColor(image: Raster, named?: string): [number, number, number] {
  if (named) return [parseInt(named.slice(1, 3), 16), parseInt(named.slice(3, 5), 16), parseInt(named.slice(5, 7), 16)];
  const { width, height, data } = image;
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  const add = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    if ((data[i + 3] as number) < OPAQUE) return;
    const key = ((data[i] as number) >> 4) * 256 + ((data[i + 1] as number) >> 4) * 16 + ((data[i + 2] as number) >> 4);
    const bin = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    bin.n++;
    bin.r += data[i] as number;
    bin.g += data[i + 1] as number;
    bin.b += data[i + 2] as number;
    bins.set(key, bin);
  };
  for (let x = 0; x < width; x++) {
    add(x, 0);
    add(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    add(0, y);
    add(width - 1, y);
  }
  const best = [...bins.values()].sort((a, b) => b.n - a.n)[0];
  return best ? [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)] : [255, 255, 255];
}

/** Pixels connected to the seeds (4 neighbours) that pass `accept`. */
function fill(width: number, height: number, seeds: number[], accept: (index: number) => boolean): Uint8Array {
  const reached = new Uint8Array(width * height);
  const stack: number[] = [];
  for (const seed of seeds) {
    if (!reached[seed] && accept(seed)) {
      reached[seed] = 1;
      stack.push(seed);
    }
  }
  while (stack.length) {
    const at = stack.pop() as number;
    const x = at % width;
    const y = (at - x) / width;
    if (x > 0 && !reached[at - 1] && accept(at - 1)) {
      reached[at - 1] = 1;
      stack.push(at - 1);
    }
    if (x < width - 1 && !reached[at + 1] && accept(at + 1)) {
      reached[at + 1] = 1;
      stack.push(at + 1);
    }
    if (y > 0 && !reached[at - width] && accept(at - width)) {
      reached[at - width] = 1;
      stack.push(at - width);
    }
    if (y < height - 1 && !reached[at + width] && accept(at + width)) {
      reached[at + width] = 1;
      stack.push(at + width);
    }
  }
  return reached;
}

function borderSeeds(width: number, height: number): number[] {
  const seeds: number[] = [];
  for (let x = 0; x < width; x++) seeds.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) seeds.push(y * width, y * width + width - 1);
  return seeds;
}

function removeMask(image: Raster, mask: Uint8Array, color: readonly [number, number, number], tolerance: number, soft: number): void {
  const { width, height, data } = image;
  const limit = threshold(tolerance);
  for (let i = 0; i < mask.length; i++) if (mask[i]) data[i * 4 + 3] = 0;
  if (soft <= 0) return;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] || (data[i * 4 + 3] as number) === 0) continue;
    const x = i % width;
    const y = (i - x) / width;
    const touches = (x > 0 && mask[i - 1]) || (x < width - 1 && mask[i + 1]) || (y > 0 && mask[i - width]) || (y < height - 1 && mask[i + width]);
    if (!touches) continue;
    const ratio = clamp((distance(data, i, color) - limit) / Math.max(1, limit * 0.9 + 8), 0, 1);
    data[i * 4 + 3] = Math.min(data[i * 4 + 3] as number, Math.round(ratio * 255));
  }
}

function pixelAt(image: Raster, xPercent: number, yPercent: number): number {
  const x = clamp(Math.round((xPercent / 100) * (image.width - 1)), 0, image.width - 1);
  const y = clamp(Math.round((yPercent / 100) * (image.height - 1)), 0, image.height - 1);
  return y * image.width + x;
}

function rectOf(image: Raster, op: { x: number; y: number; w: number; h: number }) {
  const x0 = clamp(Math.round((op.x / 100) * image.width), 0, image.width);
  const y0 = clamp(Math.round((op.y / 100) * image.height), 0, image.height);
  const x1 = clamp(Math.round(((op.x + op.w) / 100) * image.width), x0, image.width);
  const y1 = clamp(Math.round(((op.y + op.h) / 100) * image.height), y0, image.height);
  return { x0, y0, x1, y1 };
}

function crop(image: Raster, x0: number, y0: number, x1: number, y1: number): Raster {
  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = ((y0 + y) * image.width + x0) * 4;
    data.set(image.data.subarray(from, from + width * 4), y * width * 4);
  }
  return { width, height, data };
}

/** Bilinear resize with premultiplied alpha, so transparent edges do not bleed color. */
export function resize(image: Raster, width: number, height: number): Raster {
  const out = new Uint8Array(width * height * 4);
  const sx = image.width / width;
  const sy = image.height / height;
  for (let y = 0; y < height; y++) {
    const fy = Math.max(0, (y + 0.5) * sy - 0.5);
    const y0 = Math.min(image.height - 1, Math.floor(fy));
    const y1 = Math.min(image.height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.max(0, (x + 0.5) * sx - 0.5);
      const x0 = Math.min(image.width - 1, Math.floor(fx));
      const x1 = Math.min(image.width - 1, x0 + 1);
      const wx = fx - x0;
      const corners: [number, number][] = [
        [(y0 * image.width + x0) * 4, (1 - wx) * (1 - wy)],
        [(y0 * image.width + x1) * 4, wx * (1 - wy)],
        [(y1 * image.width + x0) * 4, (1 - wx) * wy],
        [(y1 * image.width + x1) * 4, wx * wy],
      ];
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const [i, weight] of corners) {
        const alpha = ((image.data[i + 3] as number) / 255) * weight;
        r += (image.data[i] as number) * alpha;
        g += (image.data[i + 1] as number) * alpha;
        b += (image.data[i + 2] as number) * alpha;
        a += alpha;
      }
      const o = (y * width + x) * 4;
      out[o] = a > 0 ? Math.round(r / a) : 0;
      out[o + 1] = a > 0 ? Math.round(g / a) : 0;
      out[o + 2] = a > 0 ? Math.round(b / a) : 0;
      out[o + 3] = Math.round(a * 255);
    }
  }
  return { width, height, data: out };
}

function defringe(image: Raster, pixels: number): void {
  const { width, height, data } = image;
  for (let round = 0; round < pixels; round++) {
    const clear: number[] = [];
    for (let i = 0; i < width * height; i++) {
      if ((data[i * 4 + 3] as number) < OPAQUE) continue;
      const x = i % width;
      const y = (i - x) / width;
      const edge =
        x === 0 || y === 0 || x === width - 1 || y === height - 1
          ? false
          : (data[(i - 1) * 4 + 3] as number) < OPAQUE || (data[(i + 1) * 4 + 3] as number) < OPAQUE || (data[(i - width) * 4 + 3] as number) < OPAQUE || (data[(i + width) * 4 + 3] as number) < OPAQUE;
      if (edge) clear.push(i);
    }
    for (const i of clear) data[i * 4 + 3] = 0;
  }
}

/** Applies the steps in order on a copy of the picture; the original is never touched. */
export function applyOps(original: Raster, ops: readonly PngOp[]): { image: Raster; report: EditReport } {
  let image = clone(original);
  let reshaped = false;
  const report: EditReport = { applied: [] };
  for (const op of ops) {
    const { width, height, data } = image;
    switch (op.op) {
      case "remove_background": {
        const color = backgroundColor(image, op.color);
        const limit = threshold(op.tolerance ?? 12);
        const matches = (i: number) => (data[i * 4 + 3] as number) < OPAQUE || distance(data, i, color) <= limit;
        const mask =
          (op.mode ?? "edges") === "everywhere"
            ? Uint8Array.from({ length: width * height }, (_, i) => (matches(i) ? 1 : 0))
            : fill(width, height, borderSeeds(width, height), matches);
        removeMask(image, mask, color, op.tolerance ?? 12, op.soft ?? 1);
        report.background = hex(...color);
        report.applied.push(`quité el fondo ${hex(...color)} (${op.mode ?? "edges"}, tolerancia ${op.tolerance ?? 12})`);
        break;
      }
      case "remove_at": {
        const seed = pixelAt(image, op.x, op.y);
        if ((data[seed * 4 + 3] as number) < OPAQUE) {
          report.applied.push(`ya era transparente en (${op.x}%, ${op.y}%): no hice nada`);
          break;
        }
        const color: [number, number, number] = [data[seed * 4] as number, data[seed * 4 + 1] as number, data[seed * 4 + 2] as number];
        const limit = threshold(op.tolerance ?? 12);
        const mask = fill(width, height, [seed], (i) => (data[i * 4 + 3] as number) < OPAQUE || distance(data, i, color) <= limit);
        removeMask(image, mask, color, op.tolerance ?? 12, op.soft ?? 1);
        report.applied.push(`borré la zona conectada a (${op.x}%, ${op.y}%), color ${hex(...color)}`);
        break;
      }
      case "restore_at": {
        const seed = pixelAt(original, op.x, op.y);
        const base = original.data;
        const color: [number, number, number] = [base[seed * 4] as number, base[seed * 4 + 1] as number, base[seed * 4 + 2] as number];
        const limit = threshold(op.tolerance ?? 12);
        if (reshaped) {
          report.applied.push("no pude devolver una zona después de recortar o achicar: poné «restore_at» antes");
          break;
        }
        const mask = fill(width, height, [seed], (i) => distance(base, i, color) <= limit);
        for (let i = 0; i < mask.length; i++) {
          if (!mask[i]) continue;
          data.set(base.subarray(i * 4, i * 4 + 4), i * 4);
        }
        report.applied.push(`devolví la zona conectada a (${op.x}%, ${op.y}%)`);
        break;
      }
      case "erase_rect":
      case "restore_rect": {
        const { x0, y0, x1, y1 } = rectOf(image, op);
        if (op.op === "restore_rect" && reshaped) {
          report.applied.push("no pude devolver un rectángulo después de recortar o achicar: poné «restore_rect» antes");
          break;
        }
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * width + x) * 4;
            if (op.op === "erase_rect") data[i + 3] = 0;
            else data.set(original.data.subarray(i, i + 4), i);
          }
        }
        report.applied.push(`${op.op === "erase_rect" ? "borré" : "devolví"} el rectángulo x ${op.x}%, y ${op.y}%, ${op.w}% de ancho, ${op.h}% de alto`);
        break;
      }
      case "defringe": {
        defringe(image, op.pixels ?? 1);
        report.applied.push(`limpié el borde (${op.pixels ?? 1} px)`);
        break;
      }
      case "crop": {
        const { x0, y0, x1, y1 } = rectOf(image, op);
        image = crop(image, x0, y0, x1, y1);
        reshaped = true;
        report.applied.push(`recorté a ${image.width}×${image.height}`);
        break;
      }
      case "trim": {
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if ((data[(y * width + x) * 4 + 3] as number) < OPAQUE) continue;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
          }
        }
        if (maxX < 0) {
          report.applied.push("no recorté: no queda nada visible");
          break;
        }
        const pad = op.padding ?? 0;
        image = crop(image, Math.max(0, minX - pad), Math.max(0, minY - pad), Math.min(width, maxX + 1 + pad), Math.min(height, maxY + 1 + pad));
        reshaped = true;
        report.applied.push(`recorté a lo visible (${image.width}×${image.height})`);
        break;
      }
      case "resize": {
        const scale = Math.min(1, op.maxSide / Math.max(width, height));
        if (scale < 1) reshaped = true;
        if (scale < 1) image = resize(image, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        report.applied.push(scale < 1 ? `achiqué a ${image.width}×${image.height}` : "no achiqué: ya es más chica");
        break;
      }
    }
  }
  return { image, report };
}

export function transparentShare(image: Raster): number {
  let clear = 0;
  for (let i = 3; i < image.data.length; i += 4) if ((image.data[i] as number) < OPAQUE) clear++;
  return Math.round((clear / (image.width * image.height)) * 100);
}

const DIGITS: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
};

export type PreviewBackground = "checker" | "magenta" | "white" | "black";

/** What the model looks at: the result over a background that shows transparency, with a 10 % grid numbered on the edges. */
export function previewOf(image: Raster, background: PreviewBackground = "checker", longSide = 900): Raster {
  const scale = Math.min(1, longSide / Math.max(image.width, image.height));
  const shown = scale < 1 ? resize(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale))) : image;
  const { width, height } = shown;
  const out = new Uint8Array(width * height * 4);
  const paint = (x: number, y: number): [number, number, number] =>
    background === "magenta" ? [255, 0, 255] : background === "white" ? [255, 255, 255] : background === "black" ? [0, 0, 0] : (Math.floor(x / 12) + Math.floor(y / 12)) % 2 === 0 ? [214, 214, 214] : [150, 150, 150];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const bg = paint(x, y);
      const a = (shown.data[i + 3] as number) / 255;
      for (let k = 0; k < 3; k++) out[i + k] = Math.round((shown.data[i + k] as number) * a + (bg[k] as number) * (1 - a));
      out[i + 3] = 255;
    }
  }
  const mark = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    out[i] = 255;
    out[i + 1] = 40;
    out[i + 2] = 40;
  };
  for (let step = 1; step < 10; step++) {
    const gx = Math.round((step / 10) * (width - 1));
    const gy = Math.round((step / 10) * (height - 1));
    for (let t = 0; t < width; t += 3) mark(t, gy);
    for (let t = 0; t < height; t += 3) mark(gx, t);
    const label = String(step * 10);
    const draw = (left: number, top: number) => {
      for (let c = 0; c < label.length; c++) {
        const glyph = DIGITS[label[c] as string] as string[];
        for (let row = 0; row < 5; row++) {
          for (let col = 0; col < 3; col++) {
            if (glyph[row]?.[col] !== "1") continue;
            for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) mark(left + c * 8 + col * 2 + dx, top + row * 2 + dy);
          }
        }
      }
    };
    draw(gx + 3, 3);
    draw(3, gy + 3);
  }
  return { width, height, data: out };
}
