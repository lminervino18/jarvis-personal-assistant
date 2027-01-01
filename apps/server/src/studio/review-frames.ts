import { STUDIO_SIZES, type Scene, type StudioPlan } from "@jarvis/contracts";
import { captionGroups, captionLimits, evalTrack, groupAt, type SceneWord } from "@jarvis/video/studio";

const MAX_FRAMES = 16;
const STEP_MS = 60;
const OPENING_MS = 400;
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

export interface ReviewMoment {
  sceneId: string;
  atMs: number;
  /** The caption on screen at that instant, empty when none belongs there; absent when the timing of the voice is not known. */
  caption?: string;
  /** True for the first thing anyone sees: the cover of the video. */
  opening?: true;
}

/** What the captions of a scene say at one of its instants. */
function captionAt(plan: StudioPlan, scene: Scene, words: readonly SceneWord[]): (tMs: number) => string {
  if (!plan.captions.enabled || scene.captions === false || words.length === 0) return () => "";
  const { width, height } = STUDIO_SIZES[plan.format];
  const groups = captionGroups([...words], captionLimits(height > width));
  const shown = (tMs: number) => groupAt(groups, tMs)?.words.filter((word) => plan.captions.style !== "word" || tMs >= word.fromMs) ?? [];
  return (tMs) => shown(tMs).map((word) => word.text).join(" ");
}

/**
 * The instants to look at, in milliseconds of the whole video: every scene has at least one, taken where it is settled and not in the
 * middle of an entrance. With the words of each scene, the ones with captions are also seen while somebody speaks.
 */
export function reviewMoments(plan: StudioPlan, words?: readonly (readonly SceneWord[])[]): ReviewMoment[] {
  const count = plan.scenes.length;
  const most = count * 3 <= MAX_FRAMES ? 3 : count * 2 <= MAX_FRAMES ? 2 : 1;
  const moments: ReviewMoment[] = [];
  let cursor = 0;
  for (const [index, scene] of plan.scenes.entries()) {
    const caption = captionAt(plan, scene, words?.[index] ?? []);
    const settled = (from: number, to: number, fits: (tMs: number) => boolean = () => true) => {
      let best: { atMs: number; cost: number } | undefined;
      for (let t = from; t <= to; t += STEP_MS) {
        const cost = fits(t) ? unfinished(scene, t) : Infinity;
        if (cost < Infinity && cost <= (best?.cost ?? Infinity)) best = { atMs: t, cost };
      }
      return best?.atMs;
    };
    const end = scene.durationMs - (scene.transitionOut?.ms ?? 0);
    const windows = WINDOWS[(scene.durationMs > 2200 ? most : 1) as 1 | 2 | 3];
    const times = windows.map(([from, to]) => settled(Math.min(end, scene.durationMs * from), Math.min(end, scene.durationMs * to)) ?? 0);
    const speaking = times.some(caption) ? undefined : settled(0, end, (tMs) => caption(tMs) !== "");
    if (index === 0) moments.push({ sceneId: scene.id, atMs: OPENING_MS, opening: true, ...(words ? { caption: caption(OPENING_MS) } : {}) });
    for (const t of [...times, ...(speaking === undefined ? [] : [speaking])].toSorted((a, b) => a - b)) {
      moments.push({ sceneId: scene.id, atMs: Math.round(cursor + t), ...(words ? { caption: caption(t) } : {}) });
    }
    cursor += scene.durationMs;
  }
  return moments.slice(0, MAX_FRAMES * 2);
}
