import { STUDIO_SIZES, type Layer, type Scene, type StudioPlan } from "@jarvis/contracts";
import { boardParts } from "@jarvis/contracts";
import { boardTimes, captionGroups, captionLimits, evalTrack, groupAt, momentMs, type SceneWord } from "@jarvis/video/studio";
import { isBoard } from "./layer-texts.js";

const MAX_FRAMES = 16;
const STEP_MS = 60;
const OPENING_MS = 400;
const PENDING = 1;
const MOVING = 3;
/** What a part of a board takes to settle once its moment comes. */
const ARRIVING_MS = 600;
/** A still taken this close to a change of caption may show the other one. */
const EDGE_MS = 150;
const ON_EDGE = 10;
/** The stretches of a scene a still comes from, as fractions of it: the last one shows it complete. */
const WINDOWS = { 1: [[0.6, 0.95]], 2: [[0.35, 0.6], [0.7, 0.95]], 3: [[0.25, 0.45], [0.5, 0.7], [0.75, 0.95]] } as const;

/** How unfinished a scene looks at one instant: texts still appearing or yet to come, and layers fading. */
function unfinished(scene: Scene, tMs: number, words: readonly SceneWord[]): number {
  let cost = 0;
  for (const at of scene.layers.filter(isBoard).flatMap((board) => boardTimes(board, words))) cost += tMs < at ? PENDING : tMs < at + ARRIVING_MS ? MOVING : 0;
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

/** How far something has to go, as a part of the frame, to be a trip someone follows with their eyes. */
const TRIP = 0.2;
const MAX_EVENTS = 6;

interface Trip {
  layer: Layer;
  fromMs: number;
  toMs: number;
  way: string;
  length: number;
}

interface Happening {
  atMs: number;
  what: string;
}

const place = (layer: Layer, tMs: number) => ({ x: evalTrack(layer.x, tMs, 0.5), y: evalTrack(layer.y, tMs, 0.5) });
const inFrame = (point: { x: number; y: number }) => point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
const nameOf = (layer: Layer) => (layer.type === "text" ? `«${layer.text.slice(0, 40)}»` : "un dibujo");

/** The longest way a layer goes across the frame while it is seen; something that only comes in from outside is an entrance. */
function tripOf(scene: Scene, layer: Layer): Trip | undefined {
  if (layer.orbit) return undefined;
  const from = layer.fromMs ?? 0;
  const to = Math.min(scene.durationMs, layer.toMs ?? scene.durationMs);
  const keys = [layer.x, layer.y].flatMap((track) => (Array.isArray(track) ? track.map((key) => key.t) : []));
  const times = [...new Set([from, ...keys.filter((t) => t > from && t < to), to])].toSorted((a, b) => a - b);
  const still = (a: number, b: number) => place(layer, a).x === place(layer, b).x && place(layer, a).y === place(layer, b).y;
  let best: Trip | undefined;
  for (let i = 0; i < times.length - 1; i += 1) {
    if (still(times[i]!, times[i + 1]!)) continue;
    let end = i + 1;
    while (end < times.length - 1 && !still(times[end]!, times[end + 1]!)) end += 1;
    const [fromMs, toMs] = [times[i]!, times[end]!];
    const [a, b] = [place(layer, fromMs), place(layer, toMs)];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const length = Math.hypot(dx, dy);
    const seen = evalTrack(layer.opacity, (fromMs + toMs) / 2, 1) > 0.1;
    if (seen && inFrame(a) && inFrame(b) && length >= TRIP && length > (best?.length ?? 0)) {
      const way = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? "de izquierda a derecha" : "de derecha a izquierda") : dy > 0 ? "de arriba abajo" : "de abajo arriba";
      best = { layer, fromMs, toMs, way, length };
    }
    i = end - 1;
  }
  return best;
}

/** When something is halfway through its trip. */
function halfway({ layer, fromMs, toMs }: Trip): number {
  const [a, b] = [place(layer, fromMs), place(layer, toMs)];
  const lag = (tMs: number) => {
    const { x, y } = place(layer, tMs);
    return Math.abs(Math.hypot(x - a.x, y - a.y) - Math.hypot(x - b.x, y - b.y));
  };
  let best = fromMs;
  for (let t = fromMs; t <= toMs; t += STEP_MS) if (lag(t) < lag(best)) best = t;
  return best;
}

/** What moves, comes in and goes away in a scene, in order: what stills cannot show. */
function happenings(scene: Scene, trips: readonly Trip[], words: readonly SceneWord[]): Happening[] {
  const named = trips.filter((trip) => trip.layer.type === "text");
  const moved = (named.length > 0 ? named : trips.slice(0, 1)).map((trip) => ({ atMs: trip.toMs, what: `${nameOf(trip.layer)} viajó ${trip.way}` }));
  const changed = scene.layers.flatMap((layer) => {
    if (layer.type !== "text") return [];
    return [
      ...((layer.fromMs ?? 0) > 0 ? [{ atMs: layer.fromMs!, what: `entró ${nameOf(layer)}` }] : []),
      ...(layer.toMs !== undefined && layer.toMs < scene.durationMs ? [{ atMs: layer.toMs, what: `salió ${nameOf(layer)}` }] : []),
    ];
  });
  const arranged = scene.layers.filter(isBoard).flatMap(boardParts).flatMap((part) => {
    const name = part.k === "text" || part.k === "label" ? `«${part.t.replace(/[{}]/g, "").slice(0, 40)}»` : part.k === "image" ? "una foto" : part.k === "screen" ? "una pantalla" : undefined;
    const at = (moment: typeof part.in) => (moment === undefined ? undefined : momentMs(moment, words));
    const [entered, left] = [at(part.in), at(part.out)];
    return name ? [...(entered ? [{ atMs: entered, what: `entró ${name}` }] : []), ...(left === undefined ? [] : [{ atMs: left, what: `salió ${name}` }])] : [];
  });
  return [...moved, ...changed, ...arranged].toSorted((a, b) => a.atMs - b.atMs);
}

export interface ReviewMoment {
  sceneId: string;
  atMs: number;
  /** The caption on screen at that instant, empty when none belongs there; absent when it is not known or is changing right then. */
  caption?: string;
  /** True for the first thing anyone sees: the cover of the video. */
  opening?: true;
  /** What is halfway through a trip at that instant. */
  moving?: string;
  /** What moved, came in or went away since the still before it of the same scene. */
  since?: string[];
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
 * middle of an entrance. A scene where something crosses the frame is also seen halfway through it. With the words of each scene, the ones with captions are also seen while somebody speaks.
 */
export function reviewMoments(plan: StudioPlan, words?: readonly (readonly SceneWord[])[]): ReviewMoment[] {
  const count = plan.scenes.length;
  const most = count * 3 <= MAX_FRAMES ? 3 : count * 2 <= MAX_FRAMES ? 2 : 1;
  const moments: ReviewMoment[] = [];
  let cursor = 0;
  for (const [index, scene] of plan.scenes.entries()) {
    const trips = scene.layers.flatMap((layer) => tripOf(scene, layer) ?? []).toSorted((a, b) => b.length - a.length);
    const longest = trips.find((trip) => trip.layer.type === "text") ?? trips[0];
    const passing = longest && halfway(longest);
    const events = happenings(scene, trips, words?.[index] ?? []);
    const caption = captionAt(plan, scene, words?.[index] ?? []);
    const steady = (tMs: number) => caption(tMs - EDGE_MS) === caption(tMs) && caption(tMs + EDGE_MS) === caption(tMs);
    const captionNote = (tMs: number) => (words && steady(tMs) ? { caption: caption(tMs) } : {});
    const settled = (from: number, to: number, fits: (tMs: number) => boolean = () => true) => {
      let best: { atMs: number; cost: number } | undefined;
      for (let t = from; t <= to; t += STEP_MS) {
        const cost = fits(t) ? unfinished(scene, t, words?.[index] ?? []) + (steady(t) ? 0 : ON_EDGE) : Infinity;
        if (cost < Infinity && cost <= (best?.cost ?? Infinity)) best = { atMs: t, cost };
      }
      return best?.atMs;
    };
    const end = scene.durationMs - (scene.transitionOut?.ms ?? 0);
    const windows = WINDOWS[(scene.durationMs > 2200 ? most : 1) as 1 | 2 | 3];
    const times = windows.map(([from, to]) => settled(Math.min(end, scene.durationMs * from), Math.min(end, scene.durationMs * to)) ?? 0);
    const speaking = times.some(caption) ? undefined : settled(0, end, (tMs) => caption(tMs) !== "");
    if (index === 0) moments.push({ sceneId: scene.id, atMs: OPENING_MS, opening: true, ...captionNote(OPENING_MS) });
    let before = 0;
    for (const t of [...new Set([...times, ...(speaking === undefined ? [] : [speaking]), ...(passing === undefined ? [] : [passing])])].toSorted((a, b) => a - b)) {
      const since = events.filter((event) => event.atMs > before && event.atMs <= t).slice(0, MAX_EVENTS).map((event) => event.what);
      moments.push({
        sceneId: scene.id,
        atMs: Math.round(cursor + t),
        ...captionNote(t),
        ...(longest && t === passing ? { moving: `${nameOf(longest.layer)}, ${longest.way}` } : {}),
        ...(since.length > 0 ? { since } : {}),
      });
      before = t;
    }
    cursor += scene.durationMs;
  }
  return moments.slice(0, MAX_FRAMES * 2);
}
