import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SpeechEngine } from "./reply-speaker.js";

/** What JARVIS says while a reply takes long: fixed phrases, never written by the model. */
export const ACKNOWLEDGMENTS = {
  generic: "Dame un momento.",
  search: "Lo estoy buscando.",
  prepare: "Ya lo estoy preparando.",
  check: "Dame un momento, lo reviso.",
} as const;
export type AckKind = keyof typeof ACKNOWLEDGMENTS;

const SEARCH_WORDS = new Set(["search", "get", "list", "status", "read", "result", "results", "projects", "find", "suggest", "study"]);
const PREPARE_WORDS = new Set(["create", "edit", "convert", "link", "page", "video", "image", "app", "tricount", "pdf", "upload", "share", "revise", "file"]);

/**
 * The phrase for the tool that started, by the words of its name: searching and reading say they
 * are looking, creating says it is preparing, anything else asks for a moment. None claims that
 * something finished or was sent.
 */
export function ackForTool(name: string): AckKind {
  const words = name.replace(/^mcp__[a-z]+__/, "").split("_");
  if (words.some((word) => SEARCH_WORDS.has(word))) return "search";
  if (words.some((word) => PREPARE_WORDS.has(word))) return "prepare";
  return "check";
}

/**
 * The acknowledgments synthesized once in the reply voice and kept on disk, so they play at once
 * and a restart costs no voice credits. `key` names the voice, model and settings they were made with.
 */
export class AckLibrary {
  private readonly audio = new Map<AckKind, Uint8Array>();

  constructor(
    private readonly engine: SpeechEngine,
    private readonly dir: string | undefined,
    private readonly key: string,
  ) {}

  get sampleRate(): number {
    return this.engine.sampleRate;
  }

  /** The phrase's audio at the engine's rate, when it is ready; never waits. */
  get(kind: AckKind): Uint8Array | undefined {
    return this.audio.get(kind);
  }

  /** Loads or synthesizes every phrase; a failure leaves that phrase out, so the reply just has no acknowledgment. */
  async warm(signal?: AbortSignal): Promise<void> {
    for (const kind of Object.keys(ACKNOWLEDGMENTS) as AckKind[]) {
      if (this.audio.has(kind)) continue;
      const text = ACKNOWLEDGMENTS[kind];
      const file = this.dir ? join(this.dir, `${createHash("sha256").update(`${this.key}\n${text}`).digest("hex").slice(0, 24)}.pcm`) : undefined;
      if (file && existsSync(file)) {
        this.audio.set(kind, new Uint8Array(readFileSync(file)));
        continue;
      }
      const chunks: Uint8Array[] = [];
      for await (const chunk of this.engine.synthesize(text, { signal: signal ?? new AbortController().signal, previousText: undefined })) chunks.push(chunk);
      const pcm = Buffer.concat(chunks);
      if (pcm.byteLength === 0) continue;
      if (file && this.dir) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        writeFileSync(file, pcm, { mode: 0o600 });
      }
      this.audio.set(kind, new Uint8Array(pcm));
    }
  }
}
