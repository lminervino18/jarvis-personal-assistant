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

const TRANSIENT = /timeout|timed out|ffmpeg|epipe|stdin|write after end|pending|killed|sigkill/i;
const FIRST_TRY = { cacheBytes: 256 * 1024 * 1024, parallelEncoding: true };
const LIGHT_TRY = { cacheBytes: 64 * 1024 * 1024, parallelEncoding: false };

export const isTransientRenderError = (error: unknown): boolean => TRANSIENT.test(error instanceof Error ? error.message : "");

async function renderOnce(request: EditRenderRequest, attempt: { cacheBytes: number; parallelEncoding: boolean }): Promise<void> {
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
      offthreadVideoCacheSizeInBytes: attempt.cacheBytes,
      disallowParallelEncoding: !attempt.parallelEncoding,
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
 * the same box keeps its CPU. A frame that times out, or an encoder that dies on a heavy frame, is
 * retried twice, the retries with less memory (smaller video cache, encoding after rendering).
 */
export async function renderEdit(request: EditRenderRequest): Promise<void> {
  const attempts = [FIRST_TRY, LIGHT_TRY, LIGHT_TRY];
  for (const [index, attempt] of attempts.entries()) {
    try {
      return await renderOnce(request, attempt);
    } catch (error) {
      if (index === attempts.length - 1 || request.shouldStop() || !isTransientRenderError(error)) throw error;
    }
  }
}
