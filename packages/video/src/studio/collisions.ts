import type { Layer, Scene } from "@jarvis/contracts";
import { layerBox, overlap, type Box } from "./caption-lane.js";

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
