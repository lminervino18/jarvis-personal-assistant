import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeWav, pcmDurationMs, resample, toBytes, toSamples } from "./pcm.js";

const MIN_SAVED_MS = 300;
const SAVED_RATE = 16000;
const DONE_KEPT_MS = 30 * 24 * 3_600_000;
const ID_PATTERN = /^[0-9]{8}T[0-9]{6}-[0-9a-f]{8}$/;

export interface SavedRecording {
  id: string;
  createdAt: string;
  seconds: number;
  hash: string;
  status: "pending" | "done";
  attempts: number;
  text?: string;
}

/** What a speech-to-text capture needs to keep a recording whose transcription failed, and to forget it once a retry worked. */
export interface RecordingSink {
  save(pcm: Uint8Array, sampleRate: number): boolean;
  settle(pcm: Uint8Array): void;
}

/**
 * Recordings the speech-to-text providers could not transcribe. They stay on disk, as a 16 kHz WAV with a
 * small JSON beside it, until someone transcribes them; none is ever dropped while it waits.
 */
export class RecordingVault implements RecordingSink {
  private readonly items = new Map<string, SavedRecording>();

  constructor(
    private readonly dir: string,
    private readonly now: () => Date = () => new Date(),
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.load();
  }

  save(pcm: Uint8Array, sampleRate: number): boolean {
    const ms = pcmDurationMs(pcm.byteLength, sampleRate);
    if (ms < MIN_SAVED_MS) return false;
    try {
      const hash = createHash("sha256").update(pcm).digest("hex");
      if (this.pending().some((item) => item.hash === hash)) return true;
      const at = this.now();
      const id = `${at.toISOString().replace(/[-:]/g, "").slice(0, 15)}-${randomBytes(4).toString("hex")}`;
      const wav = sampleRate === SAVED_RATE ? encodeWav(pcm, sampleRate) : encodeWav(toBytes(resample(toSamples(pcm), sampleRate, SAVED_RATE)), SAVED_RATE);
      this.write(`${id}.wav`, wav);
      this.writeMeta({ id, createdAt: at.toISOString(), seconds: Math.round(ms / 1000), hash, status: "pending", attempts: 0 });
      return true;
    } catch (error) {
      this.onError(error);
      return false;
    }
  }

  /** The same audio was transcribed after all: its saved copy is no longer waiting. */
  settle(pcm: Uint8Array): void {
    const waiting = this.pending();
    if (waiting.length === 0) return;
    try {
      const hash = createHash("sha256").update(pcm).digest("hex");
      for (const item of waiting) if (item.hash === hash) this.writeMeta({ ...item, status: "done", text: "" });
    } catch (error) {
      this.onError(error);
    }
  }

  /** The waiting recordings, the ones tried fewest times first so one that always fails cannot hold back the rest. */
  pending(): SavedRecording[] {
    return [...this.items.values()].filter((item) => item.status === "pending").sort((a, b) => a.attempts - b.attempts || a.createdAt.localeCompare(b.createdAt));
  }

  audio(id: string): Uint8Array | undefined {
    const path = join(this.dir, `${id}.wav`);
    return ID_PATTERN.test(id) && existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined;
  }

  failed(id: string): void {
    const item = this.items.get(id);
    if (item?.status === "pending") this.writeMeta({ ...item, attempts: item.attempts + 1 });
  }

  complete(id: string, text: string): void {
    const item = this.items.get(id);
    if (item) this.writeMeta({ ...item, status: "done", text, attempts: item.attempts + 1 });
  }

  /** Forgets transcribed recordings after a month; one that waits is never deleted. */
  purge(): void {
    const limit = this.now().getTime() - DONE_KEPT_MS;
    for (const item of [...this.items.values()]) {
      if (item.status !== "done" || Date.parse(item.createdAt) > limit) continue;
      rmSync(join(this.dir, `${item.id}.wav`), { force: true });
      rmSync(join(this.dir, `${item.id}.json`), { force: true });
      this.items.delete(item.id);
    }
  }

  private load(): void {
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith(".json") || !ID_PATTERN.test(name.slice(0, -5))) continue;
      try {
        const item = JSON.parse(readFileSync(join(this.dir, name), "utf8")) as SavedRecording;
        this.items.set(item.id, item);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  private writeMeta(item: SavedRecording): void {
    this.write(`${item.id}.json`, Buffer.from(JSON.stringify(item)));
    this.items.set(item.id, item);
  }

  private write(name: string, data: Uint8Array): void {
    const path = join(this.dir, name);
    writeFileSync(`${path}.tmp`, data, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }
}
