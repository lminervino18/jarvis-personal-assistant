import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MediaConverter } from "../downloads/media-converter.js";
import type { Transfer } from "./transfer-store.js";
import { TransferGallery } from "./transfer-gallery.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function transfer(name: string, mediaType: string): Transfer {
  return { id: "t1", uploadId: "u1", name, mediaType } as Transfer;
}

function setup(codecs: { video?: string; audio?: string }) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-gallery-"));
  dirs.push(dir);
  const calls: string[][] = [];
  const probe = JSON.stringify({
    format: { duration: "3" },
    streams: [...(codecs.video ? [{ codec_type: "video", codec_name: codecs.video, width: 640, height: 360 }] : []), ...(codecs.audio ? [{ codec_type: "audio", codec_name: codecs.audio }] : [])],
  });
  const exec = async (command: string, args: string[]) => {
    calls.push([command, ...args]);
    if (command === "ffmpeg") writeFileSync(args.at(-1) as string, "x");
    return { stdout: command === "ffprobe" ? probe : "", stderr: "" };
  };
  const converter = new MediaConverter({ timeoutMs: 1000, exec, spawnFn: ((_cmd: string, args: string[]) => {
    writeFileSync(args.at(-1) as string, "x");
    calls.push(["ffmpeg", ...args]);
    const handlers: Record<string, (code: number) => void> = {};
    setTimeout(() => handlers.close?.(0), 0);
    return { pid: undefined, stdout: null, kill: () => true, on: (event: string, handler: (code: number) => void) => void (handlers[event] = handler) };
  }) as never });
  return { gallery: new TransferGallery(dir, converter, exec), calls };
}

describe("TransferGallery", () => {
  it("leaves alone what the gallery already keeps", async () => {
    const env = setup({ video: "h264", audio: "aac" });
    expect(await env.gallery.get(transfer("a.mp4", "video/mp4"), "/x/u1")).toBeUndefined();
    expect(await env.gallery.get(transfer("a.png", "image/png"), "/x/u1")).toBeUndefined();
    expect(await env.gallery.get(transfer("a.heic", "image/heic"), "/x/u1")).toBeUndefined();
  });

  it("converts a video the gallery would refuse, once, and renames it .mp4", async () => {
    const env = setup({ video: "vp9", audio: "opus" });
    const first = await env.gallery.get(transfer("clip.webm", "video/webm"), "/x/u1");
    expect(first?.name).toBe("clip.mp4");
    expect(first?.mediaType).toBe("video/mp4");
    expect(existsSync(first!.path)).toBe(true);
    const encodes = () => env.calls.filter((call) => call[0] === "ffmpeg").length;
    const before = encodes();
    await env.gallery.get(transfer("clip.webm", "video/webm"), "/x/u1");
    expect(encodes()).toBe(before);
  });

  it("saves a webp photo as a PNG", async () => {
    const env = setup({});
    const version = await env.gallery.get(transfer("foto.webp", "image/webp"), "/x/u1");
    expect(version?.name).toBe("foto.png");
    expect(version?.mediaType).toBe("image/png");
  });

  it("keeps no copy when the conversion fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-gallery-"));
    dirs.push(dir);
    const exec = async () => {
      throw new Error("ffmpeg failed");
    };
    const gallery = new TransferGallery(dir, new MediaConverter({ timeoutMs: 1000, exec }), exec);
    expect(await gallery.get(transfer("foto.webp", "image/webp"), "/x/u1")).toBeUndefined();
    expect(existsSync(join(dir, "gallery", "u1", "gallery.png"))).toBe(false);
  });

  it("gives nothing for other files", async () => {
    const env = setup({});
    expect(await env.gallery.get(transfer("notas.txt", "text/plain"), "/x/u1")).toBeUndefined();
  });
});
