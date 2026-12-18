import type { DownloadCard } from "@jarvis/contracts";
import type { Transfer } from "../transfers/transfer-store.js";
import type { MediaJob } from "./media-queue.js";

/** A download as its chat card shows it: progress while it runs, then the file while it is in Archivos. */
export function downloadCard(job: MediaJob, file: Transfer | undefined): DownloadCard {
  return {
    kind: "download",
    jobId: job.id,
    site: job.site,
    url: job.target,
    format: job.format,
    status: job.status,
    progress: job.progress,
    ...(job.stage ? { stage: job.stage.slice(0, 60) } : {}),
    ...(job.retryAt ? { retryAt: job.retryAt } : {}),
    ...(file ? { file: { transferId: file.id, name: file.name.slice(0, 200), size: file.size } } : {}),
    ...(job.error && job.status !== "done" ? { error: job.error.slice(0, 300) } : {}),
  };
}

/** The card of a download as it is now; undefined when the job is gone. */
export function currentDownloadCard(
  media: { get(id: string): MediaJob | undefined },
  transfers: { get(id: string, now: Date): Transfer | undefined },
  jobId: string,
  now: Date,
): DownloadCard | undefined {
  const job = media.get(jobId);
  if (!job) return undefined;
  return downloadCard(job, job.transferId ? transfers.get(job.transferId, now) : undefined);
}
