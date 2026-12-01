import type { Db } from "../db/database.js";
import { publicationExpiry } from "../publications/expiry.js";

export type AppStatus = "queued" | "building" | "built" | "deploying" | "live" | "failed" | "stopping" | "stopped";

export interface AppStep {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface AppLink {
  label: string;
  path: string;
}

export interface App {
  id: number;
  slug: string;
  title: string;
  secret: string;
  status: AppStatus;
  request: string;
  pending?: string;
  working?: string;
  sessionId?: string;
  activity?: string;
  steps: AppStep[];
  summary?: string;
  links: AppLink[];
  error?: string;
  version: number;
  deployRequestId?: string;
  stopRequestId?: string;
  archive?: string;
  resumeAt?: string;
  createdAt: string;
  updatedAt: string;
  liveAt?: string;
  stoppedAt?: string;
  /** When it goes away on its own; absent while the owner keeps it or once it is down. */
  expiresAt?: string;
  /** Taken down for good: the host deletes code, data and archives instead of archiving them. */
  purge: boolean;
}

interface AppRow {
  id: number;
  slug: string;
  title: string;
  secret: string;
  status: AppStatus;
  request: string;
  pending: string | null;
  working: string | null;
  session_id: string | null;
  activity: string | null;
  todos_json: string | null;
  summary: string | null;
  links_json: string | null;
  error: string | null;
  version: number;
  deploy_request_id: string | null;
  stop_request_id: string | null;
  archive: string | null;
  resume_at: string | null;
  created_at: string;
  updated_at: string;
  live_at: string | null;
  stopped_at: string | null;
  expires_at: string | null;
  purge: number;
}

export type AppChanges = Partial<Pick<App, "status" | "pending" | "working" | "sessionId" | "activity" | "steps" | "summary" | "links" | "error" | "version" | "deployRequestId" | "stopRequestId" | "archive" | "resumeAt" | "liveAt" | "stoppedAt" | "expiresAt" | "purge">>;

const COLUMNS: Record<keyof AppChanges, string> = {
  status: "status",
  pending: "pending",
  working: "working",
  sessionId: "session_id",
  activity: "activity",
  steps: "todos_json",
  summary: "summary",
  links: "links_json",
  error: "error",
  version: "version",
  deployRequestId: "deploy_request_id",
  stopRequestId: "stop_request_id",
  archive: "archive",
  resumeAt: "resume_at",
  liveAt: "live_at",
  stoppedAt: "stopped_at",
  expiresAt: "expires_at",
  purge: "purge",
};

/** Statuses that hold a slot: everything that is not taken down. */
export const ACTIVE_STATUSES: readonly AppStatus[] = ["queued", "building", "built", "deploying", "live", "failed", "stopping"];

function toApp(row: AppRow): App {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    secret: row.secret,
    status: row.status,
    request: row.request,
    ...(row.pending ? { pending: row.pending } : {}),
    ...(row.working ? { working: row.working } : {}),
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    ...(row.activity ? { activity: row.activity } : {}),
    steps: row.todos_json ? (JSON.parse(row.todos_json) as AppStep[]) : [],
    ...(row.summary ? { summary: row.summary } : {}),
    links: row.links_json ? (JSON.parse(row.links_json) as AppLink[]) : [],
    ...(row.error ? { error: row.error } : {}),
    version: row.version,
    ...(row.deploy_request_id ? { deployRequestId: row.deploy_request_id } : {}),
    ...(row.stop_request_id ? { stopRequestId: row.stop_request_id } : {}),
    ...(row.archive ? { archive: row.archive } : {}),
    ...(row.resume_at ? { resumeAt: row.resume_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.live_at ? { liveAt: row.live_at } : {}),
    ...(row.stopped_at ? { stoppedAt: row.stopped_at } : {}),
    ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
    purge: row.purge === 1,
  };
}

function toColumn(key: keyof AppChanges, value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (key === "steps" || key === "links") return JSON.stringify(value);
  if (key === "purge") return value ? 1 : 0;
  return value;
}

/** The apps JARVIS builds and runs, in work.db: the server and the agent runner share it. */
export class AppStore {
  constructor(private readonly db: Db) {}

  create(input: { slug: string; title: string; secret: string; request: string }, now: Date): App {
    const at = now.toISOString();
    const result = this.db
      .prepare("INSERT INTO apps (slug, title, secret, status, request, pending, created_at, updated_at, expires_at) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)")
      .run(input.slug, input.title, input.secret, input.request, input.request, at, at, publicationExpiry(now));
    return this.require(Number(result.lastInsertRowid));
  }

  get(id: number): App | undefined {
    const row = this.db.prepare("SELECT * FROM apps WHERE id = ?").get(id) as AppRow | undefined;
    return row ? toApp(row) : undefined;
  }

  require(id: number): App {
    const app = this.get(id);
    if (!app) throw new Error(`app ${id} not found`);
    return app;
  }

  bySlug(slug: string): App | undefined {
    const row = this.db.prepare("SELECT * FROM apps WHERE slug = ?").get(slug) as AppRow | undefined;
    return row ? toApp(row) : undefined;
  }

  slugTaken(slug: string): boolean {
    return this.db.prepare("SELECT 1 FROM apps WHERE slug = ?").get(slug) !== undefined;
  }

  list(limit: number): App[] {
    return (this.db.prepare("SELECT * FROM apps ORDER BY id DESC LIMIT ?").all(limit) as AppRow[]).map(toApp);
  }

  withStatus(status: AppStatus): App[] {
    return (this.db.prepare("SELECT * FROM apps WHERE status = ? ORDER BY id").all(status) as AppRow[]).map(toApp);
  }

  /** Apps not taken down whose week is over. */
  expired(now: Date): App[] {
    return (
      this.db.prepare("SELECT * FROM apps WHERE status NOT IN ('stopping', 'stopped') AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY id").all(now.toISOString()) as AppRow[]
    ).map(toApp);
  }

  activeCount(): number {
    const marks = ACTIVE_STATUSES.map(() => "?").join(", ");
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM apps WHERE status IN (${marks})`).get(...ACTIVE_STATUSES) as { n: number }).n;
  }

  update(id: number, changes: AppChanges, now: Date): App {
    const keys = Object.keys(changes) as (keyof AppChanges)[];
    if (keys.length > 0) {
      const sets = keys.map((key) => `${COLUMNS[key]} = ?`).join(", ");
      this.db.prepare(`UPDATE apps SET ${sets}, updated_at = ? WHERE id = ?`).run(...keys.map((key) => toColumn(key, changes[key])), now.toISOString(), id);
    }
    return this.require(id);
  }

  /**
   * Adds instructions for the builder. A live, failed or queued app goes back to the queue; one
   * being built or deployed keeps going, and the instructions wait until it is live.
   */
  enqueue(id: number, instructions: string, now: Date): App {
    const app = this.require(id);
    const pending = app.pending ? `${app.pending}\n\n${instructions}` : instructions;
    const requeue = app.status === "live" || app.status === "failed" || app.status === "queued";
    return this.update(id, { pending, ...(requeue ? { status: "queued" as const, error: undefined } : {}) }, now);
  }

  /** Takes the next queued app for the builder: its pending instructions move to `working`. */
  claim(now: Date): App | undefined {
    const at = now.toISOString();
    return this.db.transaction(() => {
      const row = this.db
        .prepare("SELECT * FROM apps WHERE status = 'queued' AND pending IS NOT NULL AND (resume_at IS NULL OR resume_at <= ?) ORDER BY id LIMIT 1")
        .get(at) as AppRow | undefined;
      if (!row) return undefined;
      this.db.prepare("UPDATE apps SET status = 'building', working = pending, pending = NULL, resume_at = NULL, activity = ?, updated_at = ? WHERE id = ?").run("Arrancando…", at, row.id);
      return this.require(row.id);
    })();
  }

  /** Puts back what a builder left unfinished (a restart in the middle of a build). */
  requeueInterrupted(now: Date): number {
    const rows = this.withStatus("building");
    for (const app of rows) {
      const pending = [app.working, app.pending].filter(Boolean).join("\n\n") || app.request;
      this.update(app.id, { status: "queued", pending, working: undefined, activity: undefined }, now);
    }
    return rows.length;
  }
}
