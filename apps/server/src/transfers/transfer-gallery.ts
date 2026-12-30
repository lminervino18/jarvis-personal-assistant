import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import type { MediaConverter } from "../downloads/media-converter.js";
import type { Exec } from "../videos/video-qa.js";
import { previewKind } from "./transfer-previews.js";
import type { Transfer } from "./transfer-store.js";

/** What Photos keeps as it is; any other photo is saved as a lossless PNG. */
const GALLERY_IMAGES = new Set([".jpg", ".jpeg", ".png", ".gif", ".heic", ".heif"]);
const GALLERY_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/heic", "image/heif"]);
/** Conversions are heavy: one at a time, so a batch of files never loads the server. */
const MAX_RUNNING = 1;

export interface GalleryVersion {
  path: string;
  name: string;
  mediaType: string;
}

function renamed(name: string, ext: string): string {
  const base = name.slice(0, name.length - extname(name).length) || name;
  return `${base}.${ext}`;
}

/**
 * The copy of a photo or video that the iPhone gallery keeps (H.264/HEVC with AAC in an MP4, or a
 * JPEG, PNG, GIF or HEIC), so a phone saves any file straight to Fotos. It is made once, only when
 * the original does not already fit, and kept beside the file until the file leaves.
 */
export class TransferGallery {
  private readonly dir: string;
  private readonly pending = new Map<string, Promise<GalleryVersion | undefined>>();
  private running = 0;
  private readonly queue: (() => void)[] = [];

  constructor(
    uploadsDir: string,
    private readonly converter: MediaConverter,
    private readonly exec: Exec,
  ) {
    this.dir = join(uploadsDir, "gallery");
    mkdirSync(this.dir, { recursive: true });
  }

  /** The gallery copy of `transfer`, or undefined when the original already fits or cannot be converted. */
  get(transfer: Transfer, source: string): Promise<GalleryVersion | undefined> {
    const running = this.pending.get(transfer.uploadId);
    if (running) return running;
    const made = this.slot(() => this.make(transfer, source)).finally(() => this.pending.delete(transfer.uploadId));
    this.pending.set(transfer.uploadId, made);
    return made;
  }

  /** Forgets the copy; one still being made is deleted when it ends, so nothing of a gone file stays on disk. */
  async remove(uploadId: string): Promise<void> {
    await this.pending.get(uploadId)?.catch(() => undefined);
    rmSync(join(this.dir, uploadId), { recursive: true, force: true });
  }

  private async slot<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= MAX_RUNNING) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.running++;
    try {
      return await work();
    } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }

  private async make(transfer: Transfer, source: string): Promise<GalleryVersion | undefined> {
    const kind = previewKind(transfer);
    const folder = join(this.dir, transfer.uploadId);
    if (kind === "image") return this.image(transfer, source, folder);
    if (kind === "video") return this.video(transfer, source, folder);
    return undefined;
  }

  private async image(transfer: Transfer, source: string, folder: string): Promise<GalleryVersion | undefined> {
    if (GALLERY_IMAGES.has(extname(transfer.name).toLowerCase()) || GALLERY_IMAGE_TYPES.has(transfer.mediaType)) return undefined;
    const path = join(folder, "gallery.png");
    const version = { path, name: renamed(transfer.name, "png"), mediaType: "image/png" };
    if (existsSync(path)) return version;
    mkdirSync(folder, { recursive: true });
    const partial = join(folder, "partial.png");
    const done = await this.exec("ffmpeg", ["-v", "error", "-i", source, "-frames:v", "1", "-y", partial]).then(() => true, () => false);
    return done && this.keep(partial, path) ? version : undefined;
  }

  private async video(transfer: Transfer, source: string, folder: string): Promise<GalleryVersion | undefined> {
    const path = join(folder, "converted.mp4");
    const version = { path, name: renamed(transfer.name, "mp4"), mediaType: "video/mp4" };
    if (existsSync(path)) return version;
    const work = join(folder, "work");
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const converted = await this.converter
      .toIphone(source, extname(transfer.name).slice(1) || (transfer.mediaType === "video/quicktime" ? "mov" : "mp4"), work, () => undefined, new AbortController().signal)
      .catch(() => undefined);
    const kept = converted ? this.keep(converted.path, path) : false;
    rmSync(work, { recursive: true, force: true });
    return kept ? version : undefined;
  }

  /** Moves a finished copy into place, so a conversion that failed half way never leaves a file that looks complete. */
  private keep(finished: string, path: string): boolean {
    if (!existsSync(finished)) return false;
    renameSync(finished, path);
    return true;
  }
}
