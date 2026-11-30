import type { EditTimeline } from "@jarvis/video/edit";
import { makeCancelSignal, renderMedia, selectComposition } from "@remotion/renderer";

export const EDIT_COMPOSITION_ID = "jarvis-edit";

export interface EditRenderRequest {
  bundleDir: string;
  timeline: EditTimeline;
  output: string;
  timeoutMs: number;
  onProgress(progress: number): void;
  /** Checked on every progress tick; true stops the render. */
  shouldStop(): boolean;
}

async function renderOnce(request: EditRenderRequest): Promise<void> {
  const { cancelSignal, cancel } = makeCancelSignal();
  const timer = setTimeout(cancel, request.timeoutMs);
  try {
    const inputProps = request.timeline as unknown as Record<string, unknown>;
    const composition = await selectComposition({ serveUrl: request.bundleDir, id: EDIT_COMPOSITION_ID, inputProps, logLevel: "warn", timeoutInMilliseconds: 120_000 });
    await renderMedia({
      composition,
      serveUrl: request.bundleDir,
      codec: "prores",
      proResProfile: "standard",
      muted: true,
      imageFormat: "jpeg",
      jpegQuality: 92,
      concurrency: 1,
      timeoutInMilliseconds: 180_000,
      offthreadVideoCacheSizeInBytes: 256 * 1024 * 1024,
      outputLocation: request.output,
      inputProps,
      cancelSignal,
      licenseKey: "free-license",
      logLevel: "warn",
      onProgress: ({ progress }) => {
        request.onProgress(progress);
        if (request.shouldStop()) cancel();
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Composites the picture to a ProRes intermediate, without sound, one frame at a time so a call on
 * the same box keeps its CPU. A frame that times out with 4K material is retried once before failing.
 */
export async function renderEdit(request: EditRenderRequest): Promise<void> {
  try {
    await renderOnce(request);
  } catch (error) {
    if (request.shouldStop() || !/timeout|timed out/i.test(error instanceof Error ? error.message : "")) throw error;
    await renderOnce(request);
  }
}
