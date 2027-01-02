import type { Cue, Layer, Scene } from "@jarvis/contracts";
import type { SceneWord } from "@jarvis/video/studio";

const LEAD_MS = 90;

function plain(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]/gu, "");
}

function wordStart(words: SceneWord[], target: string): number | undefined {
  const wanted = plain(target);
  if (!wanted) return undefined;
  return words.find((word) => plain(word.text) === wanted)?.fromMs ?? words.find((word) => plain(word.text).startsWith(wanted))?.fromMs;
}

/** Shifts every time inside a value: the keys of a track, a notification's span, an orbit's span. */
function shifted(value: unknown, delta: number): unknown {
  if (Array.isArray(value)) return value.map((item) => shifted(item, delta));
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    if ((key === "t" || key === "fromMs" || key === "toMs" || key === "startMs" || key === "endMs") && typeof item === "number") out[key] = Math.max(0, Math.round(item + delta));
    else out[key] = shifted(item, delta);
  }
  return out;
}

/**
 * Lets a layer or an effect that names a word of the narration start when that word is said: the
 * layer's own times count from that moment, so a title lands on the word that names it.
 */
export function anchorToWords(scene: Scene, words: SceneWord[]): Scene {
  if (words.length === 0) return scene;
  const layers = scene.layers.map((layer): Layer => {
    if (!layer.atWord || layer.type === "board") return layer;
    const at = wordStart(words, layer.atWord);
    if (at === undefined) return layer;
    const start = Math.max(0, Math.min(scene.durationMs - 300, at - LEAD_MS));
    const moved = shifted(layer, start - (layer.fromMs ?? 0)) as Layer;
    return { ...moved, fromMs: start, ...(layer.toMs !== undefined ? { toMs: Math.min(scene.durationMs, Math.max(start + 300, layer.toMs + start - (layer.fromMs ?? 0))) } : {}) };
  });
  const cues = scene.cues.map((cue): Cue => {
    if (!cue.atWord) return cue;
    const at = wordStart(words, cue.atWord);
    return at === undefined ? cue : { ...cue, atMs: Math.max(0, Math.min(scene.durationMs - 60, Math.round(at - 20))) };
  });
  return { ...scene, layers, cues };
}
