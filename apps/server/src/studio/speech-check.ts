import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "../videos/video-qa.js";
import { isStockPhrase } from "../voice/filler.js";
import { decodeWav, encodeWav, toSamples } from "../voice/pcm.js";

export interface SpeechTranscriber {
  transcribeFile(file: { data: Uint8Array; mediaType: string; fileName: string }, signal?: AbortSignal): Promise<string>;
}

export interface SpeechMatch {
  /** From 0 to 1: how much of the script is heard, letter by letter. */
  likeness: number;
  missing: string[];
  extra: string[];
}

export const MIN_LIKENESS = 0.88;
const GAP_MS = 300;

const wordsOf = (text: string): string[] => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** Compares what a transcriber heard with the script. It tells wrong or lost words apart; it cannot judge an accent. */
export function matchSpeech(script: string, heard: string): SpeechMatch {
  const wanted = wordsOf(script);
  const got = wordsOf(heard);
  const a = wanted.join("");
  const b = got.join("");
  return {
    likeness: 1 - distance(a, b) / Math.max(a.length, b.length, 1),
    missing: wanted.filter((word) => !got.includes(word)),
    extra: got.filter((word) => !wanted.includes(word)),
  };
}

/** Listens to the recorded stretches of a video in one go. */
export async function hearNarration(transcriber: SpeechTranscriber, takes: readonly { path: string }[], signal?: AbortSignal): Promise<string> {
  const parts = takes.map((take) => decodeWav(new Uint8Array(readFileSync(take.path))));
  const rate = parts[0]!.sampleRate;
  const gap = Buffer.alloc(Math.round((rate * GAP_MS) / 1000) * 2);
  const wav = encodeWav(new Uint8Array(Buffer.concat(parts.flatMap((part) => [Buffer.from(part.pcm), gap]))), rate);
  return transcriber.transcribeFile({ data: wav, mediaType: "audio/wav", fileName: "narracion.wav" }, signal);
}

/** Listens to the finished video as whoever watches it does: the cuts, the music and the effects included. */
export async function hearVideo(transcriber: SpeechTranscriber, exec: Exec, video: string, dir: string, signal?: AbortSignal): Promise<string> {
  const path = join(dir, "heard.wav");
  await exec("ffmpeg", ["-v", "error", "-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", path]);
  const heard = await transcriber.transcribeFile({ data: new Uint8Array(readFileSync(path)), mediaType: "audio/wav", fileName: "video.wav" }, signal);
  return heard.split(/(?<=[.!?…])\s+/).filter((sentence) => !isStockPhrase(sentence)).join(" ");
}

const EDGE_MS = { skip: 5, take: 15 };
const SPOKEN_ABOVE_DB = -21;

/** Whether a recorded stretch starts or ends in the middle of a sound, which is heard as a chopped voice. */
export function startsOrEndsCut(path: string): boolean {
  const { pcm, sampleRate } = decodeWav(new Uint8Array(readFileSync(path)));
  const samples = toSamples(pcm);
  const at = (ms: number) => Math.round((ms * sampleRate) / 1000);
  const level = (from: number, to: number) => Math.sqrt(samples.subarray(from, to).reduce((sum, value) => sum + value * value, 0) / Math.max(1, to - from));
  const limit = level(0, samples.length) * 10 ** (SPOKEN_ABOVE_DB / 20);
  const [near, far] = [at(EDGE_MS.skip), at(EDGE_MS.skip + EDGE_MS.take)];
  return samples.length > far * 2 && (level(near, far) > limit || level(samples.length - far, samples.length - near) > limit);
}
