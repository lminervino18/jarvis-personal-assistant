import { execFile, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { fromF32le } from "./audio.js";
import type { PlanClip } from "./edit-plan.js";

const execFileAsync = promisify(execFile);

/** Runs a media command; long encodes get an hour by default. */
export type Run = (command: string, args: string[], timeoutMs?: number) => Promise<{ stdout: string; stderr: string }>;

export const run: Run = async (command, args, timeoutMs = 60 * 60_000) => {
  const { stdout, stderr } = await execFileAsync(command, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return { stdout, stderr };
};

export const FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";

export interface Probed {
  kind: "video" | "audio" | "image";
  duration: number;
  width: number;
  height: number;
  rotation: number;
  fps?: number;
  variableFps: boolean;
  codec?: string;
  hdr: boolean;
  hasAudio: boolean;
  bitrate?: number;
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  color_transfer?: string;
  bit_rate?: string;
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number }[];
  disposition?: { attached_pic?: number };
}

const rate = (value?: string) => {
  const [numerator, denominator] = (value ?? "0/1").split("/").map(Number);
  return denominator ? (numerator ?? 0) / denominator : 0;
};

const IMAGE_CODECS = new Set(["mjpeg", "png", "webp", "bmp", "gif", "tiff", "heif", "jpegxl"]);

/** What a file is: kind, length, size as shown (rotation applied), frame rate, HDR and audio. */
export async function probe(exec: Run, file: string): Promise<Probed | undefined> {
  const { stdout } = await exec("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], 60_000);
  const parsed = JSON.parse(stdout) as { streams?: ProbeStream[]; format?: { duration?: string; bit_rate?: string; format_name?: string } };
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
  const audio = streams.find((stream) => stream.codec_type === "audio");
  const duration = Number(parsed.format?.duration ?? 0);
  const image = video && (IMAGE_CODECS.has(video.codec_name ?? "") || /image2|_pipe/.test(parsed.format?.format_name ?? "")) && !(duration > 0.5 && video.codec_name === "gif");
  if (!video && !audio) return undefined;
  const rotation = Math.abs(Number(video?.side_data_list?.find((data) => data.rotation !== undefined)?.rotation ?? video?.tags?.rotate ?? 0)) % 360;
  const turned = rotation === 90 || rotation === 270;
  const fps = rate(video?.r_frame_rate);
  const average = rate(video?.avg_frame_rate);
  return {
    kind: image ? "image" : video ? "video" : "audio",
    duration: image ? 0 : duration,
    width: (turned ? video?.height : video?.width) ?? 0,
    height: (turned ? video?.width : video?.height) ?? 0,
    rotation,
    ...(video && !image && average ? { fps: Math.round(average * 100) / 100 } : {}),
    variableFps: Boolean(video && fps && average && Math.abs(fps - average) / fps > 0.02),
    ...(video?.codec_name ? { codec: video.codec_name } : {}),
    hdr: ["smpte2084", "arib-std-b67"].includes(video?.color_transfer ?? ""),
    hasAudio: Boolean(audio),
    ...(video?.bit_rate || parsed.format?.bit_rate ? { bitrate: Number(video?.bit_rate ?? parsed.format?.bit_rate) } : {}),
  };
}

/** Why a video looks recompressed (WhatsApp sends videos at 720p or less with a low bitrate). */
export function lowQuality(probed: Probed): string | undefined {
  if (probed.kind !== "video") return undefined;
  const long = Math.max(probed.width, probed.height);
  const mbps = (probed.bitrate ?? 0) / 1_000_000;
  if (long < 1280 || (long <= 1280 && mbps > 0 && mbps < 4)) {
    return `llegó a ${Math.min(probed.width, probed.height)}p${mbps ? ` y ${mbps.toFixed(1)} Mbps` : ""}, como manda WhatsApp los videos: si lo tenés, reenviámelo como documento para que se vea mejor.`;
  }
  return undefined;
}

/** Decoded audio as float samples, optionally a stretch and through filters. */
export async function pcm(exec: Run, file: string, scratch: string, options: { rate: number; channels: number; from?: number; seconds?: number; filters?: string }): Promise<Float32Array> {
  const out = join(scratch, `pcm-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.raw`);
  try {
    await exec("ffmpeg", [
      "-v", "error", "-y",
      ...(options.from ? ["-ss", options.from.toFixed(3)] : []),
      ...(options.seconds ? ["-t", options.seconds.toFixed(3)] : []),
      "-i", file, "-vn",
      ...(options.filters ? ["-af", options.filters] : []),
      "-ac", String(options.channels), "-ar", String(options.rate), "-f", "f32le", out,
    ]);
    return fromF32le(readFileSync(out));
  } finally {
    rmSync(out, { force: true });
  }
}

/** A small mono Opus copy of the sound for the transcriber. */
export async function speechCopy(exec: Run, file: string, out: string): Promise<void> {
  await exec("ffmpeg", ["-v", "error", "-y", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "24k", out]);
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}\\:${String(whole % 60).padStart(2, "0")}`;
}

/** A grid of frames with their second written on them, for the planner to see what each file shows. */
export async function contactSheet(exec: Run, file: string, out: string, times: readonly number[], scratch: string): Promise<void> {
  const frames: string[] = [];
  try {
    for (const [index, at] of times.entries()) {
      const frame = join(scratch, `sheet-${index}.jpg`);
      await exec("ffmpeg", [
        "-v", "error", "-y", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1",
        "-vf", `scale=320:320:force_original_aspect_ratio=decrease,pad=320:320:(ow-iw)/2:(oh-ih)/2,drawtext=fontfile=${FONT}:text='${clock(at)}':x=8:y=8:fontsize=24:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=6`,
        "-q:v", "5", frame,
      ], 120_000);
      frames.push(frame);
    }
    const columns = Math.min(4, frames.length);
    const rows = Math.ceil(frames.length / columns);
    await exec("ffmpeg", ["-v", "error", "-y", "-framerate", "1", "-i", join(scratch, "sheet-%d.jpg"), "-vf", `tile=${columns}x${rows}:padding=4`, "-frames:v", "1", "-q:v", "5", out], 120_000);
  } finally {
    for (const frame of frames) rmSync(frame, { force: true });
  }
}

export interface FaceSample {
  t: number;
  faces: [number, number, number, number, number][];
}

/**
 * Runs a frame script over a stretch of a video, six frames a second at most 640 px, and reads one
 * JSON line per frame with its second in the video.
 */
async function scanFrames<T extends { t: number }>(input: { file: string; from: number; to: number; width: number; height: number }, args: string[], what: string): Promise<T[]> {
  const fit = Math.min(1, 640 / Math.max(input.width, input.height));
  const width = Math.max(2, Math.round((input.width * fit) / 2) * 2);
  const height = Math.max(2, Math.round((input.height * fit) / 2) * 2);
  const decoder = spawn("ffmpeg", ["-v", "error", "-ss", input.from.toFixed(2), "-t", (input.to - input.from).toFixed(2), "-i", input.file, "-vf", `fps=6,scale=${width}:${height}`, "-pix_fmt", "bgr24", "-f", "rawvideo", "-"], { stdio: ["ignore", "pipe", "ignore"] });
  const [script, ...rest] = args as [string, ...string[]];
  const reader = spawn("python3", [script, ...rest, String(width), String(height), "6"], { stdio: ["pipe", "pipe", "pipe"] });
  decoder.stdout.pipe(reader.stdin);
  reader.stdin.on("error", () => undefined);
  let output = "";
  let errors = "";
  reader.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  reader.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
  const code = await new Promise<number>((resolve) => reader.on("close", (exit) => resolve(exit ?? 1)));
  decoder.kill();
  if (code !== 0) throw new Error(`${what} falló: ${errors.trim().split("\n").at(-1) ?? code}`);
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T)
    .map((sample) => ({ ...sample, t: input.from + sample.t }));
}

/** Faces found six times a second in a stretch of a video, as fractions of the picture shown. */
export function detectFaces(input: { file: string; from: number; to: number; width: number; height: number }, script: string, model: string): Promise<FaceSample[]> {
  return scanFrames<FaceSample>(input, [script, model], "la detección de caras");
}

export interface MotionSample {
  t: number;
  /** Center of what moved, as fractions of the picture, and the share of the picture that moved. */
  x?: number;
  y?: number;
  amount: number;
}

/** Where things move six times a second in a stretch of a video, for a camera that follows the play. */
export function detectMotion(input: { file: string; from: number; to: number; width: number; height: number }, script: string): Promise<MotionSample[]> {
  return scanFrames<MotionSample>(input, [script], "el seguimiento de la acción");
}

const LOOKS: Record<PlanClip["look"], string> = {
  natural: "eq=contrast=1.03:saturation=1.05",
  warm: "eq=contrast=1.03:saturation=1.06,colorchannelmixer=rr=1.035:gg=1.0:bb=0.965",
  cool: "eq=contrast=1.03:saturation=1.03,colorchannelmixer=rr=0.97:gg=1.0:bb=1.035",
  punchy: "eq=contrast=1.08:saturation=1.15",
  bw: "hue=s=0,eq=contrast=1.08",
};

const TONEMAP = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";

/**
 * The picture of a clip ready to composite: its stretch only, upright, SDR, color corrected,
 * at constant frame rate and speed applied, at the size the zoom needs. The original is only read.
 */
export async function pictureProxy(exec: Run, input: { file: string; from: number; to: number; speed: number; look: PlanClip["look"]; hdr: boolean; width: number; height: number; fps: number; fit: boolean }, out: string): Promise<void> {
  const filters = [
    ...(input.hdr ? [TONEMAP] : []),
    `setpts=(PTS-STARTPTS)/${input.speed}`,
    `fps=${input.fps}`,
    input.fit ? fitLayout(input.width, input.height) : `scale=${input.width}:${input.height}:flags=lanczos`,
    LOOKS[input.look],
    "format=yuv420p",
  ];
  await exec("ffmpeg", [
    "-v", "error", "-y", "-ss", input.from.toFixed(3), "-t", (input.to - input.from).toFixed(3), "-i", input.file,
    "-vf", filters.join(","), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-g", String(input.fps), "-pix_fmt", "yuv420p", out,
  ]);
}

export async function stillProxy(exec: Run, input: { file: string; look: PlanClip["look"]; width: number; height: number; fit?: boolean }, out: string): Promise<void> {
  const size = input.fit ? fitLayout(input.width, input.height) : `scale=${input.width}:${input.height}:flags=lanczos`;
  await exec("ffmpeg", ["-v", "error", "-y", "-i", input.file, "-frames:v", "1", "-vf", `${size},${LOOKS[input.look]}`, "-q:v", "2", out], 120_000);
}

/** The whole picture centered over a darker, blurred copy that fills the frame, at the frame's size. */
export function fitLayout(width: number, height: number): string {
  return `split[back][front];[back]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=28,eq=brightness=-0.12:saturation=0.85[blur];[front]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos[sharp];[blur][sharp]overlay=(W-w)/2:(H-h)/2`;
}

/** A logo as PNG, keeping transparency. */
export async function logoCopy(exec: Run, file: string, out: string): Promise<void> {
  await exec("ffmpeg", ["-v", "error", "-y", "-i", file, "-frames:v", "1", "-vf", "scale='min(800,iw)':-2", out], 60_000);
}

/** A voice chain for phones: low cut, gentle noise reduction, presence, de-essing and soft compression. */
export function voiceFilters(speed: number, noiseFloorDb: number | undefined): string {
  const floor = Math.max(-80, Math.min(-20, Math.round(noiseFloorDb ?? -60)));
  return [
    ...(speed !== 1 ? [`atempo=${speed}`] : []),
    "highpass=f=100",
    `afftdn=nr=10:nf=${floor}`,
    "equalizer=f=3500:t=q:w=1.2:g=2.5",
    "deesser=i=0.4",
    "acompressor=threshold=-20dB:ratio=2.5:attack=15:release=150:makeup=2",
  ].join(",");
}

export interface Loudness {
  integrated: number;
  truePeak: number;
}

/** Integrated loudness and true peak, as a player measures them. */
export async function loudness(exec: Run, file: string): Promise<Loudness> {
  const { stderr } = await exec("ffmpeg", ["-nostats", "-v", "info", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  return {
    integrated: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1] ?? -70),
    truePeak: Number(/True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary)?.[1]?.replace("-inf", "-120") ?? -120),
  };
}

/** The true peak is aimed at -2 dBTP because the AAC encode adds up to about a dB of overshoot on top of it. */
const LOUDNORM = "I=-14:TP=-2:LRA=11";

/** What the delivered file has to measure: -14 LUFS give or take, and no true peak above -1 dBTP. */
export const LEVEL_OK = { minLufs: -15.5, maxLufs: -12.5, maxPeak: -1 } as const;

export function levelOk(level: Loudness): boolean {
  return level.integrated >= LEVEL_OK.minLufs && level.integrated <= LEVEL_OK.maxLufs && level.truePeak <= LEVEL_OK.maxPeak;
}

/**
 * How to correct a delivered file that missed the level check: bring it back to -14 LUFS and keep its true
 * peak under what the check allows, with more margin on each new attempt. A peak that the gain alone cannot
 * bring down gets a limiter at the same ceiling.
 */
export function levelFix(level: Loudness, attempt: number): { gainDb: number; limiter?: number } {
  const ceiling = -1.5 - 0.5 * attempt;
  const inRange = level.integrated >= LEVEL_OK.minLufs && level.integrated <= LEVEL_OK.maxLufs;
  const lowest = LEVEL_OK.minLufs + 0.3 - level.integrated;
  const gainDb = Number((inRange ? Math.min(0, Math.max(lowest, ceiling - level.truePeak - 0.2)) : -14 - level.integrated).toFixed(2));
  const peakAfter = level.truePeak + gainDb;
  return peakAfter > ceiling ? { gainDb, limiter: Number(Math.pow(10, ceiling / 20).toFixed(4)) } : { gainDb };
}

/** Re-encodes only the sound of a finished file with the correction, leaving the picture untouched. */
export async function relevel(exec: Run, file: string, fix: { gainDb: number; limiter?: number }, out: string): Promise<void> {
  const filter = [`volume=${fix.gainDb}dB`, ...(fix.limiter ? [`alimiter=limit=${fix.limiter}:level=false`] : []), "aresample=48000"].join(",");
  await exec("ffmpeg", ["-v", "error", "-y", "-i", file, "-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy", "-af", filter, "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", out]);
}

/** The final file: the composited picture encoded once as H.264, with the mix leveled to -14 LUFS. */
export async function finalEncode(exec: Run, input: { picture: string; mix: string; fps: number }, out: string): Promise<void> {
  const { stderr } = await exec("ffmpeg", ["-nostats", "-v", "info", "-i", input.mix, "-af", `loudnorm=${LOUDNORM}:print_format=json`, "-f", "null", "-"]);
  const measured = JSON.parse(stderr.slice(stderr.lastIndexOf("{"), stderr.lastIndexOf("}") + 1)) as Record<string, string>;
  const second = `loudnorm=${LOUDNORM}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true,aresample=48000`;
  await exec("ffmpeg", [
    "-v", "error", "-y", "-i", input.picture, "-i", input.mix,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "libx264", "-profile:v", "high", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(input.fps), "-fps_mode", "cfr",
    "-af", second, "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-movflags", "+faststart", "-shortest", out,
  ]);
}

export type Repair = "reencode" | "level" | "faststart";

/** What can be done to a finished file about each check it failed; the rest cannot be fixed after the render. */
export function repairsFor(checks: readonly { name: string; ok: boolean }[]): Repair[] {
  const failed = new Set(checks.filter((check) => !check.ok).map((check) => check.name));
  const repairs: Repair[] = [];
  if (["archivo", "cuadros por segundo fijos", "duración"].some((name) => failed.has(name))) repairs.push("reencode");
  if (failed.has("volumen")) repairs.push("level");
  if (failed.has("arranca sin esperar") && !repairs.includes("reencode")) repairs.push("faststart");
  return repairs;
}

/** Re-encodes a finished file into exactly what the delivery check asks for: codec, size, constant fps, expected length, index first. */
export async function normalizeFile(exec: Run, file: string, spec: { width: number; height: number; fps: number; duration: number }, out: string): Promise<void> {
  await exec("ffmpeg", [
    "-v", "error", "-y", "-i", file,
    "-map", "0:v:0", "-map", "0:a:0",
    "-vf", `scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2`,
    "-c:v", "libx264", "-profile:v", "high", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(spec.fps), "-fps_mode", "cfr",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", spec.duration.toFixed(3),
    "-movflags", "+faststart", out,
  ]);
}

/** Moves the index to the front without touching picture or sound. */
export async function faststart(exec: Run, file: string, out: string): Promise<void> {
  await exec("ffmpeg", ["-v", "error", "-y", "-i", file, "-c", "copy", "-movflags", "+faststart", out]);
}

/** A light copy to watch in the chat. */
export async function previewCopy(exec: Run, final: string, out: string, portrait: boolean): Promise<void> {
  await exec("ffmpeg", ["-v", "error", "-y", "-i", final, "-vf", portrait ? "scale=720:-2" : "scale=-2:720", "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", out]);
}

export async function frameAt(exec: Run, file: string, at: number, out: string, width?: number): Promise<void> {
  await exec("ffmpeg", ["-v", "error", "-y", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1", ...(width ? ["-vf", `scale=${width}:-2`] : []), "-q:v", "3", out], 120_000);
}

/** Seconds where the picture goes black for more than a tenth of a second. */
export async function blackStretches(exec: Run, file: string): Promise<number[]> {
  const { stderr } = await exec("ffmpeg", ["-v", "info", "-i", file, "-vf", "blackdetect=d=0.1:pix_th=0.1", "-an", "-f", "null", "-"]);
  return [...stderr.matchAll(/black_start:(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
}

/** Whether the index (moov) comes before the media (mdat), so phones start playing at once. */
export function indexFirst(file: string): boolean {
  const handle = openSync(file, "r");
  try {
    const header = Buffer.alloc(16);
    let position = 0;
    for (let atoms = 0; atoms < 64; atoms += 1) {
      if (readSync(handle, header, 0, 16, position) < 8) return false;
      const type = header.toString("latin1", 4, 8);
      if (type === "moov") return true;
      if (type === "mdat") return false;
      const small = header.readUInt32BE(0);
      const size = small === 1 ? Number(header.readBigUInt64BE(8)) : small;
      if (size < 8) return false;
      position += size;
    }
    return false;
  } finally {
    closeSync(handle);
  }
}
