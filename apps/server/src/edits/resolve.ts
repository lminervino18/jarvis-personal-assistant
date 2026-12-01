import { placePicture, type EditCaption, type EditClip, type EditFocus, type EditGraphic, type EditTimeline, type EditZoom } from "@jarvis/video/edit";
import { voiceTurns, wordSimilarity, type SfxKind, type Span, type TimedWord } from "./audio.js";
import { FORMATS, type Anchor, type EditPlan, type PlanClip, type PlanGraphic } from "./edit-plan.js";
import type { Asset, FacePoint, Material } from "./material.js";

const PRE_ROLL = 0.06;
/** Share of the height each kind of graphic covers, to keep subtitles off it. */
const GRAPHIC_BAND: Record<PlanGraphic["kind"], number> = { titulo: 0.14, dato: 0.2, texto: 0.12, "lower-third": 0.1, lista: 0.32, cta: 0.08, emoji: 0.12, logo: 0.06 };
const bandOf = (kind: string) => GRAPHIC_BAND[kind as PlanGraphic["kind"]] ?? 0.12;
/** Words a subtitle block should not end on, so a line never hangs on «del» or «y». */
const DANGLING = new Set(["a", "al", "con", "de", "del", "el", "en", "la", "las", "lo", "los", "mi", "para", "por", "que", "se", "su", "sus", "te", "tu", "un", "una", "y", "o", "me", "le", "les", "es", "muy", "más"]);
const POST_ROLL = 0.12;
const JOIN_GAP = 0.35;
const MAX_SECONDS = 600;

/** A plan that cannot be made as written; the planner gets the problems to fix them. */
export class PlanError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join(" "));
  }
}

export interface PicturePart {
  clipId: string;
  source: string;
  from: number;
  to: number;
  speed: number;
  look: PlanClip["look"];
  still: boolean;
  /** The whole picture over a blurred copy of itself, composed at the size of the frame. */
  fit: boolean;
  file: string;
}

export interface VoicePart {
  source: string;
  from: number;
  to: number;
  at: number;
  speed: number;
  gainDb: number;
  fadeIn: boolean;
  fadeOut: boolean;
  /** Speech inside the part, in seconds from its start, to level it by what is said. */
  speech: Span[];
}

export interface MusicPart {
  source: string;
  at: number;
  seconds: number;
  trackStart: number;
  levelDb: number;
  underVoiceDb: number;
  fadeIn: number;
  fadeOut?: number;
}

export interface SfxPart {
  kind: SfxKind;
  at: number;
  gainDb: number;
  variant: number;
}

export interface ResolvedEdit {
  timeline: EditTimeline;
  pictures: PicturePart[];
  voice: VoicePart[];
  music: MusicPart[];
  sfx: SfxPart[];
  /** When someone speaks in the result, for the music to step aside. */
  speech: Span[];
  duration: number;
  srt: string;
  warnings: string[];
}

interface Placed {
  clip: PlanClip;
  asset: Asset;
  in: number;
  out: number;
  freeze: number;
  tail: number;
  at: number;
  joinsPrevious: boolean;
  joinsNext: boolean;
  fit: boolean;
}

/** Filling the frame with a source enlarged more than this looks blurred; such clips are shown whole. */
const MAX_COVER_SCALE = 3;

const span = (clip: Placed) => (clip.out - clip.in) / clip.clip.speed + clip.freeze;

/** Moves a clip's start out of a word, keeping 60 ms before the first word it plays. */
export function snapIn(words: readonly TimedWord[], t: number): number {
  const index = words.findIndex((word) => word.start < t && t < word.end);
  const inside = words[index];
  if (inside) {
    if (t <= (inside.start + inside.end) / 2) return Math.max(words[index - 1]?.end ?? 0, inside.start - PRE_ROLL);
    const next = words[index + 1];
    return next ? Math.max(inside.end, next.start - PRE_ROLL) : inside.end;
  }
  const next = words.find((word) => word.start >= t);
  const previous = words.findLast((word) => word.end <= t);
  if (next && next.start - t < PRE_ROLL) return Math.max(previous?.end ?? 0, next.start - PRE_ROLL);
  return t;
}

/** Moves a clip's end out of a word, keeping 120 ms after the last word it plays. */
export function snapOut(words: readonly TimedWord[], t: number, duration: number): number {
  const index = words.findIndex((word) => word.start < t && t < word.end);
  const inside = words[index];
  if (inside) {
    if (t >= (inside.start + inside.end) / 2) return Math.min(words[index + 1]?.start ?? duration, inside.end + POST_ROLL, duration);
    const previous = words[index - 1];
    return previous ? Math.min(inside.start, previous.end + POST_ROLL) : inside.start;
  }
  const previous = words.findLast((word) => word.end <= t);
  const next = words.find((word) => word.start >= t);
  if (previous && t - previous.end < POST_ROLL) return Math.min(next?.start ?? duration, previous.end + POST_ROLL, duration);
  return t;
}

/** Words a cut goes through: what the check before every render looks for. */
export function cutWords(clips: readonly { asset: Asset; in: number; out: number; joinsPrevious: boolean; joinsNext: boolean }[]): string[] {
  const problems: string[] = [];
  for (const clip of clips) {
    for (const word of clip.asset.words) {
      if (!clip.joinsPrevious && word.start < clip.in - 0.005 && word.end > clip.in + 0.005) problems.push(`«${word.text}» queda cortada al empezar un clip de ${clip.asset.id} (${clip.in.toFixed(2)} s)`);
      if (!clip.joinsNext && word.start < clip.out - 0.005 && word.end > clip.out + 0.005) problems.push(`«${word.text}» queda cortada al terminar un clip de ${clip.asset.id} (${clip.out.toFixed(2)} s)`);
    }
  }
  return problems;
}

function faceAt(faces: readonly FacePoint[], t: number): FacePoint | undefined {
  const after = faces.findIndex((face) => face.t >= t);
  const next = faces[after];
  const previous = after === -1 ? faces.at(-1) : faces[after - 1];
  if (!previous && !next) return undefined;
  if (!previous || !next) {
    const only = (previous ?? next) as FacePoint;
    return Math.abs(only.t - t) <= 1 ? only : undefined;
  }
  if (next.t - previous.t > 2) return Math.abs(previous.t - t) < Math.abs(next.t - t) && Math.abs(previous.t - t) <= 1 ? previous : Math.abs(next.t - t) <= 1 ? next : undefined;
  const k = (t - previous.t) / Math.max(0.001, next.t - previous.t);
  return { t, x: previous.x + (next.x - previous.x) * k, y: previous.y + (next.y - previous.y) * k, w: previous.w + (next.w - previous.w) * k, h: previous.h + (next.h - previous.h) * k };
}

class Resolver {
  private readonly problems: string[] = [];
  private readonly warnings: string[] = [];
  private readonly fps: number;
  private readonly size: { width: number; height: number };
  private placed: Placed[] = [];
  private music: MusicPart[] = [];
  private total = 0;

  constructor(
    private readonly plan: EditPlan,
    private readonly material: Material,
  ) {
    this.fps = plan.fps;
    this.size = FORMATS[plan.format];
  }

  run(): ResolvedEdit {
    this.placeClips();
    this.fail();
    this.position();
    this.placeMusic();
    if (this.plan.snapToBeat && this.music.length) {
      this.snapCutsToBeats();
      this.position();
      this.placeMusic();
    }
    const problems = cutWords(this.placed);
    if (problems.length) throw new PlanError(problems);
    if (this.total > MAX_SECONDS) throw new PlanError([`El video dura ${Math.round(this.total)} s; el máximo es ${MAX_SECONDS} s.`]);
    const clips = this.placed.map((clip, index) => this.editClip(clip, index));
    const graphics = this.graphics(clips);
    const captions = this.captions(clips, graphics);
    const sfx = this.sfx();
    this.fail();
    const frames = this.frame(this.total);
    const timeline: EditTimeline = {
      width: this.size.width,
      height: this.size.height,
      fps: this.fps,
      durationInFrames: Math.max(1, frames),
      clips,
      captions,
      captionStyle: this.plan.subtitles.style,
      graphics,
      ...(this.plan.endCard ? { endCard: { from: this.frame(this.total - this.plan.endCard.seconds), text: this.plan.endCard.text } } : {}),
      brand: { colors: this.plan.brand.colors, ...(this.plan.brand.logo ? { logo: this.logoFile(this.plan.brand.logo) } : {}) },
      safe: this.plan.format === "9:16" ? { top: 220, right: 100, bottom: 360, left: 60 } : { top: 64, right: 64, bottom: 64, left: 64 },
    };
    return {
      timeline,
      pictures: this.placed.map((clip) => ({ clipId: clip.clip.id, source: clip.asset.id, from: clip.in, to: clip.out, speed: clip.clip.speed, look: clip.clip.look, still: clip.asset.kind === "image", fit: clip.fit, file: this.pictureFile(clip.clip.id, clip.asset.kind === "image") })),
      voice: this.voice(),
      music: this.music,
      sfx,
      speech: this.speech(),
      duration: this.total,
      srt: toSrt(captions, this.fps),
      warnings: this.warnings,
    };
  }

  private fail(): void {
    if (this.problems.length) throw new PlanError([...this.problems]);
  }

  private frame(seconds: number): number {
    return Math.round(seconds * this.fps);
  }

  private pictureFile(clipId: string, still: boolean): string {
    return `clip-${clipId.replace(/[^a-zA-Z0-9_-]/g, "_")}.${still ? "jpg" : "mp4"}`;
  }

  private logoFile(id: string): string | undefined {
    const asset = this.material.assets.find((candidate) => candidate.id === id);
    if (asset?.kind !== "image") {
      this.problems.push(`El logo «${id}» no es una imagen del material.`);
      return undefined;
    }
    return `logo-${asset.id}.png`;
  }

  private placeClips(): void {
    const ids = new Set<string>();
    for (const clip of this.plan.clips) {
      if (ids.has(clip.id)) this.problems.push(`Hay dos clips con el id «${clip.id}».`);
      ids.add(clip.id);
      const asset = this.material.assets.find((candidate) => candidate.id === clip.source);
      if (!asset || asset.kind === "audio") {
        this.problems.push(`El clip «${clip.id}» usa «${clip.source}», que no es un video ni una foto del material.`);
        continue;
      }
      const still = asset.kind === "image";
      const out = still ? clip.out : Math.min(clip.out, asset.duration);
      if (clip.in >= out - 0.05) {
        this.problems.push(`El clip «${clip.id}» empieza en ${clip.in} s y termina en ${clip.out} s de ${asset.id}, que dura ${asset.duration.toFixed(1)} s.`);
        continue;
      }
      const snappedIn = still ? clip.in : snapIn(asset.words, clip.in);
      const snappedOut = still ? out : snapOut(asset.words, out, asset.duration);
      const tail = clip.freeze?.audioTail && clip.speed === 1 && !still ? Math.min(clip.freeze.seconds, asset.duration - snappedOut) : 0;
      const cover = Math.max(this.size.width / asset.width, this.size.height / asset.height);
      const fit = clip.framing.mode === "fit" || cover > MAX_COVER_SCALE;
      if (fit && clip.framing.mode !== "fit") this.warnings.push(`«${clip.id}»: llenar el cuadro lo agrandaba ${cover.toFixed(1)}×; lo puse entero sobre un fondo desenfocado.`);
      this.placed.push({ clip, asset, in: snappedIn, out: Math.max(snappedOut, snappedIn + 0.1), freeze: clip.freeze?.seconds ?? 0, tail, at: 0, joinsPrevious: false, joinsNext: false, fit });
    }
    for (let index = 0; index + 1 < this.placed.length; index += 1) {
      const current = this.placed[index] as Placed;
      const next = this.placed[index + 1] as Placed;
      const sameTake = current.asset.id === next.asset.id && current.asset.kind === "video" && !current.freeze && current.clip.speed === next.clip.speed;
      if (sameTake && Math.abs(current.out - next.in) <= JOIN_GAP && current.clip.transition !== "dissolve" && next.clip.transition === "cut") {
        current.out = next.in;
        current.joinsNext = true;
        next.joinsPrevious = true;
      }
    }
  }

  private position(): void {
    let at = 0;
    for (const clip of this.placed) {
      clip.at = at;
      at += span(clip);
    }
    this.total = at + (this.plan.endCard?.seconds ?? 0);
  }

  private placeMusic(): void {
    this.music = [];
    for (const part of this.plan.music) {
      const asset = this.material.assets.find((candidate) => candidate.id === part.source);
      if (!asset || asset.kind === "image") {
        this.problems.push(`La música usa «${part.source}», que no es un audio ni un video del material.`);
        continue;
      }
      const from = this.anchor(part.from, false);
      const to = Math.min(this.anchor(part.to, false), from + Math.max(0, asset.duration - part.trackStart));
      if (to - from < 0.5) {
        this.problems.push(`La música «${part.source}» no tiene lugar entre ${String(part.from)} y ${String(part.to)}.`);
        continue;
      }
      this.music.push({ source: asset.id, at: from, seconds: to - from, trackStart: part.trackStart, levelDb: part.levelDb, underVoiceDb: part.underVoiceDb, fadeIn: part.fadeIn, ...(part.fadeOut !== undefined ? { fadeOut: part.fadeOut } : {}) });
    }
    this.fail();
  }

  /** Beats of the music in seconds of the result, with the drop the beat anchors count from. */
  private beatGrid(): { beats: number[]; drop: number } | undefined {
    const first = this.music[0];
    const shape = first ? this.material.assets.find((asset) => asset.id === first.source)?.music : undefined;
    if (!first || !shape) return undefined;
    const beats = shape.beats.filter((beat) => beat >= first.trackStart && beat <= first.trackStart + first.seconds).map((beat) => first.at + beat - first.trackStart);
    if (!beats.length) return undefined;
    const dropTrack = shape.drops.find((drop) => drop >= first.trackStart && drop <= first.trackStart + first.seconds);
    const dropAt = dropTrack === undefined ? (beats[0] as number) : first.at + dropTrack - first.trackStart;
    const drop = beats.reduce((best, beat, index) => (Math.abs(beat - dropAt) < Math.abs((beats[best] as number) - dropAt) ? index : best), 0);
    return { beats, drop };
  }

  private snapCutsToBeats(): void {
    const grid = this.beatGrid();
    if (!grid) return;
    const halves = grid.beats.flatMap((beat, index) => [beat, ...(grid.beats[index + 1] !== undefined ? [(beat + (grid.beats[index + 1] as number)) / 2] : [])]);
    for (const clip of this.placed.slice(0, -1)) {
      if (clip.joinsNext) continue;
      const cut = clip.at + span(clip);
      const nearest = halves.reduce((best, half) => (Math.abs(half - cut) < Math.abs(best - cut) ? half : best), Infinity);
      const delta = nearest - cut;
      if (!(delta >= -0.04 && delta <= 0.2)) continue;
      if (clip.freeze > 0) {
        if (clip.freeze + delta >= 0.1) clip.freeze += delta;
      } else if (clip.asset.kind === "image") {
        clip.out += delta;
      } else {
        const out = clip.out + delta * clip.clip.speed;
        const cutsWord = clip.asset.words.some((word) => word.start < Math.max(out, clip.out) + 0.005 && word.end > Math.min(out, clip.out) - (delta < 0 ? 0.03 : 0));
        if (!cutsWord && out <= clip.asset.duration && out > clip.in + 0.1) clip.out = out;
      }
      this.position();
    }
  }

  /** A second of the result for an anchor; `beats` is false while the music itself is being placed. */
  private anchor(anchor: Anchor, beats = true): number {
    if (typeof anchor === "number") return Math.min(anchor, this.total);
    const match = /^(.*?)(?<!:)([+-]\d+(?:\.\d+)?)?$/.exec(anchor.trim());
    const base = (match?.[1] ?? anchor).trim();
    const offset = Number(match?.[2] ?? 0);
    const value = this.anchorBase(base, beats);
    if (value === undefined) {
      this.problems.push(`No encuentro el punto «${anchor}».`);
      return 0;
    }
    return Math.max(0, Math.min(this.total, value + offset));
  }

  private anchorBase(base: string, beats: boolean): number | undefined {
    if (base === "start") return 0;
    if (base === "end") return this.total;
    if (/^\d+(\.\d+)?$/.test(base)) return Number(base);
    const clip = /^clip:([^:]+)(:end)?$/.exec(base);
    if (clip) {
      const placed = this.placed.find((candidate) => candidate.clip.id === clip[1]);
      return placed ? placed.at + (clip[2] ? span(placed) : 0) : undefined;
    }
    const beat = /^beat:(-?\d+(?:\.\d+)?)$/.exec(base);
    if (beat) {
      const grid = beats ? this.beatGrid() : undefined;
      if (!grid) return undefined;
      const position = grid.drop + Number(beat[1]);
      const lower = Math.floor(position);
      const at = (index: number) => grid.beats[Math.max(0, Math.min(grid.beats.length - 1, index))] as number;
      return at(lower) + (at(lower + 1) - at(lower)) * (position - lower);
    }
    const word = /^(.+)@(\d+(?:\.\d+)?)(:end)?$/.exec(base);
    if (word) return this.wordTime(word[1] as string, Number(word[2]), Boolean(word[3]));
    return undefined;
  }

  private wordTime(text: string, near: number, end: boolean): number | undefined {
    for (const clip of this.placed) {
      if (near < clip.in - 3 || near > clip.out + clip.tail + 3) continue;
      const found = clip.asset.words
        .filter((word) => wordSimilarity(word.text, text) >= 0.7 && word.start >= clip.in - 0.05 && word.end <= clip.out + clip.tail + 0.05 && Math.abs(word.start - near) <= 3)
        .sort((a, b) => wordSimilarity(b.text, text) - wordSimilarity(a.text, text) || Math.abs(a.start - near) - Math.abs(b.start - near))[0];
      if (found) return clip.at + ((end ? found.end : found.start) - clip.in) / clip.clip.speed;
    }
    return undefined;
  }

  private editClip(clip: Placed, index: number): EditClip {
    const moving = Math.max(1, this.frame((clip.out - clip.in) / clip.clip.speed));
    const from = this.frame(clip.at);
    const framing = clip.clip.framing;
    const focus: EditFocus[] = [];
    for (let frame = 0; frame <= moving; frame += Math.max(1, Math.round(this.fps / 2))) focus.push({ frame, ...this.focusAt(clip, clip.in + (frame / this.fps) * clip.clip.speed) });
    const last = focus.at(-1);
    if (last && last.frame < moving) focus.push({ ...this.focusAt(clip, clip.out), frame: moving });
    const zoom: EditZoom[] = [{ frame: 0, value: framing.zoom }];
    if (framing.push) zoom.push({ frame: moving + (clip.freeze ? this.frame(clip.freeze) : 0), value: framing.push });
    for (const punch of clip.clip.punchIns) {
      const start = this.frame(this.anchor(punch.at)) - from;
      const stop = punch.until === undefined ? moving : this.frame(this.anchor(punch.until)) - from;
      if (start < 0 || start >= moving) continue;
      zoom.push({ frame: start, value: punch.zoom, step: true }, { frame: Math.max(start + 1, Math.min(stop, moving)), value: framing.zoom, step: true });
    }
    zoom.sort((a, b) => a.frame - b.frame);
    const maxZoom = Math.max(...zoom.map((key) => key.value));
    const source = { width: clip.asset.width, height: clip.asset.height };
    const scale = clip.fit ? Math.min(this.size.width / source.width, this.size.height / source.height) * maxZoom : placePicture(this.size, source, { x: 0.5, y: 0.5 }, maxZoom).scale;
    if (scale > 1.6) this.warnings.push(`El clip «${clip.clip.id}» se agranda ${scale.toFixed(1)}× sobre el original y puede verse blando.`);
    if (clip.asset.lowQuality && index === 0) this.warnings.push(`${clip.asset.name}: ${clip.asset.lowQuality}`);
    return {
      file: this.pictureFile(clip.clip.id, clip.asset.kind === "image"),
      still: clip.asset.kind === "image",
      sourceWidth: clip.fit ? this.size.width : clip.asset.width,
      sourceHeight: clip.fit ? this.size.height : clip.asset.height,
      from,
      frames: moving,
      freezeFrames: this.frame(clip.freeze),
      focus,
      zoom,
      transition: index === 0 && clip.clip.transition === "dissolve" ? "fade" : clip.clip.transition,
      transitionFrames: clip.clip.transition === "cut" ? 0 : Math.round(this.fps * 0.4),
      blackAndWhite: clip.clip.look === "bw",
    };
  }

  private focusAt(clip: Placed, t: number): { x: number; y: number } {
    const framing = clip.clip.framing;
    if (clip.fit) return { x: 0.5, y: 0.5 };
    if (framing.mode === "fixed") return { x: framing.x ?? 0.5, y: framing.y ?? 0.5 };
    if (framing.mode === "action") {
      const action = faceAt(clip.asset.motion ?? [], t);
      return action ? { x: action.x, y: Math.min(0.75, Math.max(0.25, action.y)) } : { x: 0.5, y: 0.5 };
    }
    const face = framing.mode === "face" ? faceAt(clip.asset.faces, t) : undefined;
    return face ? { x: face.x, y: Math.min(1, face.y + 0.08) } : { x: 0.5, y: 0.45 };
  }

  /** The face boxes on screen during a stretch of the result, as fractions of the frame. */
  private facesOnScreen(clips: readonly EditClip[], from: number, to: number): { top: number; bottom: number }[] {
    const boxes: { top: number; bottom: number }[] = [];
    for (const frame of [from, Math.round((from + to) / 2), to]) {
      const index = clips.findIndex((clip) => frame >= clip.from && frame < clip.from + clip.frames + clip.freezeFrames);
      const clip = clips[index];
      const placed = this.placed[index];
      if (!clip || !placed) continue;
      if (placed.fit) {
        const shown = Math.min(1, (this.size.width / placed.asset.width) * placed.asset.height / this.size.height);
        boxes.push({ top: (1 - shown) / 2, bottom: (1 + shown) / 2 });
        continue;
      }
      const local = Math.min(frame - clip.from, clip.frames);
      const face = faceAt(placed.asset.faces, placed.in + (local / this.fps) * placed.clip.speed);
      if (!face) continue;
      const focus = this.focusAt(placed, placed.in + (local / this.fps) * placed.clip.speed);
      const zoom = clip.zoom.findLast((key) => key.frame <= local)?.value ?? 1;
      const picture = placePicture(this.size, { width: clip.sourceWidth, height: clip.sourceHeight }, focus, zoom);
      const top = (picture.top + (face.y - face.h / 2) * picture.height) / this.size.height;
      boxes.push({ top, bottom: top + (face.h * picture.height) / this.size.height });
    }
    return boxes;
  }

  /** A height for text that keeps clear of faces, of other text on screen and of the platform's buttons. */
  private clearY(clips: readonly EditClip[], from: number, to: number, preferred: number, band: number, taken: readonly { top: number; bottom: number }[] = []): number {
    const faces = [...this.facesOnScreen(clips, from, to), ...taken];
    const free = (y: number) => faces.every((face) => face.bottom < y - band / 2 || face.top > y + band / 2);
    const safe = this.plan.format === "9:16" ? { top: 220 / 1920 + band / 2, bottom: 1 - 360 / 1920 - band / 2 } : { top: 0.06 + band / 2, bottom: 0.94 - band / 2 };
    const clamp = (y: number) => Math.min(safe.bottom, Math.max(safe.top, y));
    for (const y of [preferred, 0.72, 0.8, 0.26, 0.18, 0.5]) if (free(clamp(y))) return clamp(y);
    return clamp(preferred);
  }

  private spokenWords(): Spoken[] {
    const words: Spoken[] = [];
    const turns = new Map(this.material.assets.map((asset) => [asset.id, voiceTurns(asset.words)]));
    let take = 0;
    this.placed.forEach((clip) => {
      if (!clip.joinsPrevious) take += 1;
      if (clip.clip.mute || clip.asset.kind !== "video") return;
      clip.asset.words.forEach((word, index) => {
        if (word.start < clip.in - 0.01 || word.end > clip.out + clip.tail + 0.01) return;
        const text = word.text.replace(/[.,;:!?…"]+$/u, "").replace(/^[¡¿"]+/u, "");
        words.push({ text, start: clip.at + (word.start - clip.in) / clip.clip.speed, end: clip.at + (word.end - clip.in) / clip.clip.speed, take, turn: Boolean(turns.get(clip.asset.id)?.has(index)) });
      });
    });
    const endCardAt = this.plan.endCard ? this.total - this.plan.endCard.seconds : Infinity;
    return words.filter((word) => word.text && word.start < endCardAt);
  }

  private captions(clips: readonly EditClip[], graphics: readonly EditGraphic[]): EditCaption[] {
    const settings = this.plan.subtitles;
    if (!settings.enabled) return [];
    const blocks = subtitleBlocks(settings, this.spokenWords());
    const endCardAt = this.plan.endCard ? this.frame(this.total - this.plan.endCard.seconds) : Infinity;
    return blocks.flatMap((block, index) => {
      const from = this.frame(block.words[0]?.from ?? 0);
      const nextFrom = blocks[index + 1]?.words[0]?.from;
      const to = Math.min(this.frame(Math.min((block.words.at(-1)?.to ?? 0) + 0.15, nextFrom ?? Infinity)), endCardAt);
      if (to <= from) return [];
      const words = block.words.map((word) => ({ text: word.text, from: this.frame(word.from), to: this.frame(word.to), emphasis: word.emphasis }));
      const taken = graphics.filter((graphic) => graphic.kind !== "logo" && graphic.from < to && graphic.to > from).map((graphic) => ({ top: graphic.y - bandOf(graphic.kind) / 2, bottom: graphic.y + bandOf(graphic.kind) / 2 }));
      const preferred = settings.style === "cine" ? (this.plan.format === "16:9" ? 0.88 : 0.79) : this.plan.format === "16:9" ? 0.84 : 0.7;
      return [{ from, to, words, ...(block.extra ? { extra: block.extra } : {}), y: this.clearY(clips, from, to, preferred, settings.style === "cine" ? 0.08 : 0.12, taken) }];
    });
  }

  private graphics(clips: readonly EditClip[]): EditGraphic[] {
    const preferred: Record<string, number> = { titulo: 0.22, dato: 0.42, texto: 0.58, "lower-third": 0.56, lista: 0.42, cta: 0.6, emoji: 0.3, logo: 0.1 };
    const fixed: Record<string, number> = { top: 0.22, middle: 0.5, bottom: 0.74 };
    return this.plan.graphics.flatMap((graphic) => {
      const start = this.anchor(graphic.at);
      const stop = graphic.until !== undefined ? this.anchor(graphic.until) : start + (graphic.seconds ?? 2.5);
      const from = this.frame(start);
      const to = Math.min(this.frame(Math.max(stop, start + 0.5)), this.frame(this.total));
      if (to <= from) return [];
      const y = graphic.position === "auto" ? this.clearY(clips, from, to, preferred[graphic.kind] ?? 0.5, GRAPHIC_BAND[graphic.kind]) : (fixed[graphic.position] ?? 0.5);
      const props = { ...(graphic.text ? { text: graphic.text } : {}), ...(graphic.detail ? { detail: graphic.detail } : {}), ...(graphic.items ? { items: graphic.items } : {}) };
      return [{ kind: graphic.kind, family: graphic.family, from, to, y, props }];
    });
  }

  private sfx(): SfxPart[] {
    const used = new Map<SfxKind, number>();
    return this.plan.sfx.map((effect) => {
      const variant = used.get(effect.kind) ?? 0;
      used.set(effect.kind, variant + 1);
      return { kind: effect.kind, at: this.anchor(effect.at), gainDb: effect.gainDb, variant };
    });
  }

  private voice(): VoicePart[] {
    return this.placed.flatMap((clip) => {
      if (clip.clip.mute || clip.asset.kind !== "video" || !clip.asset.hasAudio) return [];
      const to = clip.out + clip.tail;
      const speech = clip.asset.speech.flatMap(([from, end]): Span[] => (end > clip.in && from < to ? [[Math.max(0, from - clip.in), Math.min(to, end) - clip.in]] : []));
      return [{ source: clip.asset.id, from: clip.in, to, at: clip.at, speed: clip.clip.speed, gainDb: clip.clip.voiceGainDb, fadeIn: !clip.joinsPrevious, fadeOut: !clip.joinsNext, speech }];
    });
  }

  private speech(): Span[] {
    return this.voice().flatMap((part) => part.speech.map(([from, to]): Span => [part.at + from / part.speed, part.at + to / part.speed]));
  }
}

interface Block {
  words: { text: string; from: number; to: number; emphasis: "none" | "highlight" | "big" }[];
  extra?: string;
}

/** A word heard in the result: its take, and whether another voice starts with it. */
export type Spoken = TimedWord & { take: number; turn: boolean };

const FILLERS = new Set(["eh", "ehh", "em", "emm", "mm", "mmm", "ah", "uh", "este"]);
const lower = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Blocks of a few words, never across a cut to another take, a pause or another voice, never ending on «del» or «y». */
function autoBlocks(spoken: readonly Spoken[], maxWords: number): Block[] {
  const blocks: Block[] = [];
  let current: Block | undefined;
  spoken.forEach((word, index) => {
    const previous = spoken[index - 1];
    const apart = !current || !previous || previous.take !== word.take || word.turn || word.start - previous.end > 0.35;
    const full = Boolean(current && current.words.length >= maxWords);
    if (apart || full) {
      const carried = full && !apart && current && current.words.length > 1 && DANGLING.has(current.words.at(-1)?.text.toLowerCase() ?? "") ? current.words.pop() : undefined;
      current = { words: carried ? [carried] : [] };
      blocks.push(current);
    }
    current?.words.push({ text: word.text, from: word.start, to: word.end, emphasis: "none" });
  });
  return blocks;
}

const SKIP_SPOKEN = 0.6;
const TOKEN_ALONE = 1;
const BAND = 400;

/**
 * The spoken word each written word stands for, or -1, by dynamic programming over both
 * sequences: alike words pair up even when the transcription misheard them («Fistejemos» and
 * «Festejemos»), words only said are skipped cheaply and words only written cost a little more.
 */
export function alignWords(written: readonly string[], spoken: readonly string[]): number[] {
  const rows = written.length + 1;
  const width = spoken.length + 1;
  const cost = new Float64Array(rows * width).fill(Infinity);
  const move = new Uint8Array(rows * width);
  cost[0] = 0;
  for (let j = 1; j < width; j += 1) {
    cost[j] = j * SKIP_SPOKEN;
    move[j] = 2;
  }
  for (let i = 1; i < rows; i += 1) {
    const expected = Math.round((i * spoken.length) / Math.max(1, written.length));
    cost[i * width] = i * TOKEN_ALONE;
    move[i * width] = 3;
    for (let j = Math.max(1, expected - BAND); j < Math.min(width, expected + BAND); j += 1) {
      const similarity = wordSimilarity(written[i - 1] ?? "", spoken[j - 1] ?? "");
      const pair = (cost[(i - 1) * width + j - 1] ?? Infinity) + (similarity >= 0.5 ? 1 - similarity : 1.5);
      const skip = (cost[i * width + j - 1] ?? Infinity) + SKIP_SPOKEN;
      const alone = (cost[(i - 1) * width + j] ?? Infinity) + TOKEN_ALONE;
      const best = Math.min(pair, skip, alone);
      cost[i * width + j] = best;
      move[i * width + j] = best === pair ? 1 : best === skip ? 2 : 3;
    }
  }
  const pairs = new Array<number>(written.length).fill(-1);
  let i = written.length;
  let j = spoken.length;
  while (i > 0 || j > 0) {
    const step = move[i * width + j];
    if (step === 1) {
      i -= 1;
      j -= 1;
      if (wordSimilarity(written[i] ?? "", spoken[j] ?? "") >= 0.5) pairs[i] = j;
    } else if (step === 2) j -= 1;
    else i -= 1;
  }
  return pairs;
}

/**
 * The planner's subtitle text laid on what is said, so each word shows when it is heard. Written
 * words with no spoken pair take the time between their neighbors, and a block with two voices is
 * split where the second one starts. Returns the spoken words it covers, to subtitle the rest.
 */
export function alignMarkedText(text: string, spoken: readonly Spoken[]): { blocks: Block[]; used: Set<number> } {
  const parts = text
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  const tokens = parts.flatMap((part, block) =>
    part
      .replace(/\{[^}]*\}/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => ({
        text: token.replace(/^[*^]+|[*^]+$/g, ""),
        emphasis: /^\^.*\^$/.test(token) ? ("big" as const) : /^\*.*\*$/.test(token) ? ("highlight" as const) : ("none" as const),
        block,
      }))
      .filter((token) => token.text),
  );
  const extras = parts.map((part) => [...part.matchAll(/\{([^}]*)\}/g)].map((match) => match[1]).join(" ") || undefined);
  const pairs = alignWords(
    tokens.map((token) => token.text),
    spoken.map((word) => word.text),
  );
  const times: ({ from: number; to: number } | undefined)[] = pairs.map((pair) => (pair >= 0 ? { from: (spoken[pair] as Spoken).start, to: (spoken[pair] as Spoken).end } : undefined));
  for (let index = 0; index < times.length; index += 1) {
    if (times[index]) continue;
    let last = index;
    while (last + 1 < times.length && !times[last + 1]) last += 1;
    const before = times[index - 1]?.to;
    const after = times[last + 1]?.from;
    if (before !== undefined || after !== undefined) {
      const count = last - index + 1;
      const from = before ?? (after as number) - 0.3 * count;
      const step = Math.max(0.05, ((after ?? from + 0.3 * count) - from) / count);
      for (let k = 0; k < count; k += 1) times[index + k] = { from: from + k * step, to: from + (k + 1) * step };
    }
    index = last;
  }
  const blocks: Block[] = [];
  tokens.forEach((token, index) => {
    const time = times[index];
    if (!time) return;
    const previous = index > 0 ? tokens[index - 1] : undefined;
    const pair = pairs[index] ?? -1;
    const lastPair = pairs.slice(0, index).findLast((value) => value >= 0) ?? -1;
    const voiceChange = pair > lastPair && lastPair >= 0 && spoken.slice(lastPair + 1, pair + 1).some((word) => word.turn);
    const current = blocks.at(-1);
    if (!current || previous?.block !== token.block || voiceChange) blocks.push({ words: [], ...(extras[token.block] && previous?.block !== token.block ? { extra: extras[token.block] } : {}) });
    blocks.at(-1)?.words.push({ text: token.text, from: time.from, to: time.to, emphasis: token.emphasis });
  });
  return { blocks: blocks.filter((block) => block.words.length), used: new Set(pairs.filter((pair) => pair >= 0)) };
}

/** Subtitles for what is said: the planner's text where it wrote one, and blocks of the transcription for anything it left out. */
function subtitleBlocks(settings: EditPlan["subtitles"], spoken: readonly Spoken[]): Block[] {
  if (!settings.text) return autoBlocks(spoken, settings.maxWords);
  const aligned = alignMarkedText(settings.text, spoken);
  const missing = spoken.filter((word, index) => !aligned.used.has(index) && !FILLERS.has(lower(word.text)));
  return [...aligned.blocks, ...autoBlocks(missing, settings.maxWords)].sort((a, b) => (a.words[0]?.from ?? 0) - (b.words[0]?.from ?? 0));
}

function srtTime(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export function toSrt(captions: readonly EditCaption[], fps: number): string {
  return captions.map((caption, index) => `${index + 1}\n${srtTime(caption.from / fps)} --> ${srtTime(caption.to / fps)}\n${caption.words.map((word) => word.text).join(" ")}${caption.extra ? ` ${caption.extra}` : ""}\n`).join("\n");
}

/** The plan turned into frames, sound parts and subtitles, after moving every cut out of words and onto beats. */
export function resolvePlan(plan: EditPlan, material: Material): ResolvedEdit {
  return new Resolver(plan, material).run();
}
