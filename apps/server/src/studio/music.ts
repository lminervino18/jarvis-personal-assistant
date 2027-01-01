import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cue, MusicKind, Scene, SfxKind, StudioPlan } from "@jarvis/contracts";
import type { Exec } from "../videos/video-qa.js";
import { analyzeBeats, ANALYSIS_RATE, bestStart, type BeatGrid } from "./beats.js";
import { SongTastes } from "./song-tastes.js";
import { CATALOG, rankTracks, songNamed, type CatalogTrack } from "./music-catalog.js";
import { frameMs } from "./plan.js";
import { SOUND_RATE } from "./sound.js";

const MAX_ANALYZED_SECONDS = 300;
const MAX_STRETCH = 0.06;
const MIN_CONFIDENCE = 0.12;
const MIN_CUT_BEAT_MS = 420;
const DOWNLOAD_MS = 60_000;
/** How many catalog tracks are tried before giving up on real music. */
const TRIES = 4;

/** Where a song that somebody asked for by name comes from. */
export interface MusicSource {
  fetch(request: { query: string; minSeconds: number }, dir: string, signal?: AbortSignal): Promise<{ path: string; title: string }>;
}

/** Brings the bytes of a catalog track from its source. */
export type TrackDownload = (url: string, signal?: AbortSignal) => Promise<Buffer>;

export interface MusicWish {
  kind: Exclude<MusicKind, "none">;
  query?: string | undefined;
  free: boolean;
  durationMs: number;
  plannedBpm: number;
  /** The video already plays this music: the same track stays, wherever it came from. */
  keep?: boolean;
  /** The title that is being replaced. */
  avoid?: string | undefined;
}

/** The music a video plays: a stretch of a real track that starts on a downbeat, with its pulse. */
export interface MusicBed {
  data: Float32Array;
  title: string;
  bpm: number;
  beatMs: number;
  /** The catalog track it is, or nothing when the song was looked up by name. */
  song?: CatalogTrack;
}

const KIND_WORDS: Record<Exclude<MusicKind, "none">, string> = {
  pulse: "electronic driving beat instrumental",
  ambient: "ambient cinematic instrumental",
  tension: "dark suspense cinematic instrumental",
  bright: "upbeat happy pop instrumental",
  minimal: "minimal lo-fi chill beat instrumental",
};

function defaultQuery(kind: Exclude<MusicKind, "none">, bpm: number): string {
  return `${KIND_WORDS[kind]} ${bpm} bpm`;
}

/** What the owner reads about the music of a video: where it comes from and whether it can be used in an ad. */
export function musicNote(bed: MusicBed, askedFree: boolean): string {
  const beat = `a ${Math.round(bed.bpm)} pulsos por minuto`;
  if (bed.song) return `Música: «${bed.title}», de ${bed.song.author} (dominio público, uso comercial permitido), ${beat}.${askedFree ? "" : " No encontré la canción pedida."}`;
  return askedFree ? `Música: «${bed.title}», la que ya tenía el video (de YouTube; su licencia no está comprobada), ${beat}.` : `Música: «${bed.title}» (pedida por su nombre; puede tener derechos de autor: no la uses en publicidad), ${beat}.`;
}

function folderOf(root: string, query: string, free: boolean): string {
  return join(root, createHash("sha256").update(JSON.stringify({ query: query.trim().toLowerCase(), free })).digest("hex").slice(0, 24));
}

interface TrackMeta {
  title: string;
  trackMs: number;
  grid: BeatGrid | undefined;
}

const playable = (meta: TrackMeta): meta is TrackMeta & { grid: BeatGrid } => meta.grid !== undefined && meta.grid.confidence >= MIN_CONFIDENCE;

const fetchTrack: TrackDownload = async (url, signal) => {
  const response = await fetch(url, { signal: signal ?? AbortSignal.timeout(DOWNLOAD_MS) });
  if (!response.ok) throw new Error(`track download answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

/** The studio's music: the licensed catalog, and outside of it only a song somebody named. Every track is kept, analyzed once and cut from its loudest bar. */
export class MusicLibrary {
  private readonly tastes: SongTastes;

  constructor(
    private readonly root: string,
    private readonly source: MusicSource,
    private readonly exec: Exec,
    private readonly download: TrackDownload = fetchTrack,
    private readonly catalog: CatalogTrack[] = CATALOG,
  ) {
    this.tastes = new SongTastes(root);
  }

  /** The titles people marked as favorites and the ones they do not want to hear again. */
  liked(): { favorites: string[]; hidden: string[] } {
    const tastes = this.tastes.all();
    const titles = (taste: string) => this.catalog.filter((track) => tastes[track.id] === taste).map((track) => track.title);
    return { favorites: titles("favorite"), hidden: titles("hidden") };
  }

  /** The bed for a video of `durationMs`, or nothing when no track could be found, read or felt. */
  async prepare(wish: MusicWish, signal?: AbortSignal): Promise<MusicBed | undefined> {
    const words = wish.query ?? defaultQuery(wish.kind, wish.plannedBpm);
    const named = folderOf(this.root, words, wish.free);
    const kept = wish.keep && !songNamed(words, this.catalog) ? this.kept(named, wish.durationMs) : undefined;
    if (kept) return this.bed(named, kept, wish);
    if (!wish.free) {
      const asked = await this.asked(named, words, wish.durationMs, signal).catch(() => undefined);
      if (asked && playable(asked)) return this.bed(named, asked, wish);
    }
    const tastes = this.tastes.all();
    const allowed = this.catalog.filter((track) => wish.keep || tastes[track.id] !== "hidden");
    const favorites = allowed.filter((track) => tastes[track.id] === "favorite").map((track) => track.id);
    for (const song of rankTracks({ ...wish, query: words, favorites }, allowed).slice(0, TRIES)) {
      const folder = join(this.root, "catalog", song.id);
      const meta = await this.licensed(folder, song, signal).catch(() => undefined);
      if (meta && playable(meta)) return { ...(await this.bed(folder, meta, wish)), song };
    }
    return undefined;
  }

  private async bed(dir: string, meta: TrackMeta & { grid: BeatGrid }, wish: MusicWish): Promise<MusicBed> {
    const { grid } = meta;
    const { startMs } = bestStart(grid, wish.durationMs, meta.trackMs);
    const speed = this.speed(grid.bpm, wish.plannedBpm);
    const raw = join(dir, `bed-${meta.trackMs}-${Math.round(startMs)}-${Math.round(wish.durationMs)}-${speed.toFixed(3)}.f32`);
    if (!existsSync(raw)) {
      const seconds = (wish.durationMs / 1000 + 2) * speed;
      await this.exec("ffmpeg", ["-v", "error", "-y", "-ss", (startMs / 1000).toFixed(3), "-t", seconds.toFixed(3), "-i", join(dir, "track.mp3"), "-af", `atempo=${speed.toFixed(4)}`, "-ac", "1", "-ar", String(SOUND_RATE), "-f", "f32le", `${raw}.part`]);
      renameSync(`${raw}.part`, raw);
    }
    const bytes = readFileSync(raw);
    const data = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength - (bytes.byteLength % 4)));
    let beatMs = grid.beatMs / speed;
    while (beatMs < MIN_CUT_BEAT_MS) beatMs *= 2;
    return { data, title: meta.title, bpm: 60_000 / beatMs, beatMs };
  }

  /** The playback speed that brings the track's tempo toward the planned one, a few percent at most so it still sounds natural. */
  private speed(trackBpm: number, plannedBpm: number): number {
    return Math.max(1 - MAX_STRETCH, Math.min(1 + MAX_STRETCH, plannedBpm / trackBpm));
  }

  private kept(folder: string, durationMs: number): (TrackMeta & { grid: BeatGrid }) | undefined {
    const metaPath = join(folder, "meta.json");
    if (!existsSync(metaPath) || !existsSync(join(folder, "track.mp3"))) return undefined;
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as TrackMeta;
    return meta.trackMs > durationMs + 1500 && playable(meta) ? meta : undefined;
  }

  private async asked(folder: string, query: string, durationMs: number, signal?: AbortSignal): Promise<TrackMeta> {
    const kept = this.kept(folder, durationMs);
    if (kept) return kept;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const fetched = await this.source.fetch({ query, minSeconds: Math.ceil(durationMs / 1000) + 3 }, folder, signal);
    const mp3 = join(folder, "track.mp3");
    await this.exec("ffmpeg", ["-v", "error", "-y", "-i", fetched.path, "-vn", "-c:a", "libmp3lame", "-q:a", "2", mp3]);
    if (fetched.path !== mp3) rmSync(fetched.path, { force: true });
    return this.analyze(folder, fetched.title.slice(0, 120));
  }

  /** A catalog track as its author released it: a file that is not the one whose license was checked is never used. */
  private async licensed(folder: string, song: CatalogTrack, signal?: AbortSignal): Promise<TrackMeta> {
    const kept = this.kept(folder, 0);
    if (kept) return kept;
    const bytes = await this.download(song.url, signal);
    if (createHash("sha256").update(bytes).digest("hex") !== song.sha256) throw new Error(`track ${song.id} is not the checked file`);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "track.mp3"), bytes, { mode: 0o600 });
    return this.analyze(folder, song.title);
  }

  private async analyze(folder: string, title: string): Promise<TrackMeta> {
    const pcm = join(folder, "analysis.f32");
    await this.exec("ffmpeg", ["-v", "error", "-y", "-t", String(MAX_ANALYZED_SECONDS), "-i", join(folder, "track.mp3"), "-ac", "1", "-ar", String(ANALYSIS_RATE), "-f", "f32le", pcm]);
    const bytes = readFileSync(pcm);
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength - (bytes.byteLength % 4)));
    rmSync(pcm, { force: true });
    const meta: TrackMeta = { title, trackMs: Math.round((samples.length / ANALYSIS_RATE) * 1000), grid: analyzeBeats(samples) };
    writeFileSync(join(folder, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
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
  let cursor = 0;
  for (const [index, scene] of plan.scenes.entries()) {
    const last = index === plan.scenes.length - 1;
    const floor = cursor + Math.max(needs[index] ?? 0, 800);
    let end = last ? cursor + scene.durationMs : nearestBeat(cursor + scene.durationMs, beatMs);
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
