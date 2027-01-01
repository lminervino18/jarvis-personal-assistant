import { randomUUID } from "node:crypto";
import { STUDIO_WORKING, StudioBrand, StudioPlan, StudioRequest, type StudioCard, type StudioStatus } from "@jarvis/contracts";
import type { Db } from "../db/database.js";

export const MAX_STUDIO_ATTEMPTS = 3;
/** Where each working stage starts in a version's progress. */
export const STUDIO_STAGE_STARTS = { planning: 0, voice: 0.08, render: 0.2, mix: 0.9, verify: 0.95 } as const;
const TERMINAL: readonly StudioStatus[] = ["ready", "failed", "cancelled"];

export interface StudioSceneState {
  id: string;
  name: string;
  durationMs: number;
  key?: string;
  reused?: boolean;
  renderMs?: number;
}

export interface StudioFiles {
  full?: string;
  light?: string;
  thumbnail?: string;
  srt?: string;
  size?: number;
}

export interface StudioQa {
  passed: boolean;
  checks: { name: string; ok: boolean; detail: string; grave?: boolean }[];
  /** The art director's score, 0 to 100, when the review could be made. */
  score?: number;
}

/** What a version cost and how it was made, measured by the worker. */
export interface StudioUsage {
  model?: string;
  provider?: string;
  planMs?: number;
  voiceEngine?: string;
  ttsCharacters?: number;
  ttsCachedCharacters?: number;
  voiceMs?: number;
  engine: string;
  renderMs?: number;
  scenesRendered?: number;
  scenesReused?: number;
  mixMs?: number;
  verifyMs?: number;
  totalMs?: number;
  bytes?: number;
  costUsd: number;
}

export interface Studio {
  id: string;
  title: string;
  ownerName: string;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface StudioVersion {
  studioId: string;
  version: number;
  request: StudioRequest;
  instruction?: string;
  parentVersion?: number;
  keep?: string[];
  review: boolean;
  plan?: StudioPlan;
  status: StudioStatus;
  /** Finished with a grave problem: it waits for a person to approve it. */
  held: boolean;
  stage: string;
  progress: number;
  attempts: number;
  scenes: StudioSceneState[];
  durationMs?: number;
  files: StudioFiles;
  qa?: StudioQa;
  usage?: StudioUsage;
  notes: string[];
  error?: string;
  createdAt: string;
  updatedAt: string;
}

interface StudioRow {
  id: string;
  title: string;
  owner_name: string;
  current_version: number;
  created_at: string;
  updated_at: string;
}

interface VersionRow {
  studio_id: string;
  version: number;
  request_json: string;
  instruction: string | null;
  parent_version: number | null;
  keep_json: string | null;
  review: number;
  held: number;
  plan_json: string | null;
  status: StudioStatus;
  stage: string;
  progress: number;
  attempts: number;
  scenes_json: string;
  duration_ms: number | null;
  files_json: string;
  qa_json: string | null;
  usage_json: string | null;
  notes_json: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function toStudio(row: StudioRow): Studio {
  return { id: row.id, title: row.title, ownerName: row.owner_name, currentVersion: row.current_version, createdAt: row.created_at, updatedAt: row.updated_at };
}

/** Parses a stored request or plan; rows saved while the Piper voice existed read as the natural voice. */
function parseStored(json: string): unknown {
  return JSON.parse(json, (key, value: unknown) => (key === "voice" && value === "piper" ? "natural" : value));
}

function toVersion(row: VersionRow): StudioVersion {
  return {
    studioId: row.studio_id,
    version: row.version,
    request: StudioRequest.parse(parseStored(row.request_json)),
    ...(row.instruction ? { instruction: row.instruction } : {}),
    ...(row.parent_version !== null ? { parentVersion: row.parent_version } : {}),
    ...(row.keep_json ? { keep: JSON.parse(row.keep_json) as string[] } : {}),
    review: row.review === 1,
    ...(row.plan_json ? { plan: StudioPlan.parse(parseStored(row.plan_json)) } : {}),
    status: row.status,
    held: row.held === 1,
    stage: row.stage,
    progress: row.progress,
    attempts: row.attempts,
    scenes: JSON.parse(row.scenes_json) as StudioSceneState[],
    ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
    files: JSON.parse(row.files_json) as StudioFiles,
    ...(row.qa_json ? { qa: JSON.parse(row.qa_json) as StudioQa } : {}),
    ...(row.usage_json ? { usage: JSON.parse(row.usage_json) as StudioUsage } : {}),
    notes: JSON.parse(row.notes_json) as string[],
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface NewVersion {
  request: StudioRequest;
  plan?: StudioPlan;
  review: boolean;
  instruction?: string;
  parentVersion?: number;
  keep?: string[];
}

/** The owner name of videos asked from Ovante's workspace: they stay out of JARVIS's chat, Creaciones and lists. */
export const EXTERNAL_SOURCE = "Ovante";

/** Studio projects and their versions: every change is a new version, and a ready one is never overwritten. */
export class StudioStore {
  constructor(private readonly db: Db) {}

  create(input: NewVersion, title: string, ownerName: string, now: Date): StudioVersion {
    const id = randomUUID();
    const at = now.toISOString();
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO studios (id, title, owner_name, current_version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)").run(id, title, ownerName, at, at);
      this.insertVersion(id, 1, input, at);
    })();
    return this.require(id, 1);
  }

  /** A new version that replaces whatever of the previous one was still working. */
  revise(studioId: string, input: NewVersion, now: Date): StudioVersion | undefined {
    const studio = this.get(studioId);
    if (!studio) return undefined;
    const version = studio.currentVersion + 1;
    const at = now.toISOString();
    this.db.transaction(() => {
      this.db.prepare(`UPDATE studio_versions SET status = 'cancelled', stage = 'Reemplazada por una versión nueva', updated_at = ? WHERE studio_id = ? AND status IN ('queued', 'planning', 'draft', 'voice', 'render', 'mix', 'verify')`).run(at, studioId);
      this.insertVersion(studioId, version, { ...input, parentVersion: input.parentVersion ?? studio.currentVersion }, at);
      this.db.prepare("UPDATE studios SET current_version = ?, updated_at = ? WHERE id = ?").run(version, at, studioId);
    })();
    return this.require(studioId, version);
  }

  get(studioId: string): Studio | undefined {
    const row = this.db.prepare("SELECT * FROM studios WHERE id = ?").get(studioId) as StudioRow | undefined;
    return row ? toStudio(row) : undefined;
  }

  version(studioId: string, version?: number): StudioVersion | undefined {
    const number = version ?? this.get(studioId)?.currentVersion;
    if (number === undefined) return undefined;
    const row = this.db.prepare("SELECT * FROM studio_versions WHERE studio_id = ? AND version = ?").get(studioId, number) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  versions(studioId: string): StudioVersion[] {
    return (this.db.prepare("SELECT * FROM studio_versions WHERE studio_id = ? ORDER BY version").all(studioId) as VersionRow[]).map(toVersion);
  }

  latestReady(studioId: string): StudioVersion | undefined {
    const row = this.db.prepare("SELECT * FROM studio_versions WHERE studio_id = ? AND status = 'ready' ORDER BY version DESC LIMIT 1").get(studioId) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  list(limit: number, includeExternal = false): (Studio & { status: StudioStatus; durationMs?: number })[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, v.status AS status, v.duration_ms AS duration_ms FROM studios s
         JOIN studio_versions v ON v.studio_id = s.id AND v.version = s.current_version
         ${includeExternal ? "" : "WHERE s.owner_name <> ?"} ORDER BY s.updated_at DESC LIMIT ?`,
      )
      .all(...(includeExternal ? [limit] : [EXTERNAL_SOURCE, limit])) as (StudioRow & { status: StudioStatus; duration_ms: number | null })[];
    return rows.map((row) => ({ ...toStudio(row), status: row.status, ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}) }));
  }

  /** Takes the oldest queued version, or one whose worker died mid-way, under a lease. */
  claimNext(now: Date, leaseMs: number): StudioVersion | undefined {
    const at = now.toISOString();
    const lease = new Date(now.getTime() + leaseMs).toISOString();
    return this.db.transaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM studio_versions WHERE status = 'queued' OR (status IN ('planning', 'voice', 'render', 'mix', 'verify') AND lease_until < ?) ORDER BY created_at LIMIT 1`)
        .get(at) as VersionRow | undefined;
      if (!row) return undefined;
      if (row.attempts >= MAX_STUDIO_ATTEMPTS) {
        this.db.prepare("UPDATE studio_versions SET status = 'failed', error = ?, lease_until = NULL, updated_at = ? WHERE studio_id = ? AND version = ?").run("Se cortó varias veces mientras se armaba.", at, row.studio_id, row.version);
        return undefined;
      }
      const first = row.plan_json ? "voice" : "planning";
      this.db
        .prepare("UPDATE studio_versions SET status = ?, stage = ?, attempts = attempts + 1, lease_until = ?, error = NULL, updated_at = ? WHERE studio_id = ? AND version = ?")
        .run(first, first === "planning" ? "Escribiendo el guion" : "Preparando la voz", lease, at, row.studio_id, row.version);
      return this.require(row.studio_id, row.version);
    })();
  }

  /** Puts back what this worker was making when it is told to stop, so a deploy costs neither a wait nor an attempt. A crash does not come through here and still counts. */
  requeueWorking(now: Date): number {
    return this.db
      .prepare("UPDATE studio_versions SET status = 'queued', stage = 'En cola', attempts = MAX(attempts - 1, 0), lease_until = NULL, updated_at = ? WHERE status IN ('planning', 'voice', 'render', 'mix', 'verify')")
      .run(now.toISOString()).changes;
  }

  /** Moves a working version forward; false when it was cancelled meanwhile. */
  stage(studioId: string, version: number, status: StudioStatus, stage: string, progress: number, now: Date, leaseMs: number): boolean {
    return (
      this.db
        .prepare(`UPDATE studio_versions SET status = ?, stage = ?, progress = ?, lease_until = ?, updated_at = ? WHERE studio_id = ? AND version = ? AND status IN ('planning', 'voice', 'render', 'mix', 'verify')`)
        .run(status, stage.slice(0, 80), Math.min(Math.max(progress, 0), 1), new Date(now.getTime() + leaseMs).toISOString(), now.toISOString(), studioId, version).changes > 0
    );
  }

  savePlan(studioId: string, version: number, plan: StudioPlan, notes: string[], now: Date): void {
    this.db.prepare("UPDATE studio_versions SET plan_json = ?, notes_json = ?, duration_ms = ?, updated_at = ? WHERE studio_id = ? AND version = ?").run(JSON.stringify(plan), JSON.stringify(notes), plan.scenes.reduce((sum, scene) => sum + scene.durationMs, 0), now.toISOString(), studioId, version);
    this.db.prepare("UPDATE studios SET title = ?, updated_at = ? WHERE id = ?").run(plan.title, now.toISOString(), studioId);
  }

  saveScenes(studioId: string, version: number, scenes: StudioSceneState[], durationMs: number, now: Date): void {
    this.db.prepare("UPDATE studio_versions SET scenes_json = ?, duration_ms = ?, updated_at = ? WHERE studio_id = ? AND version = ?").run(JSON.stringify(scenes), durationMs, now.toISOString(), studioId, version);
  }

  /** The plan is written and waits for the owner's go-ahead. */
  hold(studioId: string, version: number, now: Date): boolean {
    return (
      this.db
        .prepare(`UPDATE studio_versions SET status = 'draft', stage = 'Esperando tu visto bueno del guion', lease_until = NULL, updated_at = ? WHERE studio_id = ? AND version = ? AND status IN ('planning', 'voice', 'render', 'mix', 'verify')`)
        .run(now.toISOString(), studioId, version).changes > 0
    );
  }

  approve(studioId: string, version: number, now: Date): boolean {
    const changes = this.db.prepare(`UPDATE studio_versions SET status = 'queued', stage = 'En cola', review = 0, attempts = 0, updated_at = ? WHERE studio_id = ? AND version = ? AND status = 'draft'`).run(now.toISOString(), studioId, version).changes;
    if (changes) this.touch(studioId, now);
    return changes > 0;
  }

  finish(studioId: string, version: number, result: { files: StudioFiles; qa: StudioQa; usage: StudioUsage; durationMs: number }, now: Date): boolean {
    const held = result.qa.checks.some((check) => !check.ok && check.grave);
    const changes = this.db
      .prepare(`UPDATE studio_versions SET status = 'ready', held = ?, stage = ?, progress = 1, files_json = ?, qa_json = ?, usage_json = ?, duration_ms = ?, lease_until = NULL, updated_at = ? WHERE studio_id = ? AND version = ? AND status IN ('planning', 'voice', 'render', 'mix', 'verify')`)
      .run(held ? 1 : 0, held ? "Para revisar" : "Listo", JSON.stringify(result.files), JSON.stringify(result.qa), JSON.stringify(result.usage), result.durationMs, now.toISOString(), studioId, version).changes;
    if (changes) this.touch(studioId, now);
    return changes > 0;
  }

  /** A person watched a held version and lets it out. */
  release(studioId: string, version: number, now: Date): boolean {
    const changes = this.db.prepare("UPDATE studio_versions SET held = 0, stage = 'Listo', updated_at = ? WHERE studio_id = ? AND version = ? AND status = 'ready' AND held = 1").run(now.toISOString(), studioId, version).changes;
    if (changes) this.touch(studioId, now);
    return changes > 0;
  }

  /** A retryable failure goes back to the queue while attempts remain. */
  fail(studioId: string, version: number, error: string, retry: boolean, now: Date): StudioStatus | undefined {
    const current = this.version(studioId, version);
    if (!current || TERMINAL.includes(current.status)) return current?.status;
    const status: StudioStatus = retry && current.attempts < MAX_STUDIO_ATTEMPTS ? "queued" : "failed";
    this.db.prepare("UPDATE studio_versions SET status = ?, error = ?, lease_until = NULL, updated_at = ? WHERE studio_id = ? AND version = ?").run(status, error.slice(0, 400), now.toISOString(), studioId, version);
    this.touch(studioId, now);
    return status;
  }

  /** Stops a version the owner no longer wants. */
  cancel(studioId: string, version: number, now: Date): boolean {
    const changes = this.db
      .prepare(`UPDATE studio_versions SET status = 'cancelled', stage = 'Cancelado', lease_until = NULL, updated_at = ? WHERE studio_id = ? AND version = ? AND status IN ('queued', 'planning', 'draft', 'voice', 'render', 'mix', 'verify')`)
      .run(now.toISOString(), studioId, version).changes;
    if (changes) this.touch(studioId, now);
    return changes > 0;
  }

  /** Puts a failed or cancelled version back in the queue with a fresh set of attempts. */
  retry(studioId: string, version: number, now: Date): boolean {
    const changes = this.db
      .prepare(`UPDATE studio_versions SET status = 'queued', stage = 'En cola', progress = 0, attempts = 0, error = NULL, lease_until = NULL, updated_at = ? WHERE studio_id = ? AND version = ? AND status IN ('failed', 'cancelled')`)
      .run(now.toISOString(), studioId, version).changes;
    if (changes) this.touch(studioId, now);
    return changes > 0;
  }

  isWorking(studioId: string, version: number): boolean {
    return STUDIO_WORKING.includes(this.version(studioId, version)?.status ?? "cancelled");
  }

  brand(): StudioBrand | undefined {
    const row = this.db.prepare("SELECT brand_json FROM studio_brand WHERE id = 1").get() as { brand_json: string } | undefined;
    return row ? StudioBrand.parse(JSON.parse(row.brand_json)) : undefined;
  }

  saveBrand(brand: StudioBrand, now: Date): void {
    this.db
      .prepare("INSERT INTO studio_brand (id, brand_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET brand_json = excluded.brand_json, updated_at = excluded.updated_at")
      .run(JSON.stringify(brand), now.toISOString());
  }

  card(studioId: string, versionNumber?: number): StudioCard | undefined {
    const studio = this.get(studioId);
    const version = this.version(studioId, versionNumber);
    if (!studio || !version) return undefined;
    return {
      kind: "studio",
      studioId,
      version: version.version,
      title: version.plan?.title ?? studio.title,
      format: version.plan?.format ?? version.request.format ?? "vertical",
      status: version.status,
      ...(version.held ? { held: true } : {}),
      stage: version.stage,
      progress: version.progress,
      ...(version.durationMs !== undefined ? { durationMs: version.durationMs } : {}),
      scenes: version.scenes.map((scene) => ({ id: scene.id, name: scene.name, durationMs: scene.durationMs, ...(scene.reused ? { reused: true } : {}) })),
      files: { ...(version.files.full ? { full: version.files.full } : {}), ...(version.files.light ? { light: version.files.light } : {}), ...(version.files.thumbnail ? { thumbnail: version.files.thumbnail } : {}), ...(version.files.srt ? { srt: version.files.srt } : {}), ...(version.files.size ? { size: version.files.size } : {}) },
      notes: version.notes.slice(0, 10),
      ...(version.error ? { error: version.error } : {}),
      updatedAt: version.updatedAt,
    };
  }

  private insertVersion(studioId: string, version: number, input: NewVersion, at: string): void {
    this.db
      .prepare(
        `INSERT INTO studio_versions (studio_id, version, request_json, instruction, parent_version, keep_json, review, plan_json, status, stage, notes_json, duration_ms, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'En cola', ?, ?, ?, ?)`,
      )
      .run(studioId, version, JSON.stringify(input.request), input.instruction ?? null, input.parentVersion ?? null, input.keep ? JSON.stringify(input.keep) : null, input.review ? 1 : 0, input.plan ? JSON.stringify(input.plan) : null, JSON.stringify(input.plan?.notes ?? []), input.plan ? input.plan.scenes.reduce((sum, scene) => sum + scene.durationMs, 0) : null, at, at);
  }

  private touch(studioId: string, now: Date): void {
    this.db.prepare("UPDATE studios SET updated_at = ? WHERE id = ?").run(now.toISOString(), studioId);
  }

  private require(studioId: string, version: number): StudioVersion {
    const found = this.version(studioId, version);
    if (!found) throw new Error("studio version not found");
    return found;
  }
}
