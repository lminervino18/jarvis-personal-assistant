import { contrastRatio, luminance } from "./lint.js";
import type { Raster } from "../images/png-codec.js";

export interface PaletteColor {
  hex: string;
  share: number;
}

export interface ReferenceReport {
  width: number;
  height: number;
  aspect: string;
  palette: PaletteColor[];
  roles: { background: string; text: string; accent?: string };
  brightness: "oscura" | "media" | "clara";
  contrast: "bajo" | "medio" | "alto";
  saturation: "apagada" | "media" | "viva";
  temperature: "cálida" | "neutra" | "fría";
}

type Rgb = [number, number, number];

const hex = (color: Rgb): string => `#${color.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

function saturationOf([r, g, b]: Rgb): number {
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  return high === 0 ? 0 : (high - low) / high;
}

function samples(image: Raster, side: number): Rgb[] {
  const stepX = Math.max(1, Math.floor(image.width / side));
  const stepY = Math.max(1, Math.floor(image.height / side));
  const found: Rgb[] = [];
  for (let y = 0; y < image.height; y += stepY) {
    for (let x = 0; x < image.width; x += stepX) {
      const at = (y * image.width + x) * 4;
      if ((image.data[at + 3] ?? 255) < 128) continue;
      found.push([image.data[at]!, image.data[at + 1]!, image.data[at + 2]!]);
    }
  }
  return found;
}

/** k-means over a thinned copy of the picture, seeded from its luminance so the same image always gives the same palette. */
function cluster(points: Rgb[], count: number): { center: Rgb; size: number }[] {
  const ordered = [...points].sort((a, b) => luminance(a) - luminance(b));
  let centers: Rgb[] = Array.from({ length: count }, (_unused, index) => ordered[Math.floor(((index + 0.5) / count) * ordered.length)]!);
  let sizes: number[] = [];
  for (let round = 0; round < 12; round += 1) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const point of points) {
      let best = 0;
      let distance = Infinity;
      centers.forEach((center, index) => {
        const d = (center[0] - point[0]) ** 2 + (center[1] - point[1]) ** 2 + (center[2] - point[2]) ** 2;
        if (d < distance) {
          distance = d;
          best = index;
        }
      });
      const sum = sums[best]!;
      sum[0]! += point[0];
      sum[1]! += point[1];
      sum[2]! += point[2];
      sum[3]! += 1;
    }
    sizes = sums.map((sum) => sum[3]!);
    centers = sums.map((sum, index) => (sum[3]! > 0 ? [sum[0]! / sum[3]!, sum[1]! / sum[3]!, sum[2]! / sum[3]!] : centers[index]!));
  }
  return centers.map((center, index) => ({ center, size: sizes[index]! })).filter((item) => item.size > 0);
}

const ratio = (width: number, height: number): string => {
  const value = width / height;
  const known: [string, number][] = [["1:1", 1], ["4:5", 0.8], ["9:16", 0.5625], ["16:9", 1.7778], ["3:2", 1.5], ["2:3", 0.6667], ["3:4", 0.75], ["4:3", 1.3333]];
  const near = known.find(([, target]) => Math.abs(value - target) < 0.03);
  return near ? near[0] : `${width}:${height}`;
};

/** Measures what can be measured in a reference picture: its colors, light, contrast and mood. The rest is for the designer's eyes. */
export function analyzeReference(image: Raster, colors: number): ReferenceReport {
  const points = samples(image, 80);
  const groups = cluster(points, Math.min(colors, Math.max(3, points.length)))
    .sort((a, b) => b.size - a.size)
    .map((item) => ({ color: item.center, share: item.size / points.length }));
  const lights = points.map(luminance).sort((a, b) => a - b);
  const mean = lights.reduce((sum, value) => sum + value, 0) / Math.max(1, lights.length);
  const low = lights[Math.floor(lights.length * 0.05)] ?? 0;
  const high = lights[Math.floor(lights.length * 0.95)] ?? 1;
  const range = (high + 0.05) / (low + 0.05);
  const meanSaturation = points.reduce((sum, point) => sum + saturationOf(point), 0) / Math.max(1, points.length);
  const warmth = points.reduce((sum, point) => sum + (point[0] - point[2]), 0) / Math.max(1, points.length);
  const background = groups[0]!.color;
  const text = [...groups].sort((a, b) => contrastRatio(b.color, background) - contrastRatio(a.color, background))[0]!.color;
  const accent = groups.filter((group) => group.share < 0.3 && saturationOf(group.color) > 0.35).sort((a, b) => saturationOf(b.color) - saturationOf(a.color))[0];
  return {
    width: image.width,
    height: image.height,
    aspect: ratio(image.width, image.height),
    palette: groups.map((group) => ({ hex: hex(group.color), share: Math.round(group.share * 100) / 100 })),
    roles: { background: hex(background), text: hex(text), ...(accent ? { accent: hex(accent.color) } : {}) },
    brightness: mean < 0.18 ? "oscura" : mean > 0.5 ? "clara" : "media",
    contrast: range < 4 ? "bajo" : range > 10 ? "alto" : "medio",
    saturation: meanSaturation < 0.2 ? "apagada" : meanSaturation > 0.5 ? "viva" : "media",
    temperature: warmth > 18 ? "cálida" : warmth < -18 ? "fría" : "neutra",
  };
}
