import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";

export const VIDEO_TTL_MS = 7 * 24 * 3_600_000;
export const MAX_PART_BYTES = 32 * 1024 * 1024;

export const MeetingInput = z.object({
  clientId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  code: z.string().trim().max(40).nullable(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
  hasVideo: z.boolean(),
});
export type MeetingInput = z.infer<typeof MeetingInput>;

export const Segment = z.object({
  seq: z.number().int().min(0).max(1_000_000),
  at: z.iso.datetime(),
  speaker: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(4000),
});
export type Segment = z.infer<typeof Segment>;

export interface Meeting extends MeetingInput {
  id: string;
  createdAt: string;
  completedAt: string | null;
  videoExpiresAt: string | null;
  videoDeleted: boolean;
}

export type CompleteResult = { done: Meeting } | { missing: number[] };

const PART_NAME = /^part-(\d{6})$/;

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

export class MeetingStore {
  private readonly completing = new Map<string, Promise<unknown>>();

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private folder(id: string): string {
    return join(this.dir, id);
  }

  private save(meeting: Meeting): void {
    const file = join(this.folder(meeting.id), "meeting.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(meeting));
    renameSync(`${file}.tmp`, file);
  }

  get(id: string): Meeting | undefined {
    return readJson<Meeting>(join(this.folder(id), "meeting.json"));
  }

  list(): Meeting[] {
    const meetings: Meeting[] = [];
    for (const id of readdirSync(this.dir)) {
      const meeting = this.get(id);
      if (meeting) meetings.push(meeting);
    }
    return meetings.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  create(input: MeetingInput, newId: () => string, now: Date): { meeting: Meeting; created: boolean } {
    const known = this.list().find((meeting) => meeting.clientId === input.clientId);
    if (known) return { meeting: known, created: false };
    const meeting: Meeting = { ...input, id: newId(), createdAt: now.toISOString(), completedAt: null, videoExpiresAt: null, videoDeleted: false };
    mkdirSync(join(this.folder(meeting.id), "video"), { recursive: true });
    this.save(meeting);
    return { meeting, created: true };
  }

  segments(id: string): Segment[] {
    return readJson<Segment[]>(join(this.folder(id), "segments.json")) ?? [];
  }

  addSegments(id: string, incoming: Segment[]): number | undefined {
    if (!this.get(id)) return undefined;
    const bySeq = new Map(this.segments(id).map((segment) => [segment.seq, segment]));
    for (const segment of incoming) bySeq.set(segment.seq, segment);
    const all = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    writeFileSync(join(this.folder(id), "segments.json"), JSON.stringify(all));
    return incoming.length;
  }

  putPart(id: string, part: number, bytes: Buffer): "stored" | "done" | "no_video" {
    const meeting = this.get(id);
    if (!meeting || !meeting.hasVideo) return "no_video";
    if (meeting.completedAt) return "done";
    writeFileSync(join(this.folder(id), "video", `part-${String(part).padStart(6, "0")}`), bytes);
    return "stored";
  }

  videoPath(id: string): string | undefined {
    const path = join(this.folder(id), "video.webm");
    return existsSync(path) ? path : undefined;
  }

  async complete(id: string, parts: number, now: Date): Promise<CompleteResult | undefined> {
    const running = this.completing.get(id);
    const run = (running ?? Promise.resolve()).then(() => this.completeOnce(id, parts, now));
    this.completing.set(id, run.catch(() => undefined));
    return run;
  }

  private async completeOnce(id: string, parts: number, now: Date): Promise<CompleteResult | undefined> {
    const meeting = this.get(id);
    if (!meeting) return undefined;
    if (meeting.completedAt) return { done: meeting };
    const folder = join(this.folder(id), "video");
    if (meeting.hasVideo && parts > 0) {
      const present = new Set(existsSync(folder) ? readdirSync(folder).flatMap((name) => PART_NAME.exec(name)?.[1] ?? []).map(Number) : []);
      const missing = Array.from({ length: parts }, (_, index) => index).filter((index) => !present.has(index));
      if (missing.length > 0) return { missing };
      const target = join(this.folder(id), "video.webm");
      const temporary = `${target}.tmp`;
      const out = createWriteStream(temporary);
      for (let index = 0; index < parts; index += 1) {
        await pipeline(createReadStream(join(folder, `part-${String(index).padStart(6, "0")}`)), out, { end: false });
      }
      await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())));
      renameSync(temporary, target);
    }
    rmSync(folder, { recursive: true, force: true });
    const hasVideo = this.videoPath(id) !== undefined;
    const done: Meeting = {
      ...meeting,
      hasVideo,
      completedAt: now.toISOString(),
      videoExpiresAt: hasVideo ? new Date(now.getTime() + VIDEO_TTL_MS).toISOString() : null,
    };
    this.save(done);
    return { done };
  }

  purgeVideos(now: Date): number {
    let purged = 0;
    for (const meeting of this.list()) {
      if (meeting.videoDeleted || !meeting.videoExpiresAt || meeting.videoExpiresAt > now.toISOString()) continue;
      rmSync(join(this.folder(meeting.id), "video.webm"), { force: true });
      this.save({ ...meeting, videoDeleted: true });
      purged += 1;
    }
    return purged;
  }

  purgeUnfinished(now: Date, maxAgeMs: number): number {
    let purged = 0;
    for (const meeting of this.list()) {
      if (meeting.completedAt || now.getTime() - new Date(meeting.createdAt).getTime() < maxAgeMs) continue;
      rmSync(this.folder(meeting.id), { recursive: true, force: true });
      purged += 1;
    }
    return purged;
  }

  remove(id: string): boolean {
    if (!this.get(id)) return false;
    rmSync(this.folder(id), { recursive: true, force: true });
    return true;
  }

  videoSize(id: string): number | undefined {
    const path = this.videoPath(id);
    return path ? statSync(path).size : undefined;
  }
}
