import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeCancelSignal, openBrowser, renderMedia, selectComposition } from "@remotion/renderer";
import type { StudioSceneProps } from "@jarvis/video/studio";
import type { Exec } from "../videos/video-qa.js";

export const STUDIO_COMPOSITION_ID = "studio-scene";

/** Name of the engine that makes the frames, part of every scene's identity: a new engine re-renders everything. */
export const RENDER_ENGINE = "remotion-4.0.549+raster-3d-1";

export interface SceneRender {
  key: string;
  props: StudioSceneProps;
}

export interface RenderScenesRequest {
  bundleDir: string;
  segmentsDir: string;
  scenes: SceneRender[];
  concurrency: number;
  timeoutMs: number;
  /** Called before a scene starts rendering, and after with how long it took. */
  onScene(index: number, state: "reused" | "start" | "done", ms?: number): void;
  onProgress(sceneIndex: number, progress: number): void;
  shouldStop(): boolean;
}

export function segmentPath(dir: string, key: string): string {
  return join(dir, `${key}.mp4`);
}

/**
 * Renders each scene to its own silent H.264 file named by its key. A scene already rendered with
 * the same key is reused untouched, which is what lets a revision keep the rest of the video as it was.
 */
export async function renderScenes(request: RenderScenesRequest): Promise<{ rendered: number; reused: number }> {
  mkdirSync(request.segmentsDir, { recursive: true });
  const pending = request.scenes.filter((scene) => !existsSync(segmentPath(request.segmentsDir, scene.key)));
  let rendered = 0;
  let reused = 0;
  const { cancelSignal, cancel } = makeCancelSignal();
  const timer = setTimeout(cancel, request.timeoutMs);
  const browser = pending.length > 0 ? await openBrowser("chrome", { chromiumOptions: { gl: "swangle" }, logLevel: "warn" }) : undefined;
  try {
    for (const [index, scene] of request.scenes.entries()) {
      const target = segmentPath(request.segmentsDir, scene.key);
      if (existsSync(target)) {
        reused++;
        request.onScene(index, "reused");
        continue;
      }
      if (request.shouldStop()) throw new Error("cancelled");
      request.onScene(index, "start");
      const started = Date.now();
      const inputProps = scene.props as unknown as Record<string, unknown>;
      const composition = await selectComposition({ serveUrl: request.bundleDir, id: STUDIO_COMPOSITION_ID, inputProps, logLevel: "warn", ...(browser ? { puppeteerInstance: browser } : {}) });
      const partial = `${target}.partial.mp4`;
      await renderMedia({
        composition,
        serveUrl: request.bundleDir,
        codec: "h264",
        pixelFormat: "yuv420p",
        crf: 16,
        x264Preset: "medium",
        imageFormat: "jpeg",
        jpegQuality: 92,
        muted: true,
        concurrency: request.concurrency,
        outputLocation: partial,
        inputProps,
        cancelSignal,
        licenseKey: "free-license",
        logLevel: "warn",
        ...(browser ? { puppeteerInstance: browser } : {}),
        onProgress: ({ progress }) => {
          request.onProgress(index, progress);
          if (request.shouldStop()) cancel();
        },
      });
      renameSync(partial, target);
      rendered++;
      request.onScene(index, "done", Date.now() - started);
    }
  } finally {
    clearTimeout(timer);
    await browser?.close({ silent: true });
  }
  return { rendered, reused };
}

/** Joins the scene files without re-encoding and lays the mixed sound over them: AAC, faststart. */
export async function assemble(exec: Exec, segments: string[], audio: string | undefined, output: string, workDir: string): Promise<void> {
  const list = join(workDir, "concat.txt");
  writeFileSync(list, segments.map((path) => `file '${path.replace(/'/g, "'\\''")}'`).join("\n"));
  const args = ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, ...(audio ? ["-i", audio] : []), "-map", "0:v:0", ...(audio ? ["-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"] : []), "-c:v", "copy", "-movflags", "+faststart", output];
  await exec("ffmpeg", args);
  rmSync(list, { force: true });
}

export interface StudioQaInput {
  exec: Exec;
  file: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  expectAudio: boolean;
}

export interface QaCheck {
  name: string;
  ok: boolean;
  detail: string;
}

interface Probe {
  streams?: { codec_type?: string; codec_name?: string; profile?: string; width?: number; height?: number; pix_fmt?: string; r_frame_rate?: string; avg_frame_rate?: string; nb_read_frames?: string; duration?: string }[];
  format?: { duration?: string };
}

const rate = (value?: string) => {
  const [a, b] = (value ?? "0/1").split("/").map(Number);
  return b ? (a ?? 0) / b : 0;
};

/** Checks the finished file the way a phone would meet it: codec, size, length, fluency, black frames and sound. */
export async function checkStudioFile(input: StudioQaInput): Promise<QaCheck[]> {
  const { exec, file } = input;
  const checks: QaCheck[] = [];
  const probe = JSON.parse((await exec("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "format=duration:stream=codec_type,codec_name,profile,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_read_frames,duration", "-of", "json", file])).stdout) as Probe;
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  const audio = probe.streams?.find((stream) => stream.codec_type === "audio");
  const profileOk = ["High", "Main", "Constrained Baseline", "Baseline", "100", "77", "66", "578"].includes(video?.profile ?? "");
  const compatible = video?.codec_name === "h264" && video.pix_fmt === "yuv420p" && profileOk && (!input.expectAudio || audio?.codec_name === "aac");
  checks.push({ name: "compatible con iPhone", ok: Boolean(compatible), detail: `${video?.codec_name ?? "sin video"} ${video?.profile ?? ""} ${video?.pix_fmt ?? ""}, audio ${audio?.codec_name ?? "ninguno"}` });
  checks.push({ name: "resolución", ok: video?.width === input.width && video.height === input.height, detail: `${video?.width ?? 0}x${video?.height ?? 0} (esperado ${input.width}x${input.height})` });
  const expectedFrames = Math.round((input.durationMs / 1000) * input.fps);
  const frames = Number(video?.nb_read_frames ?? 0);
  const fps = rate(video?.avg_frame_rate);
  checks.push({ name: "fluidez", ok: frames === expectedFrames && Math.abs(fps - input.fps) < 0.05 && rate(video?.r_frame_rate) === rate(video?.avg_frame_rate), detail: `${frames} cuadros a ${fps.toFixed(2)} fps (esperado ${expectedFrames})` });
  const durationMs = Number(probe.format?.duration ?? 0) * 1000;
  checks.push({ name: "duración", ok: Math.abs(durationMs - input.durationMs) < 120, detail: `${(durationMs / 1000).toFixed(2)} s (esperado ${(input.durationMs / 1000).toFixed(2)} s)` });
  const black = (await exec("ffmpeg", ["-v", "info", "-i", file, "-vf", "blackdetect=d=0.05:pix_th=0.03:pic_th=0.97", "-an", "-f", "null", "-"])).stderr;
  const blackCount = [...black.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].filter((span) => {
    const from = Number(span[1]);
    const to = Number(span[2]);
    const fadeAtEdge = to - from <= 0.3 && (from <= 0.01 || to >= durationMs / 1000 - 0.05);
    return !fadeAtEdge;
  }).length;
  checks.push({ name: "sin cuadros negros", ok: blackCount === 0, detail: blackCount ? `${blackCount} tramos negros` : "ninguno" });
  if (input.expectAudio) {
    const stats = (await exec("ffmpeg", ["-v", "info", "-i", file, "-af", "volumedetect", "-vn", "-f", "null", "-"])).stderr;
    const peak = Number(/max_volume:\s*(-?[\d.]+) dB/.exec(stats)?.[1] ?? "0");
    const mean = Number(/mean_volume:\s*(-?[\d.]+) dB/.exec(stats)?.[1] ?? "-91");
    checks.push({ name: "sin saturación", ok: peak <= -0.5, detail: `pico ${peak} dB` });
    checks.push({ name: "con sonido", ok: mean > -40, detail: `volumen medio ${mean} dB` });
    const audioMs = Number(audio?.duration ?? 0) * 1000;
    checks.push({ name: "audio y video igual de largos", ok: Math.abs(audioMs - input.durationMs) < 150, detail: `audio ${(audioMs / 1000).toFixed(2)} s` });
  }
  return checks;
}

/** MD5 of every decoded frame of a stretch, to prove two renders show the same picture. */
async function frameHashes(exec: Exec, file: string, frames: number): Promise<string[]> {
  const out = (await exec("ffmpeg", ["-v", "error", "-i", file, "-an", "-frames:v", String(frames), "-f", "framemd5", "-"])).stdout;
  return out.split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").pop()!.trim());
}

/** Whether the first `frames` pictures of two files are identical, and the first frame where they differ. */
export async function sameStart(exec: Exec, a: string, b: string, frames: number): Promise<{ same: boolean; firstDifference?: number; compared: number }> {
  const [left, right] = await Promise.all([frameHashes(exec, a, frames), frameHashes(exec, b, frames)]);
  const compared = Math.min(left.length, right.length);
  for (let i = 0; i < compared; i++) if (left[i] !== right[i]) return { same: false, firstDifference: i, compared };
  return { same: compared === frames, compared };
}
