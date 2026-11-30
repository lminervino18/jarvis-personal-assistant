import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cache: number; parallelOff: boolean }[] = [];
let failures: string[] = [];

vi.mock("@remotion/renderer", () => ({
  makeCancelSignal: () => ({ cancelSignal: {}, cancel: () => {} }),
  selectComposition: async () => ({ id: "jarvis-edit" }),
  renderMedia: async (options: { offthreadVideoCacheSizeInBytes: number; disallowParallelEncoding: boolean }) => {
    calls.push({ cache: options.offthreadVideoCacheSizeInBytes, parallelOff: options.disallowParallelEncoding });
    const failure = failures.shift();
    if (failure) throw new Error(failure);
  },
}));

const { renderEdit } = await import("./render.js");

const request = { bundleDir: "/bundle", timeline: {} as never, output: "/out.mov", timeoutMs: 1000, onProgress: () => {}, shouldStop: () => false };

describe("renderEdit", () => {
  beforeEach(() => {
    calls.length = 0;
    failures = [];
  });

  it("retries a dead encoder with less memory, and gives up on other errors", async () => {
    failures = ["FFmpeg closed the connection with 1 frame pending"];
    await renderEdit(request);
    expect(calls).toEqual([
      { cache: 256 * 1024 * 1024, parallelOff: false },
      { cache: 64 * 1024 * 1024, parallelOff: true },
    ]);

    calls.length = 0;
    failures = ["composition not found"];
    await expect(renderEdit(request)).rejects.toThrow("composition not found");
    expect(calls).toHaveLength(1);
  });

  it("fails after three tries when the encoder keeps dying", async () => {
    failures = ["ffmpeg exited", "ffmpeg exited", "ffmpeg exited"];
    await expect(renderEdit(request)).rejects.toThrow("ffmpeg exited");
    expect(calls).toHaveLength(3);
  });
});
