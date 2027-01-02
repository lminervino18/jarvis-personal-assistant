import type { Layer, Scene } from "@jarvis/contracts";
import { layerBox, overlap, type Box } from "./caption-lane.js";
import { evalTrack } from "./track.js";

/** Sizes are estimated, so a text is measured a bit smaller than it may be: only a clear clash counts. */
const TIGHT = { w: 0.88, h: 0.75 };
const TEXT_CLASH = 0.08;
const COVERED = { from: 0.06, to: 0.9 };
const SPILL = 1.06;
const SETTLED = [0.45, 0.65, 0.85];

type TextLayer = Extract<Layer, { type: "text" }>;
type ShapeLayer = Extract<Layer, { type: "shape" }>;

function textBox(layer: TextLayer, tMs: number, width: number, height: number): Box | undefined {
  const box = layerBox(layer, tMs, width, height);
  if (!box) return undefined;
  const w = box.w * TIGHT.w;
  const h = box.h * TIGHT.h;
  const spare = layer.wrap && layer.align !== "center" ? (layer.maxWidth * width - box.w) / 2 : 0;
  const shift = layer.align === "left" ? -spare : spare;
  return { x: box.x + (box.w - w) / 2 + shift, y: box.y + (box.h - h) / 2, w, h };
}

const isPanel = (layer: Layer): layer is ShapeLayer => layer.type === "shape" && layer.shape !== "line" && layer.shape !== "ring" && layer.fill !== "none";
const share = (a: Box, b: Box) => overlap(a, b) / (a.w * a.h);

function clashesAt(scene: Scene, tMs: number, width: number, height: number): string[] {
  const found: string[] = [];
  for (const [index, layer] of scene.layers.entries()) {
    if (layer.type !== "text") continue;
    const own = textBox(layer, tMs, width, height);
    if (!own) continue;
    for (const above of scene.layers.slice(index + 1)) {
      if (above.type === "text") {
        const other = textBox(above, tMs, width, height);
        if (other && Math.max(share(own, other), share(other, own)) > TEXT_CLASH) found.push(`«${layer.text}» y «${above.text}» se pisan`);
      } else if (isPanel(above)) {
        const box = layerBox(above, tMs, width, height);
        const covered = box ? share(own, box) : 0;
        if (covered > COVERED.from && covered < COVERED.to) found.push(`«${layer.text}» queda tapado en parte por la forma «${above.id}»`);
      }
    }
    const holder = scene.layers
      .slice(0, index)
      .filter(isPanel)
      .flatMap((shape) => layerBox(shape, tMs, width, height) ?? [])
      .filter((box) => own.x + own.w / 2 > box.x && own.x + own.w / 2 < box.x + box.w && own.y + own.h / 2 > box.y && own.y + own.h / 2 < box.y + box.h)
      .toSorted((a, b) => a.w * a.h - b.w * b.h)[0];
    if (holder && own.w > holder.w * SPILL) found.push(`«${layer.text}» se sale de la caja que tiene detrás`);
  }
  return found;
}

/** Texts that clash with another element once the scene has settled: seen at two moments, so something passing by does not count. */
export function sceneClashes(scene: Scene, width: number, height: number): string[] {
  const times = new Map<string, number>();
  for (const at of SETTLED) for (const clash of new Set(clashesAt(scene, scene.durationMs * at, width, height))) times.set(clash, (times.get(clash) ?? 0) + 1);
  return [...times].filter(([, seen]) => seen >= 2).map(([clash]) => clash);
}

/** What the buttons and the profile line of a social app cover of a vertical video, as fractions of its height, and the side margin. */
const SAFE = { top: 0.05, bottom: 0.85, side: 0.02 };
/** The same in an ad: the most that Instagram, TikTok and YouTube ask to keep clear. */
const AD_SAFE = { top: 0.15, bottom: 0.65, side: 0.1 };

/** The texts of a vertical scene that end up, with its camera, under the interface of the phone or past the sides. */
export function outsideSafeArea(scene: Scene, width: number, height: number, ad = false): string[] {
  if (height <= width) return [];
  const safe = ad ? AD_SAFE : SAFE;
  const times = new Map<string, number>();
  for (const at of SETTLED) {
    const tMs = scene.durationMs * at;
    const zoom = evalTrack(scene.camera?.zoom, tMs, 1);
    const x = (value: number) => (value - width / 2) * zoom + width / 2 + evalTrack(scene.camera?.panX, tMs, 0) * width;
    const y = (value: number) => (value - height / 2) * zoom + height / 2 + evalTrack(scene.camera?.panY, tMs, 0) * height;
    for (const layer of scene.layers) {
      const box = layer.type === "text" ? textBox(layer, tMs, width, height) : undefined;
      if (!box || layer.type !== "text") continue;
      const out = y(box.y) < safe.top * height || y(box.y + box.h) > safe.bottom * height || x(box.x) < safe.side * width || x(box.x + box.w) > (1 - safe.side) * width;
      if (out) times.set(layer.text, (times.get(layer.text) ?? 0) + 1);
    }
  }
  return [...times].filter(([, seen]) => seen >= 2).map(([text]) => text);
}

const FULL_WIDTH = 0.98;
const LOWER_PART = 0.55;
const TO_THE_EDGE = 0.95;

/** The plain blocks from side to side at the foot of a vertical scene: they fill the space and belong to nothing. */
export function fillerBands(scene: Scene, width: number, height: number): string[] {
  if (height <= width) return [];
  return scene.layers.flatMap((layer) => {
    if (layer.type !== "shape" || layer.shape !== "rect" || layer.fill === "none") return [];
    const box = layerBox(layer, scene.durationMs * SETTLED.at(-1)!, width, height);
    return box && box.w >= width * FULL_WIDTH && box.y >= height * LOWER_PART && box.y + box.h >= height * TO_THE_EDGE ? [layer.id] : [];
  });
}
