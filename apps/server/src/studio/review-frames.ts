import type { Scene, StudioPlan } from "@jarvis/contracts";
import { evalTrack } from "@jarvis/video/studio";

const MAX_FRAMES = 16;
const STEP_MS = 60;
const PENDING = 1;
const MOVING = 3;
/** The stretches of a scene a still comes from, as fractions of it: the last one shows it complete. */
const WINDOWS = { 1: [[0.6, 0.95]], 2: [[0.35, 0.6], [0.7, 0.95]], 3: [[0.25, 0.45], [0.5, 0.7], [0.75, 0.95]] } as const;

/** How unfinished a scene looks at one instant: texts still appearing or yet to come, and layers fading. */
function unfinished(scene: Scene, tMs: number): number {
  let cost = 0;
  for (const layer of scene.layers) {
    const from = layer.fromMs ?? 0;
    if (layer.toMs !== undefined && tMs >= layer.toMs) continue;
    if (layer.type === "text") {
      const units = layer.reveal === "none" ? 0 : layer.reveal.startsWith("words") || layer.reveal.startsWith("slide") || layer.reveal === "fade" ? layer.text.split(/\s+/).length : layer.text.length;
      const done = units === 0 ? from : from + (units - 1) * layer.staggerMs + layer.revealMs;
      if (tMs < from) cost += PENDING;
      else if (tMs < done) cost += MOVING;
    }
    const opacity = evalTrack(layer.opacity, tMs, 1);
    if (tMs >= from && opacity > 0.02 && Math.abs(evalTrack(layer.opacity, tMs + STEP_MS, 1) - opacity) > 0.01) cost += MOVING;
  }
  return cost;
}

/** The instants to look at, in milliseconds of the whole video: every scene has at least one, taken where it is settled and not in the middle of an entrance. */
export function reviewMoments(plan: StudioPlan): { sceneId: string; atMs: number }[] {
  const count = plan.scenes.length;
  const most = count * 3 <= MAX_FRAMES ? 3 : count * 2 <= MAX_FRAMES ? 2 : 1;
  const moments: { sceneId: string; atMs: number }[] = [];
  let cursor = 0;
  for (const scene of plan.scenes) {
    const end = scene.durationMs - (scene.transitionOut?.ms ?? 0);
    const windows = WINDOWS[(scene.durationMs > 2200 ? most : 1) as 1 | 2 | 3];
    for (const [from, to] of windows) {
      let best = { atMs: 0, cost: Infinity };
      for (let t = Math.min(end, scene.durationMs * from); t <= Math.min(end, scene.durationMs * to); t += STEP_MS) {
        const cost = unfinished(scene, t);
        if (cost <= best.cost) best = { atMs: t, cost };
      }
      moments.push({ sceneId: scene.id, atMs: Math.round(cursor + best.atMs) });
    }
    cursor += scene.durationMs;
  }
  return moments.slice(0, MAX_FRAMES * 2);
}
