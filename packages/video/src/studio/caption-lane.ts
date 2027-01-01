import type { DeviceKind, Layer, Scene } from "@jarvis/contracts";
import { evalTrack } from "./track.js";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Lane {
  /** Vertical center of the captions, as a fraction of the frame's height. */
  y: number;
  /** True when no lane is free: the captions go on a plate so they stay readable over what is behind. */
  plate: boolean;
}

const DEVICE_RATIO: Record<DeviceKind, number> = { iphone: 2.05, android: 2.1, tablet: 1.4, macbook: 0.66, monitor: 0.62, browser: 0.62 };
const STEP_MS = 200;
/** What a scene takes to settle: something sliding in over the captions for an instant is not in their way. */
const ENTRANCE_MS = 700;

/** Where the captions sit when nothing is in the way: the band every plan keeps free (center of the band, as a fraction of the height). `ad` is the one of a vertical video, clear of what the networks cover in an ad. */
export const CAPTION_BAND = { ad: 0.195, vertical: 0.775, horizontal: 0.87 } as const;
const MAX_FREE_OVERLAP = 0.08;

function area(box: Box): number {
  return Math.max(0, box.w) * Math.max(0, box.h);
}

export function overlap(a: Box, b: Box): number {
  return area({ x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), w: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) });
}

/** The space a layer takes at one instant, estimated from its size and position, whatever its size; none while it is not there. */
export function fullBox(layer: Layer, tMs: number, width: number, height: number): Box | undefined {
  if (tMs < (layer.fromMs ?? 0) || (layer.toMs !== undefined && tMs >= layer.toMs)) return undefined;
  if (evalTrack(layer.opacity, tMs, 1) < 0.2) return undefined;
  const vmin = Math.min(width, height);
  const unit = vmin / 100;
  const scale = evalTrack(layer.scale, tMs, 1);
  let w = 0;
  let h = 0;
  switch (layer.type) {
    case "text": {
      const size = layer.size * unit;
      const widths = layer.text.split("\n").map((line) => line.length * size * 0.56);
      const room = layer.maxWidth * width;
      w = Math.min(room, Math.max(...widths));
      const lines = layer.wrap ? widths.reduce((sum, natural) => sum + Math.max(1, Math.ceil(natural / room)), 0) : widths.length;
      h = lines * size * 1.2;
      break;
    }
    case "shape": {
      w = evalTrack(layer.w, tMs, 10) * unit;
      h = evalTrack(layer.h, tMs, evalTrack(layer.w, tMs, 10)) * unit;
      if (layer.shape === "line") h = Math.max(h, 2 * unit);
      break;
    }
    case "path":
      w = h = layer.size * unit;
      break;
    case "image":
      w = layer.w * unit;
      h = (layer.h ?? layer.w) * unit;
      break;
    case "clip":
      w = layer.w * unit;
      h = layer.h * unit;
      break;
    case "device":
      w = layer.w * unit;
      h = w * DEVICE_RATIO[layer.device];
      break;
  }
  w *= scale;
  h *= scale;
  const x = layer.orbit ? layer.orbit.cx * width : evalTrack(layer.x, tMs, 0.5) * width;
  const y = layer.orbit ? layer.orbit.cy * height : evalTrack(layer.y, tMs, 0.5) * height;
  return { x: x - w / 2, y: y - h / 2, w, h };
}

/** The same for what can stand in the way of something else: backgrounds and specks do not. */
export function layerBox(layer: Layer, tMs: number, width: number, height: number): Box | undefined {
  const box = fullBox(layer, tMs, width, height);
  const speck = Math.min(width, height) / 50;
  return box && area(box) <= width * height * 0.7 && box.w >= speck && box.h >= speck ? box : undefined;
}

/**
 * The band of the frame where a scene's captions go without covering anything: the first of the
 * preferred bands that stays clear of every layer while the scene speaks, kept out of the top
 * and bottom stripes the phone's own buttons cover.
 */
export function captionLane(scene: Scene, width: number, height: number, position: "bottom" | "center" | "top", range: { fromMs: number; toMs: number }, lines = 1): Lane {
  const vertical = height > width;
  const size = (vertical ? 6.2 : 5.2) * (Math.min(width, height) / 100);
  const boxHeight = size * 1.15 * lines + size * 0.5;
  const boxWidth = width * 0.86;
  const order = vertical
    ? { bottom: [CAPTION_BAND.vertical, 0.69, 0.22, 0.14, 0.5, 0.42], center: [0.5, 0.62, 0.7, 0.22, 0.14], top: [CAPTION_BAND.ad, 0.61, 0.5] }[position]
    : { bottom: [CAPTION_BAND.horizontal, 0.15, 0.5], center: [0.5, 0.85, 0.15], top: [0.13, 0.85, 0.5] }[position];
  const times: number[] = [];
  for (let t = Math.max(range.fromMs, ENTRANCE_MS); t <= range.toMs; t += STEP_MS) times.push(t);
  times.push(range.toMs);
  let best = { y: order[0]!, score: Infinity };
  for (const y of order) {
    const caption: Box = { x: (width - boxWidth) / 2, y: y * height - boxHeight / 2, w: boxWidth, h: boxHeight };
    let worst = 0;
    for (const t of times) {
      let covered = 0;
      for (const layer of scene.layers) {
        const box = layerBox(layer, t, width, height);
        if (box) covered += overlap(caption, box);
      }
      worst = Math.max(worst, covered / area(caption));
    }
    if (worst <= 0.005) return { y, plate: false };
    if (worst < best.score) best = { y, score: worst };
  }
  return { y: best.y, plate: best.score > MAX_FREE_OVERLAP };
}

/** The layers that stand in the captions' band while the scene speaks, so a plan can be asked to move them. */
export function bandConflicts(scene: Scene, width: number, height: number, range: { fromMs: number; toMs: number }, position: "bottom" | "top" = "bottom"): string[] {
  const vertical = height > width;
  const size = (vertical ? 6.2 : 5.2) * (Math.min(width, height) / 100);
  const boxHeight = size * 1.15 + size * 0.5;
  const y = (vertical ? CAPTION_BAND[position === "top" ? "ad" : "vertical"] : CAPTION_BAND.horizontal) * height;
  const caption: Box = { x: width * 0.07, y: y - boxHeight / 2, w: width * 0.86, h: boxHeight };
  const found = new Set<string>();
  for (let t = Math.max(range.fromMs, ENTRANCE_MS); t <= range.toMs; t += STEP_MS) {
    for (const layer of scene.layers) {
      const box = layerBox(layer, t, width, height);
      if (box && overlap(caption, box) / area(caption) > 0.12) found.add(layer.id);
    }
  }
  return [...found];
}
