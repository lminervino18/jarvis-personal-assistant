import { randomUUID } from "node:crypto";
import type { EditCard, EditStatus } from "@jarvis/contracts";
import type { Db } from "../db/database.js";
import { EditPlan, FORMATS } from "./edit-plan.js";

export const MAX_EDIT_ATTEMPTS = 2;
/** Where each working stage starts in a version's progress, so a version that failed still says which stage it reached. */
export const EDIT_STAGE_STARTS = { analyze: 0, plan: 0.2, prepare: 0.3, render: 0.47, verify: 0.86 } as const;
const WORKING: readonly EditStatus[] = ["analyze", "plan", "prepare", "render", "verify"];

/** A file of the material: where it comes from and what the owner called it. */
export interface EditSource {
  kind: "attachment" | "transfer";
  id: string;
  name: string;
}

export interface EditResult {
  durationMs: number;
  /** The final file, kept in the edit's folder; Archivos gets a copy when the owner downloads it. */
  file: string;
  size: number;
  preview?: string;
  thumbnail?: string;
  srt?: string;
  notes: string[];
  warnings: string[];
  checks: { name: string; ok: boolean; detail: string }[];
  renderSeconds: number;
}

export interface VideoEdit {
  id: string;
  title: string;
  instructions: string;
  sources: EditSource[];
  currentVersion: number;
  transferId?: string;
  transferVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface EditVersion {
  editId: string;
  version: number;
  changes?: string;
  status: EditStatus;
  progress: number;
  attempts: number;
  plan?: EditPlan;
  result?: EditResult;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

interface EditRow {
  id: string;
  title: string;
  instructions: string;
  sources_json: string;
  current_version: number;
  transfer_id: string | null;
  transfer_version: number | null;
  created_at: string;
  updated_at: string;
}

interface VersionRow {
  edit_id: string;
  version: number;
  changes: string | null;
  status: EditStatus;
  progress: number;
  attempts: number;
  plan_json: string | null;
  result_json: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function toEdit(row: EditRow): VideoEdit {
  return {
    id: row.id,
    title: row.title,
    instructions: row.instructions,
    sources: JSON.parse(row.sources_json) as EditSource[],
    currentVersion: row.current_version,
    ...(row.transfer_id ? { transferId: row.transfer_id } : {}),
    ...(row.transfer_version ? { transferVersion: row.transfer_version } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toVersion(row: VersionRow): EditVersion {
  return {
    editId: row.edit_id,
    version: row.version,
    ...(row.changes ? { changes: row.changes } : {}),
    status: row.status,
    progress: row.progress,
    attempts: row.attempts,
    ...(row.plan_json ? { plan: EditPlan.parse(JSON.parse(row.plan_json)) } : {}),
    ...(row.result_json ? { result: JSON.parse(row.result_json) as EditResult } : {}),
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Videos edited from the owner's raw files, one row per version; a revision is a new version. */
export class EditStore {
  constructor(private readonly db: Db) {}

  create(input: { title: string; instructions: string; sources: EditSource[] }, now: Date): EditVersion {
    const id = randomUUID();
    const at = now.toISOString();
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO video_edits (id, title, instructions, sources_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, input.title, input.instructions, JSON.stringify(input.sources), at, at);
      this.db.prepare("INSERT INTO video_edit_versions (edit_id, version, status, created_at, updated_at) VALUES (?, 1, 'queued', ?, ?)").run(id, at, at);
    })();
    return this.require(id, 1);
  }

  /** A new version with the owner's changes; the one in progress, if any, is cancelled. */
  revise(editId: string, changes: string, sources: EditSource[], now: Date): EditVersion | undefined {
    const edit = this.get(editId);
    if (!edit) return undefined;
    const at = now.toISOString();
    const next = edit.currentVersion + 1;
    const known = new Set(edit.sources.map((source) => `${source.kind}:${source.id}`));
    const merged = [...edit.sources, ...sources.filter((source) => !known.has(`${source.kind}:${source.id}`))];
    this.db.transaction(() => {
      this.db.prepare("UPDATE video_edit_versions SET status = 'cancelled', updated_at = ? WHERE edit_id = ? AND status NOT IN ('ready', 'failed', 'cancelled')").run(at, editId);
      this.db.prepare("INSERT INTO video_edit_versions (edit_id, version, changes, status, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?)").run(editId, next, changes, at, at);
      this.db.prepare("UPDATE video_edits SET current_version = ?, sources_json = ?, updated_at = ? WHERE id = ?").run(next, JSON.stringify(merged), at, editId);
    })();
    return this.require(editId, next);
  }

  get(id: string): VideoEdit | undefined {
    const row = this.db.prepare("SELECT * FROM video_edits WHERE id = ?").get(id) as EditRow | undefined;
    return row ? toEdit(row) : undefined;
  }

  version(editId: string, version?: number): EditVersion | undefined {
    const row = (
      version === undefined
        ? this.db.prepare("SELECT vv.* FROM video_edit_versions vv JOIN video_edits e ON e.id = vv.edit_id AND e.current_version = vv.version WHERE e.id = ?").get(editId)
        : this.db.prepare("SELECT * FROM video_edit_versions WHERE edit_id = ? AND version = ?").get(editId, version)
    ) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  /** The newest finished version, which earlier versions keep being until the next one is ready. */
  latestReady(editId: string): EditVersion | undefined {
    const row = this.db.prepare("SELECT * FROM video_edit_versions WHERE edit_id = ? AND status = 'ready' ORDER BY version DESC LIMIT 1").get(editId) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  list(limit: number): (VideoEdit & { status: EditStatus })[] {
    const rows = this.db
      .prepare("SELECT e.*, vv.status AS status FROM video_edits e JOIN video_edit_versions vv ON vv.edit_id = e.id AND vv.version = e.current_version ORDER BY e.updated_at DESC LIMIT ?")
      .all(limit) as (EditRow & { status: EditStatus })[];
    return rows.map((row) => ({ ...toEdit(row), status: row.status }));
  }

  /** Takes the oldest queued version, or one whose worker died mid-way, and leases it. */
  claimNext(now: Date, leaseMs: number): EditVersion | undefined {
    const at = now.toISOString();
    return this.db.transaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM video_edit_versions WHERE status = 'queued' OR (status IN ('analyze', 'plan', 'prepare', 'render', 'verify') AND lease_until < ?) ORDER BY created_at LIMIT 1`)
        .get(at) as VersionRow | undefined;
      if (!row) return undefined;
      if (row.attempts >= MAX_EDIT_ATTEMPTS) {
        this.db.prepare("UPDATE video_edit_versions SET status = 'failed', error = ?, updated_at = ? WHERE edit_id = ? AND version = ?").run("Se cortó varias veces mientras se editaba.", at, row.edit_id, row.version);
        return undefined;
      }
      this.db
        .prepare("UPDATE video_edit_versions SET status = 'analyze', progress = 0.02, attempts = attempts + 1, lease_until = ?, error = NULL, updated_at = ? WHERE edit_id = ? AND version = ?")
        .run(new Date(now.getTime() + leaseMs).toISOString(), at, row.edit_id, row.version);
      return this.require(row.edit_id, row.version);
    })();
  }

  /** Moves a working version forward and renews its lease; false when it was cancelled meanwhile. */
  stage(editId: string, version: number, status: EditStatus, progress: number, now: Date, leaseMs: number): boolean {
    const result = this.db
      .prepare(`UPDATE video_edit_versions SET status = ?, progress = ?, lease_until = ?, updated_at = ? WHERE edit_id = ? AND version = ? AND status IN ('analyze', 'plan', 'prepare', 'render', 'verify')`)
      .run(status, progress, new Date(now.getTime() + leaseMs).toISOString(), now.toISOString(), editId, version);
    return result.changes > 0;
  }

  savePlan(editId: string, version: number, plan: EditPlan, now: Date): void {
    const at = now.toISOString();
    this.db.prepare("UPDATE video_edit_versions SET plan_json = ?, updated_at = ? WHERE edit_id = ? AND version = ?").run(JSON.stringify(plan), at, editId, version);
    this.db.prepare("UPDATE video_edits SET title = ?, updated_at = ? WHERE id = ?").run(plan.title, at, editId);
  }

  finish(editId: string, version: number, result: EditResult, now: Date): boolean {
    const outcome = this.db
      .prepare("UPDATE video_edit_versions SET status = 'ready', progress = 1, result_json = ?, lease_until = NULL, updated_at = ? WHERE edit_id = ? AND version = ? AND status IN ('analyze', 'plan', 'prepare', 'render', 'verify')")
      .run(JSON.stringify(result), now.toISOString(), editId, version);
    return outcome.changes > 0;
  }

  /** Records a failure: queued again while attempts remain and it is worth retrying, else failed. */
  fail(editId: string, version: number, error: string, retry: boolean, now: Date): EditStatus | undefined {
    const current = this.version(editId, version);
    if (!current || !WORKING.includes(current.status)) return current?.status;
    const status: EditStatus = retry && current.attempts < MAX_EDIT_ATTEMPTS ? "queued" : "failed";
    this.db.prepare("UPDATE video_edit_versions SET status = ?, error = ?, lease_until = NULL, updated_at = ? WHERE edit_id = ? AND version = ?").run(status, error.slice(0, 400), now.toISOString(), editId, version);
    return status;
  }

  isWorking(editId: string, version: number): boolean {
    return WORKING.includes(this.version(editId, version)?.status ?? "cancelled");
  }

  setTransfer(editId: string, transferId: string, version: number, now: Date): void {
    this.db.prepare("UPDATE video_edits SET transfer_id = ?, transfer_version = ?, updated_at = ? WHERE id = ?").run(transferId, version, now.toISOString(), editId);
  }

  card(editId: string, version?: number): EditCard | undefined {
    const edit = this.get(editId);
    const current = this.version(editId, version);
    if (!edit || !current) return undefined;
    const result = current.result;
    const format = current.plan?.format ?? "9:16";
    return {
      kind: "edit",
      editId,
      version: current.version,
      title: current.plan?.title ?? edit.title,
      status: current.status,
      progress: current.progress,
      portrait: FORMATS[format].height > FORMATS[format].width,
      ...(result ? { durationMs: result.durationMs, size: result.size, ...(result.preview ? { preview: result.preview } : {}), ...(result.thumbnail ? { thumbnail: result.thumbnail } : {}) } : {}),
      notes: (result?.notes ?? current.plan?.notes ?? []).slice(0, 8),
      warnings: (result?.warnings ?? []).slice(0, 10),
      ...(current.error && current.status === "failed" ? { error: current.error } : {}),
      updatedAt: current.updatedAt,
    };
  }

  private require(editId: string, version: number): EditVersion {
    const found = this.version(editId, version);
    if (!found) throw new Error("edit version not found");
    return found;
  }
}
