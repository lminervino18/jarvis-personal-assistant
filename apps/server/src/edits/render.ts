import type { EditTimeline } from "@jarvis/video/edit";
import { makeCancelSignal, renderMedia, selectComposition } from "@remotion/renderer";

export const EDIT_COMPOSITION_ID = "jarvis-edit";

export interface EditRenderRequest {
  bundleDir: string;
  timeline: EditTimeline;
  output: string;
  timeoutMs: number;
  /** Folder on the data volume for everything the renderer and the browser write: the container's /tmp is small. */
  scratch: string;
  onProgress(progress: number): void;
  /** Checked on every progress tick; true stops the render. */
  shouldStop(): boolean;
}

const TRANSIENT = /timeout|timed out|ffmpeg|epipe|stdin|write after end|pending|killed|sigkill/i;
const FIRST_CACHE_BYTES = 256 * 1024 * 1024;
const LIGHT_CACHE_BYTES = 64 * 1024 * 1024;

export const isTransientRenderError = (error: unknown): boolean => TRANSIENT.test(error instanceof Error ? error.message : "");

async function renderOnce(request: EditRenderRequest, cacheBytes: number): Promise<void> {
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
      offthreadVideoCacheSizeInBytes: cacheBytes,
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
 * retried twice, the retries with a smaller video cache. Temporary files go to the data volume.
 */
export async function renderEdit(request: EditRenderRequest): Promise<void> {
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = request.scratch;
  try {
    const attempts = [FIRST_CACHE_BYTES, LIGHT_CACHE_BYTES, LIGHT_CACHE_BYTES];
    for (const [index, cacheBytes] of attempts.entries()) {
      try {
        return await renderOnce(request, cacheBytes);
      } catch (error) {
        if (index === attempts.length - 1 || request.shouldStop() || !isTransientRenderError(error)) throw error;
      }
    }
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
}
