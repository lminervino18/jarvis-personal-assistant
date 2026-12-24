import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "../videos/video-qa.js";

export const MAX_IMAGE_SIDE = 1600;

export interface ImageFile {
  name: string;
  mediaType: string;
  data: Buffer;
}

export interface EmbeddedImage {
  mediaType: "image/png" | "image/jpeg" | "image/svg+xml";
  data: Buffer;
}

/** Shrinks a photo so a piece stays light: PNG keeps its transparency, everything else becomes JPEG. */
export async function embeddable(file: ImageFile, exec: Exec): Promise<EmbeddedImage> {
  if (file.mediaType === "image/svg+xml") return { mediaType: "image/svg+xml", data: file.data };
  const png = file.mediaType === "image/png";
  const dir = mkdtempSync(join(tmpdir(), "jarvis-embed-"));
  try {
    writeFileSync(join(dir, "in"), file.data);
    const out = join(dir, png ? "out.png" : "out.jpg");
    const scale = `scale='min(${MAX_IMAGE_SIDE},iw)':'min(${MAX_IMAGE_SIDE},ih)':force_original_aspect_ratio=decrease`;
    await exec("ffmpeg", ["-v", "error", "-y", "-i", join(dir, "in"), "-frames:v", "1", "-vf", scale, ...(png ? ["-pix_fmt", "rgba"] : ["-q:v", "3"]), out]);
    return { mediaType: png ? "image/png" : "image/jpeg", data: readFileSync(out) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const REFERENCE = /(href\s*=\s*)(["'])(attach|transfer):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\2/gi;

export interface ImageRef {
  kind: "attach" | "transfer";
  id: string;
}

export function imageRefs(svg: string): ImageRef[] {
  const found = new Map<string, ImageRef>();
  for (const match of svg.matchAll(REFERENCE)) {
    const kind = match[3]!.toLowerCase() as ImageRef["kind"];
    const id = match[4]!.toLowerCase();
    found.set(`${kind}:${id}`, { kind, id });
  }
  return [...found.values()];
}

/** Replaces every `attach:ID` or `transfer:ID` reference with the photo itself, embedded in the drawing. */
export function embedReferences(svg: string, images: Map<string, EmbeddedImage>): string {
  return svg.replace(REFERENCE, (_whole, attribute: string, quote: string, kind: string, id: string) => {
    const image = images.get(`${kind.toLowerCase()}:${id.toLowerCase()}`);
    return image ? `${attribute}${quote}data:${image.mediaType};base64,${image.data.toString("base64")}${quote}` : _whole;
  });
}
