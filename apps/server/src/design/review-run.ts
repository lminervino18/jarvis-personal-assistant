import { PageReviewError, reviewPage, type PageReport } from "./page-review.js";
import { expandDevices } from "./devices.js";
import type { DesignReviewQueue, ReviewJob } from "./review-queue.js";
import { auditSite } from "./site-audit.js";

/** Opens each viewport of a queued review in the locked browser and files the result or the reason it failed. */
export async function runReview(queue: DesignReviewQueue, job: ReviewJob, now: () => Date = () => new Date()): Promise<void> {
  try {
    if (job.site) return queue.complete(job.id, await auditSite(job.site), now());
    const html = expandDevices(job.html, { standalone: true });
    const reports: PageReport[] = [];
    for (const viewport of job.viewports) reports.push(await reviewPage({ html, viewport, mode: job.mode }));
    queue.complete(job.id, reports, now());
  } catch (error) {
    queue.fail(job.id, error instanceof PageReviewError ? error.message : "La revisión falló por un error interno.", now());
  }
}
