import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cache: number; tmp: string | undefined }[] = [];
let failures: string[] = [];

vi.mock("@remotion/renderer", () => ({
  makeCancelSignal: () => ({ cancelSignal: {}, cancel: () => {} }),
  selectComposition: async () => ({ id: "jarvis-edit" }),
  renderMedia: async (options: { offthreadVideoCacheSizeInBytes: number }) => {
    calls.push({ cache: options.offthreadVideoCacheSizeInBytes, tmp: process.env.TMPDIR });
    const failure = failures.shift();
    if (failure) throw new Error(failure);
  },
}));

const { renderEdit } = await import("./render.js");

const request = { bundleDir: "/bundle", timeline: {} as never, output: "/out.mov", timeoutMs: 1000, scratch: "/data/edits/x/v1/tmp", onProgress: () => {}, shouldStop: () => false };

describe("renderEdit", () => {
  beforeEach(() => {
    calls.length = 0;
    failures = [];
  });

  it("retries a dead encoder with less memory, writing temporary files to the data volume, and gives up on other errors", async () => {
    failures = ["FFmpeg closed the connection with 1 frame pending"];
    await renderEdit(request);
    expect(calls).toEqual([
      { cache: 256 * 1024 * 1024, tmp: "/data/edits/x/v1/tmp" },
      { cache: 64 * 1024 * 1024, tmp: "/data/edits/x/v1/tmp" },
    ]);

    calls.length = 0;
    failures = ["composition not found"];
    await expect(renderEdit(request)).rejects.toThrow("composition not found");
    expect(calls).toHaveLength(1);
  });

  it("puts TMPDIR back after a render, whether it worked or not", async () => {
    process.env.TMPDIR = "/orig";
    await renderEdit(request);
    expect(process.env.TMPDIR).toBe("/orig");
    failures = ["composition not found"];
    await expect(renderEdit(request)).rejects.toThrow();
    expect(process.env.TMPDIR).toBe("/orig");
    delete process.env.TMPDIR;
    await renderEdit(request);
    expect(process.env.TMPDIR).toBeUndefined();
  });

  it("fails after three tries when the encoder keeps dying", async () => {
    failures = ["ffmpeg exited", "ffmpeg exited", "ffmpeg exited"];
    await expect(renderEdit(request)).rejects.toThrow("ffmpeg exited");
    expect(calls).toHaveLength(3);
  });
});
