import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cue, MusicKind, Scene, SfxKind, StudioPlan } from "@jarvis/contracts";
import type { Exec } from "../videos/video-qa.js";
import { analyzeBeats, ANALYSIS_RATE, bestStart, type BeatGrid } from "./beats.js";
import { frameMs } from "./plan.js";
import { SOUND_RATE } from "./sound.js";

const MAX_ANALYZED_SECONDS = 300;
const MAX_STRETCH = 0.06;
const MIN_CONFIDENCE = 0.12;
const MIN_CUT_BEAT_MS = 420;

/** Where a real track comes from: the first fitting result for some search words. */
export interface MusicSource {
  fetch(request: { query: string; free: boolean; minSeconds: number }, dir: string, signal?: AbortSignal): Promise<{ path: string; title: string }>;
}

/** The music a video plays: a stretch of a real track that starts on a downbeat, with its pulse. */
export interface MusicBed {
  data: Float32Array;
  title: string;
  bpm: number;
  beatMs: number;
}

const KIND_WORDS: Record<Exclude<MusicKind, "none">, string> = {
  pulse: "electronic driving beat instrumental",
  ambient: "ambient cinematic instrumental",
  tension: "dark suspense cinematic instrumental",
  bright: "upbeat happy pop instrumental",
  minimal: "minimal lo-fi chill beat instrumental",
};

/** The words to look a track up with when the plan names none: the mood and tempo of its kind. */
export function defaultQuery(kind: Exclude<MusicKind, "none">, bpm: number): string {
  return `${KIND_WORDS[kind]} ${bpm} bpm`;
}

function folderOf(root: string, query: string, free: boolean): string {
  return join(root, createHash("sha256").update(JSON.stringify({ query: query.trim().toLowerCase(), free })).digest("hex").slice(0, 24));
}

interface TrackMeta {
  free?: boolean;
  title: string;
  trackMs: number;
  grid: BeatGrid | undefined;
}

/** Finds, keeps and reads real music: a track per search, analyzed once, cut from its loudest bar. */
export class MusicLibrary {
  constructor(
    private readonly root: string,
    private readonly source: MusicSource,
    private readonly exec: Exec,
  ) {}

  /** The bed for a video of `durationMs`, or nothing when no track could be found, read or felt. */
  async prepare(input: { query: string; free: boolean; durationMs: number; plannedBpm: number }, signal?: AbortSignal): Promise<MusicBed | undefined> {
    const folder = folderOf(this.root, input.query, input.free);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    let dir = folder;
    const meta = await this.track(folder, input, signal).catch((error: unknown) => {
      const kept = this.anyKept(input);
      if (!kept) throw error;
      dir = kept.dir;
      return kept.meta;
    });
    if (!meta?.grid || meta.grid.confidence < MIN_CONFIDENCE) return undefined;
    const { grid } = meta;
    const { startMs } = bestStart(grid, input.durationMs, meta.trackMs);
    const speed = this.speed(grid.bpm, input.plannedBpm);
    const raw = join(dir, `bed-${meta.trackMs}-${Math.round(startMs)}-${Math.round(input.durationMs)}-${speed.toFixed(3)}.f32`);
    if (!existsSync(raw)) {
      const seconds = (input.durationMs / 1000 + 2) * speed;
      await this.exec("ffmpeg", ["-v", "error", "-y", "-ss", (startMs / 1000).toFixed(3), "-t", seconds.toFixed(3), "-i", join(dir, "track.mp3"), "-af", `atempo=${speed.toFixed(4)}`, "-ac", "1", "-ar", String(SOUND_RATE), "-f", "f32le", `${raw}.part`]);
      renameSync(`${raw}.part`, raw);
    }
    const bytes = readFileSync(raw);
    const data = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength - (bytes.byteLength % 4)));
    let beatMs = grid.beatMs / speed;
    while (beatMs < MIN_CUT_BEAT_MS) beatMs *= 2;
    return { data, title: meta.title, bpm: 60_000 / beatMs, beatMs };
  }

  /** When YouTube cannot be reached, the newest track already kept that fits the video and has the same license. */
  private anyKept(input: { free: boolean; durationMs: number }): { meta: TrackMeta; dir: string } | undefined {
    if (!existsSync(this.root)) return undefined;
    const found: { meta: TrackMeta; dir: string; at: number }[] = [];
    for (const name of readdirSync(this.root)) {
      const dir = join(this.root, name);
      const metaPath = join(dir, "meta.json");
      if (!existsSync(metaPath) || !existsSync(join(dir, "track.mp3"))) continue;
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as TrackMeta;
      if (meta.grid && meta.grid.confidence >= MIN_CONFIDENCE && meta.trackMs > input.durationMs + 1500 && (meta.free ?? true) === input.free) found.push({ meta, dir, at: statSync(metaPath).mtimeMs });
    }
    const newest = found.sort((a, b) => b.at - a.at)[0];
    return newest ? { meta: newest.meta, dir: newest.dir } : undefined;
  }

  /** The playback speed that brings the track's tempo toward the planned one, a few percent at most so it still sounds natural. */
  private speed(trackBpm: number, plannedBpm: number): number {
    return Math.max(1 - MAX_STRETCH, Math.min(1 + MAX_STRETCH, plannedBpm / trackBpm));
  }

  private async track(folder: string, input: { query: string; free: boolean; durationMs: number }, signal?: AbortSignal): Promise<TrackMeta | undefined> {
    const metaPath = join(folder, "meta.json");
    if (existsSync(metaPath) && existsSync(join(folder, "track.mp3"))) {
      const kept = JSON.parse(readFileSync(metaPath, "utf8")) as TrackMeta;
      if (kept.trackMs > input.durationMs + 1500) return kept;
    }
    const fetched = await this.source.fetch({ query: input.query, free: input.free, minSeconds: Math.ceil(input.durationMs / 1000) + 3 }, folder, signal);
    const mp3 = join(folder, "track.mp3");
    await this.exec("ffmpeg", ["-v", "error", "-y", "-i", fetched.path, "-vn", "-c:a", "libmp3lame", "-q:a", "2", mp3]);
    if (fetched.path !== mp3) rmSync(fetched.path, { force: true });
    const pcm = join(folder, "analysis.f32");
    await this.exec("ffmpeg", ["-v", "error", "-y", "-t", String(MAX_ANALYZED_SECONDS), "-i", mp3, "-ac", "1", "-ar", String(ANALYSIS_RATE), "-f", "f32le", pcm]);
    const bytes = readFileSync(pcm);
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength - (bytes.byteLength % 4)));
    rmSync(pcm, { force: true });
    const meta: TrackMeta = { free: input.free, title: fetched.title.slice(0, 120), trackMs: Math.round((samples.length / ANALYSIS_RATE) * 1000), grid: analyzeBeats(samples) };
    writeFileSync(metaPath, JSON.stringify(meta), { mode: 0o600 });
    return meta;
  }
}

/** Offsets that make an effect's peak, not its start, land on the beat. */
const PEAK_OFFSET_MS: Partial<Record<SfxKind, number>> = { whoosh: 375, riser: 1450, swell: 900, shimmer: 250 };
const CUE_REACH_MS = 150;

function nearestBeat(ms: number, beatMs: number): number {
  return Math.round(ms / beatMs) * beatMs;
}

/**
 * Moves the cuts and the sound effects onto the beats of the music: every scene ends on a beat
 * (never shorter than its voice needs) and every effect with a hit lands on the beat or the
 * off-beat next to it. The video's total length stays the same.
 */
export function snapToBeats(plan: StudioPlan, beatMs: number, needs: number[]): StudioPlan {
  const scenes: Scene[] = [];
  const total = plan.scenes.reduce((sum, scene) => sum + scene.durationMs, 0);
  let cursor = 0;
  for (const [index, scene] of plan.scenes.entries()) {
    const last = index === plan.scenes.length - 1;
    const floor = cursor + Math.max(needs[index] ?? 0, 800);
    let end = last ? total : nearestBeat(cursor + scene.durationMs, beatMs);
    while (!last && end < floor) end += beatMs;
    if (last) end = Math.max(end, floor);
    const durationMs = Math.max(500, frameMs(end - cursor));
    scenes.push({ ...scene, durationMs, cues: scene.cues.map((cue) => (cue.atWord ? cue : snapCue(cue, cursor, durationMs, beatMs))) });
    cursor += durationMs;
  }
  return { ...plan, scenes };
}

function snapCue(cue: Cue, sceneStartMs: number, sceneMs: number, beatMs: number): Cue {
  const peak = PEAK_OFFSET_MS[cue.kind] ?? 0;
  const absolute = sceneStartMs + cue.atMs + peak;
  const half = beatMs / 2;
  const target = Math.round(absolute / half) * half;
  if (Math.abs(target - absolute) > CUE_REACH_MS) return cue;
  const atMs = Math.round(target - peak - sceneStartMs);
  return { ...cue, atMs: Math.max(0, Math.min(sceneMs - 60, atMs)) };
}
