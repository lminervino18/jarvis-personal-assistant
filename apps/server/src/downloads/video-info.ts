import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeEntities } from "../web/html-reader.js";

export interface VideoInfo {
  title: string;
  description?: string;
  channel?: string;
  /** Seconds. */
  duration?: number;
  uploadDate?: string;
  views?: number;
  thumbnail?: string;
  live: boolean;
  /** Language of the subtitles in `subtitles`, when the video has any. */
  subtitleLanguage?: string;
  subtitles?: string;
  /** Languages of every subtitle file found. */
  subtitleLanguages: string[];
}

const TIMING = /^\d{1,2}:\d{2}(:\d{2})?[.,]\d{3}\s+-->/;
const MAX_SUBTITLE_CHARS = 400_000;

/** Plain text of a WebVTT file: no timings, tags or the repeated lines that automatic captions roll over. */
export function subtitleText(vtt: string): string {
  const lines: string[] = [];
  let inCue = false;
  for (const raw of vtt.split(/\r?\n/)) {
    if (TIMING.test(raw)) {
      inCue = true;
      continue;
    }
    if (raw.trim() === "") {
      inCue = false;
      continue;
    }
    if (!inCue) continue;
    const line = decodeEntities(raw.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (line && !lines.slice(-3).includes(line)) lines.push(line);
  }
  return lines.join("\n").slice(0, MAX_SUBTITLE_CHARS);
}

interface SubtitleFile {
  language: string;
  path: string;
}

function subtitleFiles(dir: string): SubtitleFile[] {
  return readdirSync(dir)
    .map((name) => /^video\.(.+)\.vtt$/.exec(name))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ language: match[1] as string, path: join(dir, match[0]) }));
}

function pickSubtitles(files: SubtitleFile[], wanted: string | undefined, videoLanguage: string | undefined): SubtitleFile | undefined {
  const base = (language: string) => language.toLowerCase().replace(/-orig$/, "").split("-")[0] as string;
  for (const language of [wanted, videoLanguage, "es", "en"]) {
    if (!language) continue;
    const exact = files.find((file) => file.language.toLowerCase() === language.toLowerCase());
    const orig = files.find((file) => file.language.toLowerCase() === `${language.toLowerCase()}-orig`);
    const loose = files.find((file) => base(file.language) === base(language));
    const found = exact ?? orig ?? loose;
    if (found) return found;
  }
  return files[0];
}

/** What yt-dlp printed (one JSON line) plus the subtitle files it wrote in `dir`. */
export function readVideoInfo(printed: string, dir: string, wanted: string | undefined): VideoInfo | undefined {
  const line = printed.split("\n").find((entry) => entry.startsWith("[info] "));
  if (!line) return undefined;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(line.slice(7)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const text = (key: string) => (typeof data[key] === "string" && data[key] !== "NA" && data[key] !== "" ? (data[key] as string) : undefined);
  const count = (key: string) => (typeof data[key] === "number" ? (data[key] as number) : undefined);
  const files = subtitleFiles(dir);
  const chosen = pickSubtitles(files, wanted, text("language"));
  const subtitles = chosen ? subtitleText(readFileSync(chosen.path, "utf8")) : "";
  const date = text("upload_date");
  const description = text("description");
  const channel = text("channel") ?? text("uploader");
  const duration = count("duration");
  const views = count("view_count");
  const thumbnail = text("thumbnail");
  return {
    title: text("title") ?? "Sin título",
    ...(description ? { description: description.slice(0, 8000) } : {}),
    ...(channel ? { channel } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(date && /^\d{8}$/.test(date) ? { uploadDate: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` } : {}),
    ...(views !== undefined ? { views } : {}),
    ...(thumbnail ? { thumbnail } : {}),
    live: data.is_live === true,
    ...(chosen && subtitles ? { subtitleLanguage: chosen.language, subtitles } : {}),
    subtitleLanguages: files.map((file) => file.language),
  };
}
