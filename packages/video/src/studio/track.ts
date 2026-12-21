import type { Ease, Key, StudioPalette, Track } from "@jarvis/contracts";

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

const EASES: Record<Ease, (x: number) => number> = {
  linear: (x) => x,
  in: (x) => x * x * x,
  out: (x) => 1 - (1 - x) ** 3,
  inout: (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2),
  back: (x) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2;
  },
  elastic: (x) => (x === 0 || x === 1 ? x : 2 ** (-10 * x) * Math.sin((x * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
  expo: (x) => (x === 1 ? 1 : 1 - 2 ** (-10 * x)),
  bounce: (x) => {
    const n = 7.5625;
    const d = 2.75;
    if (x < 1 / d) return n * x * x;
    if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75;
    if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375;
    return n * (x -= 2.625 / d) * x + 0.984375;
  },
};

export function ease(name: Ease | undefined, x: number): number {
  return EASES[name ?? "inout"](clamp01(x));
}

/** Value of a track at `tMs`: a constant, or the keys blended with the easing of the key it leaves. */
export function evalTrack(track: Track | undefined, tMs: number, fallback: number): number {
  if (track === undefined) return fallback;
  if (typeof track === "number") return track;
  const keys: Key[] = [...track].sort((a, b) => a.t - b.t);
  const first = keys[0]!;
  const last = keys[keys.length - 1]!;
  if (tMs <= first.t) return first.v;
  if (tMs >= last.t) return last.v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (tMs >= a.t && tMs <= b.t) {
      const span = b.t - a.t;
      const x = span === 0 ? 1 : (tMs - a.t) / span;
      const e = ease(a.ease, x);
      return a.v + (b.v - a.v) * e;
    }
  }
  return last.v;
}

/** Deterministic 0..1 noise from an integer seed, so a frame renders the same every time. */
export function hash01(seed: number): number {
  let x = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

const TOKENS = ["bg", "ink", "accent", "accent2", "paper"] as const;

/** A palette token or `#rrggbb` as a CSS color. */
export function resolveColor(color: string, palette: StudioPalette): string {
  if ((TOKENS as readonly string[]).includes(color)) return palette[color as (typeof TOKENS)[number]];
  if (color === "white") return "#ffffff";
  if (color === "black") return "#000000";
  if (color === "none") return "transparent";
  return color;
}

export function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** WCAG relative luminance of a `#rrggbb` color. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
