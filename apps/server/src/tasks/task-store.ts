import { randomUUID } from "node:crypto";
import type { PublicationStatus, TaskBlocker, TaskPhase, TaskStatus, TaskTarget } from "@jarvis/contracts";
import type { Db } from "../db/database.js";
import type { ExecutionReport, ReviewResult, TaskEvidence, TaskSpec } from "./schemas.js";

/**
 * A deliverable is something the owner asked JARVIS to produce and follows in Proyectos. Internal
 * work (Construir's publications, changes to JARVIS itself, synthetic demos) never shows there.
 */
export type TaskKind = "deliverable" | "internal";

interface TaskRow {
  id: string;
  ref: number;
  title: string;
  request: string;
  project: string | null;
  source: string;
  external_ref: string | null;
  kind: TaskKind;
  status: TaskStatus;
  phase: TaskPhase | null;
  paused: number;
  iteration: number;
  fix_rounds: number;
  attempts: number;
  not_before: string | null;
  spec_json: string | null;
  report_json: string | null;
  review_json: string | null;
  evidence_json: string | null;
  blocker_json: string | null;
  pending_feedback_json: string;
  owner_notes_json: string;
  executor_session_id: string | null;
  planner_session_id: string | null;
  cost_usd: number;
  budget_usd: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  archived_at: string | null;
  target_json: string | null;
}

export interface Task {
  id: string;
  ref: number;
  title: string;
  request: string;
  project?: string;
  source: string;
  externalRef?: string;
  kind: TaskKind;
  status: TaskStatus;
  phase: TaskPhase | null;
  paused: boolean;
  iteration: number;
  fixRounds: number;
  attempts: number;
  notBefore?: string;
  spec?: TaskSpec;
  report?: ExecutionReport;
  review?: ReviewResult;
  evidence?: TaskEvidence;
  blocker?: TaskBlocker;
  pendingFeedback: string[];
  /** What the owner asked or answered after the request and the executor already took, in order. */
  ownerNotes: string[];
  executorSessionId?: string;
  plannerSessionId?: string;
  costUsd: number;
  budgetUsd: number;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  /** Hidden from build mode by the owner; the task and its history stay. */
  archivedAt?: string;
  /** The repository or new project the result can be shipped to. */
  target?: TaskTarget;
}

/** `jarvis` publishes a build task to production; the others ship a task to GitHub (and Vercel for a new project). */
export type PublicationKind = "jarvis" | "pr" | "main" | "new";
/** A new project ships a review version first when someone has to approve it before it goes to production. */
export type PublicationStage = "preview" | "production";

/** A task's way out after the owner tapped Publish or one of the ship buttons. */
/** A capture the audit took: its file in the audit's folder and the view it was taken at. */
export interface AuditShot {
  file: string;
  view: string;
}

/** The audit of a review version in a real browser: asked, measured, or left out with the reason. */
export type PublicationAudit =
  | { status: "pending"; review: string; at: string }
  | { status: "done"; problems: string[]; returned: boolean; folder?: string; shots?: AuditShot[] }
  | { status: "skipped"; reason: string };

export interface Publication {
  id: string;
  taskId: string;
  kind: PublicationKind;
  stage?: PublicationStage;
  url?: string;
  repo?: string;
  deployment?: string;
  status: PublicationStatus;
  commitTitle: string;
  step?: string;
  commitSha?: string;
  message?: string;
  audit?: PublicationAudit;
  requestedAt: string;
  updatedAt: string;
}

export interface PublicationPatch {
  status: PublicationStatus;
  /** How a project publication really shipped, when it differs from what was asked. */
  kind?: PublicationKind;
  step?: string;
  commitSha?: string;
  message?: string;
  url?: string;
  repo?: string;
  deployment?: string;
}

interface PublicationRow {
  id: string;
  task_id: string;
  kind: PublicationKind;
  stage: PublicationStage | null;
  url: string | null;
  repo: string | null;
  deployment: string | null;
  status: PublicationStatus;
  commit_title: string;
  step: string | null;
  commit_sha: string | null;
  message: string | null;
  audit_json: string | null;
  requested_at: string;
  updated_at: string;
}

function toPublication(row: PublicationRow): Publication {
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind,
    ...(row.stage ? { stage: row.stage } : {}),
    ...(row.url ? { url: row.url } : {}),
    ...(row.repo ? { repo: row.repo } : {}),
    ...(row.deployment ? { deployment: row.deployment } : {}),
    status: row.status,
    commitTitle: row.commit_title,
    ...(row.step ? { step: row.step } : {}),
    ...(row.commit_sha ? { commitSha: row.commit_sha } : {}),
    ...(row.audit_json ? { audit: JSON.parse(row.audit_json) as PublicationAudit } : {}),
    ...(row.message ? { message: row.message } : {}),
    requestedAt: row.requested_at,
    updatedAt: row.updated_at,
  };
}

export interface TaskRun {
  id: string;
  taskId: string;
  phase: TaskPhase;
  iteration: number;
}

export interface TaskEvent {
  id: number;
  taskId: string;
  kind: string;
  message: string;
  notify: boolean;
  createdAt: string;
}

/** An event with what it carries; events the runner writes name their run in `data.run`. */
export interface TaskEventRecord extends TaskEvent {
  data?: Record<string, unknown>;
}

/** One recorded agent session for a phase, as the runner closed it. */
export interface TaskRunRecord {
  id: string;
  phase: TaskPhase;
  iteration: number;
  status: "running" | "succeeded" | "failed" | "interrupted";
  models: string[];
  errorCode?: string;
  errorMessage?: string;
  startedAt: string;
  endedAt?: string;
}

export interface TaskApproval {
  id: string;
  kind: string;
  description: string;
  status: "pending" | "approved" | "rejected";
  requestedAt: string;
  decidedAt?: string;
}

export interface Attachment {
  id: string;
  taskId?: string;
  name: string;
  mediaType: string;
  size: number;
  sha256: string;
}

export interface NewTask {
  title: string;
  request: string;
  project?: string;
  source?: string;
  externalRef?: string;
  /** Decided by whoever creates the task; nothing guesses it later from titles. */
  kind: TaskKind;
  budgetUsd: number;
  attachmentIds?: string[];
  target?: TaskTarget;
}

export interface RunOutcome {
  status: "succeeded" | "failed" | "interrupted";
  sessionId?: string;
  models: string[];
  costUsd: number;
  turns: number;
  planUtilization?: number;
  errorCode?: string;
  errorMessage?: string;
}

/** Columns a caller may change on a task, with their in-memory shape. */
export interface TaskPatch {
  status?: TaskStatus;
  phase?: TaskPhase | null;
  paused?: boolean;
  iteration?: number;
  fixRounds?: number;
  attempts?: number;
  notBefore?: string | null;
  spec?: TaskSpec;
  report?: ExecutionReport;
  review?: ReviewResult | null;
  evidence?: TaskEvidence;
  blocker?: TaskBlocker | null;
  pendingFeedback?: string[];
  ownerNotes?: string[];
  executorSessionId?: string | null;
  plannerSessionId?: string | null;
  budgetUsd?: number;
  finishedAt?: string | null;
}

const json = (value: unknown) => (value === null || value === undefined ? null : JSON.stringify(value));
const parse = <T>(value: string | null): T | undefined => (value === null ? undefined : (JSON.parse(value) as T));

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    ref: row.ref,
    title: row.title,
    request: row.request,
    project: row.project ?? undefined,
    source: row.source,
    externalRef: row.external_ref ?? undefined,
    kind: row.kind,
    status: row.status,
    phase: row.phase,
    paused: row.paused === 1,
    iteration: row.iteration,
    fixRounds: row.fix_rounds,
    attempts: row.attempts,
    notBefore: row.not_before ?? undefined,
    spec: parse(row.spec_json),
    report: parse(row.report_json),
    review: parse(row.review_json),
    evidence: parse(row.evidence_json),
    blocker: parse(row.blocker_json),
    pendingFeedback: JSON.parse(row.pending_feedback_json) as string[],
    ownerNotes: JSON.parse(row.owner_notes_json) as string[],
    executorSessionId: row.executor_session_id ?? undefined,
    plannerSessionId: row.planner_session_id ?? undefined,
    costUsd: row.cost_usd,
    budgetUsd: row.budget_usd,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at ?? undefined,
    archivedAt: row.archived_at ?? undefined,
    target: parse(row.target_json),
  };
}

function toColumns(patch: TaskPatch): Record<string, unknown> {
  const columns: Record<string, unknown> = {};
  const set = (column: string, value: unknown) => {
    if (value !== undefined) columns[column] = value;
  };
  set("status", patch.status);
  set("phase", patch.phase);
  set("paused", patch.paused === undefined ? undefined : patch.paused ? 1 : 0);
  set("iteration", patch.iteration);
  set("fix_rounds", patch.fixRounds);
  set("attempts", patch.attempts);
  set("not_before", patch.notBefore);
  set("spec_json", patch.spec === undefined ? undefined : json(patch.spec));
  set("report_json", patch.report === undefined ? undefined : json(patch.report));
  set("review_json", patch.review === undefined ? undefined : json(patch.review));
  set("evidence_json", patch.evidence === undefined ? undefined : json(patch.evidence));
  set("blocker_json", patch.blocker === undefined ? undefined : json(patch.blocker));
  set("pending_feedback_json", patch.pendingFeedback === undefined ? undefined : JSON.stringify(patch.pendingFeedback));
  set("owner_notes_json", patch.ownerNotes === undefined ? undefined : JSON.stringify(patch.ownerNotes));
  set("executor_session_id", patch.executorSessionId);
  set("planner_session_id", patch.plannerSessionId);
  set("budget_usd", patch.budgetUsd);
  set("finished_at", patch.finishedAt);
  return columns;
}

/** The version that was in production before the one that is there now, when the last thing published was a production version. */
export function previousLive(publications: readonly Publication[]): Publication | undefined {
  const current = publications.at(-1);
  if (current?.status !== "published" || current.stage !== "production" || !current.deployment) return undefined;
  return publications.findLast((publication) => publication.status === "published" && publication.stage === "production" && publication.deployment && publication.deployment !== current.deployment);
}

/**
 * Persistence for delegated tasks in the work database. State lives here, never in an
 * agent session, so any run can be resumed or redone after a crash.
 */
export class TaskStore {
  constructor(private readonly db: Db) {}

  /** Creates a task, or returns the existing one when the same source reference was already ingested. */
  create(input: NewTask, now: Date): Task {
    return this.db
      .transaction(() => {
        const source = input.source ?? "manual";
        if (input.externalRef) {
          const existing = this.db.prepare("SELECT * FROM tasks WHERE source = ? AND external_ref = ?").get(source, input.externalRef) as
            | TaskRow
            | undefined;
          if (existing) return toTask(existing);
        }
        const id = randomUUID();
        const at = now.toISOString();
        const ref = (this.db.prepare("SELECT COALESCE(MAX(ref), 0) + 1 AS next FROM tasks").get() as { next: number }).next;
        this.db
          .prepare(
            `INSERT INTO tasks (id, ref, title, request, project, source, external_ref, kind, status, phase, budget_usd, created_at, updated_at, target_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'plan', ?, ?, ?, ?)`,
          )
          .run(id, ref, input.title, input.request, input.project ?? null, source, input.externalRef ?? null, input.kind, input.budgetUsd, at, at, input.target ? JSON.stringify(input.target) : null);
        for (const attachmentId of input.attachmentIds ?? []) {
          this.db.prepare("UPDATE task_attachments SET task_id = ? WHERE id = ? AND task_id IS NULL").run(id, attachmentId);
        }
        this.addEvent(id, "created", "Tarea creada", false, now);
        return this.require(id);
      })
      .immediate();
  }

  get(id: string): Task | undefined {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | undefined;
    return row ? toTask(row) : undefined;
  }

  getByRef(ref: number): Task | undefined {
    const row = this.db.prepare("SELECT * FROM tasks WHERE ref = ?").get(ref) as TaskRow | undefined;
    return row ? toTask(row) : undefined;
  }

  require(id: string): Task {
    const task = this.get(id);
    if (!task) throw new Error(`task ${id} not found`);
    return task;
  }

  list(filter: "active" | "finished" | "all", limit: number): Task[] {
    const where =
      filter === "active"
        ? "WHERE status IN ('queued', 'running', 'awaiting_owner', 'ready')"
        : filter === "finished"
          ? "WHERE status IN ('accepted', 'failed', 'cancelled')"
          : "";
    const rows = this.db.prepare(`SELECT * FROM tasks ${where} ORDER BY updated_at DESC LIMIT ?`).all(limit) as TaskRow[];
    return rows.map(toTask);
  }

  /** The latest tasks of one project, most recently updated first. */
  listByProject(project: string, limit: number): Task[] {
    const rows = this.db.prepare("SELECT * FROM tasks WHERE project = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT ?").all(project, limit) as TaskRow[];
    return rows.map(toTask);
  }

  /** The latest deliverables not archived, most recently updated first. */
  listDeliverables(limit: number): Task[] {
    const rows = this.db.prepare("SELECT * FROM tasks WHERE kind = 'deliverable' AND archived_at IS NULL ORDER BY updated_at DESC LIMIT ?").all(limit) as TaskRow[];
    return rows.map(toTask);
  }

  /** Every run of a task in the order it started. */
  runs(taskId: string): TaskRunRecord[] {
    const rows = this.db
      .prepare("SELECT id, phase, iteration, status, models_json, error_code, error_message, started_at, ended_at FROM task_runs WHERE task_id = ? ORDER BY started_at, rowid")
      .all(taskId) as {
      id: string;
      phase: TaskPhase;
      iteration: number;
      status: TaskRunRecord["status"];
      models_json: string;
      error_code: string | null;
      error_message: string | null;
      started_at: string;
      ended_at: string | null;
    }[];
    return rows.map((row) => ({
      id: row.id,
      phase: row.phase,
      iteration: row.iteration,
      status: row.status,
      models: JSON.parse(row.models_json) as string[],
      ...(row.error_code ? { errorCode: row.error_code } : {}),
      ...(row.error_message ? { errorMessage: row.error_message } : {}),
      startedAt: row.started_at,
      ...(row.ended_at ? { endedAt: row.ended_at } : {}),
    }));
  }

  /** The latest events of a task with their data, oldest first. */
  history(taskId: string, limit: number): TaskEventRecord[] {
    const rows = this.db
      .prepare("SELECT id, task_id, kind, message, notify, data_json, created_at FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT ?")
      .all(taskId, limit) as { id: number; task_id: string; kind: string; message: string; notify: number; data_json: string | null; created_at: string }[];
    return rows.reverse().map((row) => ({
      id: row.id,
      taskId: row.task_id,
      kind: row.kind,
      message: row.message,
      notify: row.notify === 1,
      createdAt: row.created_at,
      ...(row.data_json ? { data: JSON.parse(row.data_json) as Record<string, unknown> } : {}),
    }));
  }

  approvals(taskId: string): TaskApproval[] {
    const rows = this.db
      .prepare("SELECT id, kind, description, status, requested_at, decided_at FROM task_approvals WHERE task_id = ? ORDER BY requested_at, rowid")
      .all(taskId) as { id: string; kind: string; description: string; status: TaskApproval["status"]; requested_at: string; decided_at: string | null }[];
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      description: row.description,
      status: row.status,
      requestedAt: row.requested_at,
      ...(row.decided_at ? { decidedAt: row.decided_at } : {}),
    }));
  }

  /**
   * Applies a patch. With `expect`, the update only happens while the task is still in
   * one of those statuses, so concurrent owner and runner decisions never overwrite each other.
   */
  archive(id: string, now: Date): void {
    const at = now.toISOString();
    this.db.prepare("UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?").run(at, at, id);
  }

  update(id: string, patch: TaskPatch, now: Date, expect?: readonly TaskStatus[]): boolean {
    const columns = { ...toColumns(patch), updated_at: now.toISOString() };
    const assignments = Object.keys(columns).map((column) => `${column} = @${column}`);
    const guard = expect ? ` AND status IN (${expect.map((status) => `'${status}'`).join(", ")})` : "";
    const result = this.db.prepare(`UPDATE tasks SET ${assignments.join(", ")} WHERE id = @id${guard}`).run({ ...columns, id });
    return result.changes > 0;
  }

  addCost(id: string, costUsd: number): void {
    this.db.prepare("UPDATE tasks SET cost_usd = cost_usd + ? WHERE id = ?").run(costUsd, id);
  }

  addEvent(taskId: string, kind: string, message: string, notify: boolean, now: Date, data?: unknown): void {
    this.db
      .prepare("INSERT INTO task_events (task_id, kind, message, notify, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(taskId, kind, message, notify ? 1 : 0, json(data), now.toISOString());
  }

  events(taskId: string, limit = 20): TaskEvent[] {
    const rows = this.db
      .prepare("SELECT id, task_id, kind, message, notify, created_at FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT ?")
      .all(taskId, limit) as { id: number; task_id: string; kind: string; message: string; notify: number; created_at: string }[];
    return rows.reverse().map((row) => ({
      id: row.id,
      taskId: row.task_id,
      kind: row.kind,
      message: row.message,
      notify: row.notify === 1,
      createdAt: row.created_at,
    }));
  }

  /** Events the owner should be told about, after a cursor. */
  notifiableEvents(afterId: number, limit = 50): TaskEvent[] {
    const rows = this.db
      .prepare("SELECT id, task_id, kind, message, notify, created_at FROM task_events WHERE notify = 1 AND id > ? ORDER BY id LIMIT ?")
      .all(afterId, limit) as { id: number; task_id: string; kind: string; message: string; notify: number; created_at: string }[];
    return rows.map((row) => ({ id: row.id, taskId: row.task_id, kind: row.kind, message: row.message, notify: true, createdAt: row.created_at }));
  }

  /**
   * Atomically moves the oldest claimable task to `running` and opens a leased run for it.
   * The partial unique index on task_runs makes a second active run for the same task impossible.
   */
  claimNext(now: Date, leaseMs: number): { task: Task; run: TaskRun } | undefined {
    return this.db
      .transaction(() => {
        const at = now.toISOString();
        const row = this.db
          .prepare(
            `SELECT * FROM tasks WHERE status = 'queued' AND paused = 0 AND phase IS NOT NULL
             AND (not_before IS NULL OR not_before <= ?) ORDER BY updated_at LIMIT 1`,
          )
          .get(at) as TaskRow | undefined;
        if (!row || !row.phase) return undefined;
        this.db.prepare("UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued'").run(at, row.id);
        const run: TaskRun = { id: randomUUID(), taskId: row.id, phase: row.phase, iteration: row.iteration };
        this.db
          .prepare(
            `INSERT INTO task_runs (id, task_id, phase, iteration, status, lease_until, started_at)
             VALUES (?, ?, ?, ?, 'running', ?, ?)`,
          )
          .run(run.id, run.taskId, run.phase, run.iteration, new Date(now.getTime() + leaseMs).toISOString(), at);
        return { task: this.require(row.id), run };
      })
      .immediate();
  }

  /** Extends a run's lease. Returns false when the run is no longer active. */
  renewLease(runId: string, now: Date, leaseMs: number): boolean {
    const result = this.db
      .prepare("UPDATE task_runs SET lease_until = ? WHERE id = ? AND status = 'running'")
      .run(new Date(now.getTime() + leaseMs).toISOString(), runId);
    return result.changes > 0;
  }

  /** Closes a run once and adds its cost to the task. Closing an already closed run changes nothing. */
  finishRun(run: TaskRun, outcome: RunOutcome, now: Date): void {
    this.db
      .transaction(() => {
        const closed = this.db
          .prepare(
            `UPDATE task_runs SET status = ?, session_id = ?, models_json = ?, cost_usd = ?, turns = ?, plan_utilization = ?,
             error_code = ?, error_message = ?, ended_at = ?, lease_until = NULL WHERE id = ? AND status = 'running'`,
          )
          .run(
            outcome.status,
            outcome.sessionId ?? null,
            JSON.stringify(outcome.models),
            outcome.costUsd,
            outcome.turns,
            outcome.planUtilization ?? null,
            outcome.errorCode ?? null,
            outcome.errorMessage?.slice(0, 500) ?? null,
            now.toISOString(),
            run.id,
          );
        if (closed.changes > 0) this.addCost(run.taskId, outcome.costUsd);
      })
      .immediate();
  }

  /** Runs whose lease expired: their process died. Marks them interrupted and returns their tasks. */
  expireRuns(now: Date): TaskRun[] {
    return this.db
      .transaction(() => {
        const rows = this.db
          .prepare("SELECT id, task_id, phase, iteration FROM task_runs WHERE status = 'running' AND lease_until <= ?")
          .all(now.toISOString()) as { id: string; task_id: string; phase: TaskPhase; iteration: number }[];
        for (const row of rows) {
          this.db
            .prepare("UPDATE task_runs SET status = 'interrupted', error_code = 'lease_expired', ended_at = ?, lease_until = NULL WHERE id = ?")
            .run(now.toISOString(), row.id);
        }
        return rows.map((row) => ({ id: row.id, taskId: row.task_id, phase: row.phase, iteration: row.iteration }));
      })
      .immediate();
  }

  runCount(taskId: string): number {
    return (this.db.prepare("SELECT count(*) AS n FROM task_runs WHERE task_id = ?").get(taskId) as { n: number }).n;
  }

  beat(now: Date, info: object): void {
    this.db
      .prepare("INSERT INTO runner_heartbeat (id, at, info_json) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, info_json = excluded.info_json")
      .run(now.toISOString(), JSON.stringify(info));
  }

  lastBeat(): string | undefined {
    return (this.db.prepare("SELECT at FROM runner_heartbeat WHERE id = 1").get() as { at: string } | undefined)?.at;
  }

  createApproval(taskId: string, kind: string, description: string, now: Date): string {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO task_approvals (id, task_id, kind, description, status, requested_at) VALUES (?, ?, ?, ?, 'pending', ?)")
      .run(id, taskId, kind, description, now.toISOString());
    return id;
  }

  /** Records the owner's decision once. Returns the approval description, or undefined if it was not pending. */
  decideApproval(approvalId: string, taskId: string, decision: "approved" | "rejected", now: Date): string | undefined {
    const row = this.db
      .prepare("SELECT description FROM task_approvals WHERE id = ? AND task_id = ? AND status = 'pending'")
      .get(approvalId, taskId) as { description: string } | undefined;
    if (!row) return undefined;
    const result = this.db
      .prepare("UPDATE task_approvals SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(decision, now.toISOString(), approvalId);
    return result.changes > 0 ? row.description : undefined;
  }

  addAttachment(attachment: Omit<Attachment, "taskId">, now: Date): void {
    this.db
      .prepare("INSERT INTO task_attachments (id, name, media_type, size, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(attachment.id, attachment.name, attachment.mediaType, attachment.size, attachment.sha256, now.toISOString());
  }

  attachments(taskId: string): Attachment[] {
    const rows = this.db
      .prepare("SELECT id, task_id, name, media_type, size, sha256 FROM task_attachments WHERE task_id = ? ORDER BY created_at")
      .all(taskId) as { id: string; task_id: string; name: string; media_type: string; size: number; sha256: string }[];
    return rows.map((row) => ({ id: row.id, taskId: row.task_id, name: row.name, mediaType: row.media_type, size: row.size, sha256: row.sha256 }));
  }

  /** Gives a task the files it does not hold yet, by name and content, and answers which ones were new. */
  bindNewAttachments(taskId: string, ids: readonly string[]): Attachment[] {
    const bind = this.db.prepare(
      `UPDATE task_attachments SET task_id = ? WHERE id = ? AND task_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM task_attachments held WHERE held.task_id = ? AND held.name = task_attachments.name AND held.sha256 = task_attachments.sha256)`,
    );
    const bound = new Set(ids.filter((id) => bind.run(taskId, id, taskId).changes > 0));
    return this.attachments(taskId).filter((attachment) => bound.has(attachment.id));
  }

  unboundAttachments(ids: readonly string[]): string[] {
    return ids.filter((id) => this.db.prepare("SELECT 1 FROM task_attachments WHERE id = ? AND task_id IS NULL").get(id));
  }

  /** Queues a publication unless another one of the same family (JARVIS or projects) is still queued or running. */
  createPublication(taskId: string, commitTitle: string, now: Date, kind: PublicationKind = "jarvis", stage?: PublicationStage): Publication | undefined {
    const family = kind === "jarvis" ? "kind = 'jarvis'" : "kind != 'jarvis'";
    const insert = this.db.transaction(() => {
      if (this.db.prepare(`SELECT 1 FROM task_publications WHERE status IN ('queued', 'running') AND ${family}`).get()) return undefined;
      const id = randomUUID();
      const at = now.toISOString();
      this.db
        .prepare("INSERT INTO task_publications (id, task_id, kind, stage, status, commit_title, requested_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)")
        .run(id, taskId, kind, stage ?? null, commitTitle, at, at);
      return id;
    });
    const id = insert.immediate();
    return id ? this.publicationById(id) : undefined;
  }

  /** Forgets a publication that was asked for and never ran. */
  discardPublication(id: string): void {
    this.db.prepare("DELETE FROM task_publications WHERE id = ? AND status = 'queued'").run(id);
  }

  publicationById(id: string): Publication | undefined {
    const row = this.db.prepare("SELECT * FROM task_publications WHERE id = ?").get(id) as PublicationRow | undefined;
    return row ? toPublication(row) : undefined;
  }

  /** Every publication of a task, oldest first. */
  publications(taskId: string): Publication[] {
    const rows = this.db.prepare("SELECT * FROM task_publications WHERE task_id = ? ORDER BY requested_at, rowid").all(taskId) as PublicationRow[];
    return rows.map(toPublication);
  }

  /** The latest publication of a task, if the owner ever tapped Publish. */
  publication(taskId: string): Publication | undefined {
    const row = this.db.prepare("SELECT * FROM task_publications WHERE task_id = ? ORDER BY requested_at DESC, rowid DESC LIMIT 1").get(taskId) as
      | PublicationRow
      | undefined;
    return row ? toPublication(row) : undefined;
  }

  /**
   * Reviewed tasks that were never published, oldest first. A task from one of `again` (sources whose
   * work is published every time it is reviewed) also counts after it was published and changed.
   */
  readyToPublish(again: readonly string[] = []): Task[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM tasks WHERE status = 'ready' AND archived_at IS NULL
         AND (source IN (SELECT value FROM json_each(?)) OR NOT EXISTS (SELECT 1 FROM task_publications WHERE task_publications.task_id = tasks.id)) ORDER BY updated_at`,
      )
      .all(JSON.stringify(again)) as TaskRow[];
    return rows.map(toTask);
  }

  /** Publications of JARVIS itself waiting for the host publisher. */
  activePublications(): Publication[] {
    const rows = this.db
      .prepare("SELECT * FROM task_publications WHERE status IN ('queued', 'running') AND kind = 'jarvis' ORDER BY requested_at")
      .all() as PublicationRow[];
    return rows.map(toPublication);
  }

  /** The latest review version of each accepted task of `source`, while its audit has not ended. */
  auditable(source: string): Publication[] {
    const rows = this.db
      .prepare(
        `SELECT p.* FROM task_publications p JOIN tasks t ON t.id = p.task_id
         WHERE t.source = ? AND t.status = 'accepted' AND p.stage = 'preview' AND p.status = 'published'
         AND (p.audit_json IS NULL OR json_extract(p.audit_json, '$.status') = 'pending')
         AND p.rowid = (SELECT rowid FROM task_publications WHERE task_id = p.task_id ORDER BY requested_at DESC, rowid DESC LIMIT 1)`,
      )
      .all(source) as PublicationRow[];
    return rows.map(toPublication);
  }

  setAudit(id: string, audit: PublicationAudit): void {
    this.db.prepare("UPDATE task_publications SET audit_json = ? WHERE id = ?").run(JSON.stringify(audit), id);
  }

  /** Publications to GitHub (and Vercel) that have not ended: the server ships them itself, in its own process. */
  activeShipments(): Publication[] {
    const rows = this.db.prepare("SELECT * FROM task_publications WHERE status IN ('queued', 'running') AND kind != 'jarvis' ORDER BY requested_at").all() as PublicationRow[];
    return rows.map(toPublication);
  }

  /** The commit the pull request branch `branch` of `repo` last got from a publication, if any. */
  lastShipped(repo: string, branch: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT p.commit_sha FROM task_publications p JOIN tasks t ON t.id = p.task_id
         WHERE p.status = 'published' AND p.kind = 'pr' AND p.commit_sha IS NOT NULL
         AND json_extract(t.target_json, '$.repo') = ? AND json_extract(t.target_json, '$.branch') = ?
         ORDER BY p.updated_at DESC, p.rowid DESC LIMIT 1`,
      )
      .get(repo, branch) as { commit_sha: string } | undefined;
    return row?.commit_sha;
  }

  /** Moves a publication forward; a finished one never changes again. */
  updatePublication(id: string, patch: PublicationPatch, now: Date): boolean {
    const result = this.db
      .prepare(
        `UPDATE task_publications SET status = ?, kind = COALESCE(?, kind), step = ?, commit_sha = COALESCE(?, commit_sha), message = ?, url = COALESCE(?, url),
         repo = COALESCE(?, repo), deployment = COALESCE(?, deployment), updated_at = ?
         WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .run(patch.status, patch.kind ?? null, patch.step ?? null, patch.commitSha ?? null, patch.message ?? null, patch.url ?? null, patch.repo ?? null, patch.deployment ?? null, now.toISOString(), id);
    return result.changes > 0;
  }
}
