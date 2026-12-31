import { readFileSync } from "node:fs";
import { decodeWav, encodeWav } from "../voice/pcm.js";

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
