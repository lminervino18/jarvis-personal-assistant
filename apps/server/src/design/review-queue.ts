import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../db/database.js";
import type { PageReport, ViewportName } from "./page-review.js";
import type { SiteRequest } from "./site-audit.js";

export const REVIEW_LEASE_MS = 90_000;
export const SITE_LEASE_MS = 10 * 60_000;
const KEEP_MS = 60 * 60 * 1000;

export interface ReviewRequest {
  html: string;
  viewports: ViewportName[];
  mode: "scroll" | "slides";
}

export interface ReviewJob extends ReviewRequest {
  id: string;
  /** A published site to open instead of `html`. */
  site?: SiteRequest;
}

export interface StoredShot {
  label: string;
  file: string;
}

export interface StoredView {
  viewport: string;
  problems: string[];
  shots: StoredShot[];
}

export type ReviewOutcome = { status: "pending" } | { status: "failed"; error: string } | { status: "done"; views: { viewport: string; problems: string[]; shots: { label: string; png: Buffer }[] }[] };

interface Row {
  id: string;
  html: string;
  viewports_json: string;
  mode: "scroll" | "slides";
  site_json: string | null;
  status: "queued" | "running" | "done" | "failed";
  result_json: string | null;
  error: string | null;
}

/** Page reviews wait here for the video container, which is the only one with a browser. */
export class DesignReviewQueue {
  constructor(
    private readonly db: Db,
    private readonly dir: string,
  ) {}

  enqueue(request: ReviewRequest, now: Date, site?: SiteRequest): string {
    const id = randomUUID();
    const at = now.toISOString();
    this.db.prepare("DELETE FROM design_reviews WHERE created_at < ?").run(new Date(now.getTime() - KEEP_MS).toISOString());
    this.sweepFolders(now);
    this.db.prepare("INSERT INTO design_reviews (id, html, viewports_json, mode, site_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)").run(id, request.html, JSON.stringify(request.viewports), request.mode, site ? JSON.stringify(site) : null, at, at);
    return id;
  }

  /** Queues the audit of a published site: every width, with what the browser measured. */
  enqueueSite(site: SiteRequest, now: Date): string {
    return this.enqueue({ html: "", viewports: [], mode: "scroll" }, now, site);
  }

  claimNext(now: Date): ReviewJob | undefined {
    const at = now.toISOString();
    return this.db.transaction(() => {
      const row = this.db.prepare("SELECT * FROM design_reviews WHERE status = 'queued' OR (status = 'running' AND lease_until < ?) ORDER BY created_at LIMIT 1").get(at) as Row | undefined;
      if (!row) return undefined;
      const site = row.site_json ? (JSON.parse(row.site_json) as SiteRequest) : undefined;
      this.db.prepare("UPDATE design_reviews SET status = 'running', lease_until = ?, updated_at = ? WHERE id = ?").run(new Date(now.getTime() + (site ? SITE_LEASE_MS : REVIEW_LEASE_MS)).toISOString(), at, row.id);
      return { id: row.id, html: row.html, viewports: JSON.parse(row.viewports_json) as ViewportName[], mode: row.mode, ...(site ? { site } : {}) };
    }).immediate();
  }

  complete(id: string, reports: PageReport[], now: Date): void {
    if (!this.db.prepare("SELECT 1 FROM design_reviews WHERE id = ?").get(id)) return;
    const folder = join(this.dir, id);
    mkdirSync(folder, { recursive: true });
    const views: StoredView[] = reports.map((report) => ({
      viewport: report.viewport,
      problems: report.problems,
      shots: report.shots.map((shot, index) => {
        const file = `${report.viewport.replace(/[^a-z0-9]+/gi, "")}-${index}.png`;
        writeFileSync(join(folder, file), shot.png);
        return { label: shot.label, file };
      }),
    }));
    this.db.prepare("UPDATE design_reviews SET status = 'done', result_json = ?, html = '', lease_until = NULL, updated_at = ? WHERE id = ?").run(JSON.stringify(views), now.toISOString(), id);
  }

  fail(id: string, error: string, now: Date): void {
    this.db.prepare("UPDATE design_reviews SET status = 'failed', error = ?, html = '', lease_until = NULL, updated_at = ? WHERE id = ?").run(error.slice(0, 300), now.toISOString(), id);
  }

  outcome(id: string): ReviewOutcome | undefined {
    const row = this.db.prepare("SELECT * FROM design_reviews WHERE id = ?").get(id) as Row | undefined;
    if (!row) return undefined;
    if (row.status === "failed") return { status: "failed", error: row.error ?? "No se pudo revisar la página." };
    if (row.status !== "done" || !row.result_json) return { status: "pending" };
    const views = (JSON.parse(row.result_json) as StoredView[]).map((view) => ({
      viewport: view.viewport,
      problems: view.problems,
      shots: view.shots.map((shot) => ({ label: shot.label, png: readFileSync(join(this.dir, id, shot.file)) })),
    }));
    return { status: "done", views };
  }

  private sweepFolders(now: Date): void {
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const path = join(this.dir, name);
      if (now.getTime() - statSync(path).mtimeMs > KEEP_MS) rmSync(path, { recursive: true, force: true });
    }
  }

  discard(id: string): void {
    this.db.prepare("DELETE FROM design_reviews WHERE id = ?").run(id);
    rmSync(join(this.dir, id), { recursive: true, force: true });
  }
}
