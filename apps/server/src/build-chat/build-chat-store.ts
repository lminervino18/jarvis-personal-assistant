import { randomUUID } from "node:crypto";
import type { Db } from "../db/database.js";

export type BuildRole = "owner" | "assistant" | "system" | "tool";

/** One tool call of the agent, as its activity line shows it. */
export interface BuildToolDetail {
  name: string;
  status: "running" | "ok" | "error";
  input?: string;
  output?: string;
  files?: string[];
}

export interface BuildMessage {
  id: number;
  role: BuildRole;
  text: string;
  createdAt: string;
  /** Files the owner sent with it: their folder under the work directory and their names. */
  files?: { dir: string; names: string[] };
  /** The answers the agent offers when it asks the owner something. */
  options?: string[];
  /** The owner may pick several of the `options`. */
  multiple?: boolean;
  /** The slot of a secret the agent asks the owner for; the value never enters a message. */
  secret?: string;
  /** Non-secret target metadata for `secret` (such as Azure organization/pipelines or Cloudflare account ID). */
  secretMeta?: Record<string, unknown>;
  tool?: BuildToolDetail;
  /** Grows on every write to any message or session, so readers can ask only for what changed. */
  rev: number;
}

interface MessageRow {
  id: number;
  role: BuildRole;
  text: string;
  created_at: string;
  files_json: string | null;
  options_json: string | null;
  multiple: number;
  tool_json: string | null;
  rev: number;
}

const COLUMNS_READ = "id, role, text, created_at, files_json, options_json, multiple, tool_json, rev";
const NEXT_REV = "(SELECT MAX(r) + 1 FROM (SELECT COALESCE(MAX(rev), 0) AS r FROM build_messages UNION ALL SELECT COALESCE(MAX(rev), 0) FROM build_sessions))";

const SECRET_PREFIX = "@secret:";
const secretOf = (row: MessageRow): string | undefined => {
  const first = row.options_json ? (JSON.parse(row.options_json) as string[])[0] : undefined;
  return first?.startsWith(SECRET_PREFIX) ? first.slice(SECRET_PREFIX.length) : undefined;
};
const secretMetaOf = (row: MessageRow): Record<string, unknown> | undefined => {
  if (!secretOf(row) || !row.options_json) return undefined;
  const raw = (JSON.parse(row.options_json) as string[])[1];
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

const toMessage = (row: MessageRow): BuildMessage => ({
  id: row.id,
  role: row.role,
  text: row.text,
  createdAt: row.created_at,
  rev: row.rev,
  ...(row.files_json ? { files: JSON.parse(row.files_json) as BuildMessage["files"] } : {}),
  ...(row.options_json && !secretOf(row) ? { options: JSON.parse(row.options_json) as string[] } : {}),
  ...(secretOf(row) ? { secret: secretOf(row) } : {}),
  ...(secretMetaOf(row) ? { secretMeta: secretMetaOf(row) } : {}),
  ...(row.multiple === 1 ? { multiple: true } : {}),
  ...(row.tool_json ? { tool: JSON.parse(row.tool_json) as BuildToolDetail } : {}),
});

export interface BuildTodo {
  content: string;
  status: "pending" | "in_progress" | "completed";
  activeForm?: string;
}

export type BuildStatus = "idle" | "queued" | "thinking" | "working" | "asking" | "waiting" | "error";

export interface BuildState {
  /** The provider's own session, resumed on every message. */
  sessionId?: string;
  status: BuildStatus;
  activity?: string;
  todos: BuildTodo[];
  resumeAt?: string;
  stopRequested: boolean;
  baseCommit?: string;
  resetNeeded: boolean;
  shipTaskId?: string;
  reportedTaskId?: string;
  failedShips: number;
  error?: string;
  /** The current request changed code or published: real work, not a question. */
  work: boolean;
  /** Its publication waits for another session's to end. */
  publishWaiting: boolean;
  worktree?: string;
  turnStartedAt?: string;
  updatedAt?: string;
}

/** One of the owner's GitHub repositories a session works on instead of JARVIS. */
export interface BuildSessionRepo {
  /** `owner/name`, as GitHub spells it. */
  repo: string;
  /** The branch the session starts from and publishes onto, directly or through a pull request. */
  base: string;
}

/**
 * Another of the owner's repositories a session opened with its `repositorio` tool: the runner asks,
 * the server (which holds the GitHub connection) brings its copy up to date, and the runner makes the
 * session's worktree of it.
 */
export interface BuildOpenedRepo {
  /** `owner/name` in lower case, as the session asked for it. */
  key: string;
  status: "requested" | "ready" | "failed";
  /** Once the server prepared it: the repository as GitHub spells it, its project folder and its base branch; a later failed refresh keeps them. */
  ready?: BuildSessionRepo & { project: string };
  error?: string;
  worktree?: string;
  baseCommit?: string;
}

interface OpenedRepoRow {
  repo: string;
  status: BuildOpenedRepo["status"];
  full_name: string | null;
  project: string | null;
  base: string | null;
  error: string | null;
  worktree: string | null;
  base_commit: string | null;
}

const toOpenedRepo = (row: OpenedRepoRow): BuildOpenedRepo => ({
  key: row.repo,
  status: row.status,
  ...(row.full_name && row.project && row.base ? { ready: { repo: row.full_name, base: row.base, project: row.project } } : {}),
  ...(row.error ? { error: row.error } : {}),
  ...(row.worktree ? { worktree: row.worktree } : {}),
  ...(row.base_commit ? { baseCommit: row.base_commit } : {}),
});

interface SessionRow {
  id: string;
  name: string;
  project: string;
  repo_json: string | null;
  worktree: string | null;
  status: BuildStatus;
  activity: string | null;
  todos_json: string | null;
  error: string | null;
  sdk_session_id: string | null;
  base_commit: string | null;
  reset_needed: number;
  resume_at: string | null;
  stop_requested: number;
  work: number;
  ship_task_id: string | null;
  reported_task_id: string | null;
  failed_ships: number;
  publish_waiting: number;
  turn_started_at: string | null;
  heartbeat_at: string | null;
  viewed_at: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

/** A session as the list of tabs and the runner see it. */
export interface BuildSessionInfo {
  id: string;
  name: string;
  project: string;
  repo?: BuildSessionRepo;
  status: BuildStatus;
  activity?: string;
  work: boolean;
  worktree?: string;
  shipTaskId?: string;
  reportedTaskId?: string;
  heartbeatAt?: string;
  viewedAt?: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

const toInfo = (row: SessionRow): BuildSessionInfo => ({
  id: row.id,
  name: row.name,
  project: row.project,
  status: row.status,
  work: row.work === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...(row.repo_json ? { repo: JSON.parse(row.repo_json) as BuildSessionRepo } : {}),
  ...(row.activity ? { activity: row.activity } : {}),
  ...(row.worktree ? { worktree: row.worktree } : {}),
  ...(row.ship_task_id ? { shipTaskId: row.ship_task_id } : {}),
  ...(row.reported_task_id ? { reportedTaskId: row.reported_task_id } : {}),
  ...(row.heartbeat_at ? { heartbeatAt: row.heartbeat_at } : {}),
  ...(row.viewed_at ? { viewedAt: row.viewed_at } : {}),
  ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
});

const toState = (row: SessionRow): BuildState => ({
  status: row.status,
  todos: row.todos_json ? (JSON.parse(row.todos_json) as BuildTodo[]) : [],
  stopRequested: row.stop_requested === 1,
  resetNeeded: row.reset_needed === 1,
  failedShips: row.failed_ships,
  work: row.work === 1,
  publishWaiting: row.publish_waiting === 1,
  updatedAt: row.updated_at,
  ...(row.sdk_session_id ? { sessionId: row.sdk_session_id } : {}),
  ...(row.activity ? { activity: row.activity } : {}),
  ...(row.resume_at ? { resumeAt: row.resume_at } : {}),
  ...(row.base_commit ? { baseCommit: row.base_commit } : {}),
  ...(row.ship_task_id ? { shipTaskId: row.ship_task_id } : {}),
  ...(row.reported_task_id ? { reportedTaskId: row.reported_task_id } : {}),
  ...(row.error ? { error: row.error } : {}),
  ...(row.worktree ? { worktree: row.worktree } : {}),
  ...(row.turn_started_at ? { turnStartedAt: row.turn_started_at } : {}),
});

const COLUMNS: Record<keyof Omit<BuildState, "updatedAt">, string> = {
  sessionId: "sdk_session_id",
  status: "status",
  activity: "activity",
  todos: "todos_json",
  resumeAt: "resume_at",
  stopRequested: "stop_requested",
  baseCommit: "base_commit",
  resetNeeded: "reset_needed",
  shipTaskId: "ship_task_id",
  reportedTaskId: "reported_task_id",
  failedShips: "failed_ships",
  error: "error",
  work: "work",
  publishWaiting: "publish_waiting",
  worktree: "worktree",
  turnStartedAt: "turn_started_at",
};

const FLAGS = new Set<keyof BuildStatePatch>(["stopRequested", "resetNeeded", "failedShips", "work", "publishWaiting"]);

/** What a patch may change; `null` clears an optional field. */
export type BuildStatePatch = { [K in keyof Omit<BuildState, "updatedAt">]?: BuildState[K] | null };

function toValue(key: keyof BuildStatePatch, value: unknown): string | number | null {
  if (value === null || value === undefined) return key === "todos" ? "[]" : FLAGS.has(key) ? 0 : key === "status" ? "idle" : null;
  if (key === "todos") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  return value as string | number;
}

/** Why a notification goes out: real work finished, a publication landed, the agent asks, or something needs the owner. */
export type BuildNoticeKind = "done" | "question" | "published" | "error";

export interface BuildNotice {
  id: number;
  sessionId: string;
  kind: BuildNoticeKind;
  createdAt: string;
}

/** The session the migration made from the single conversation Construir had before sessions. */
export const FIRST_SESSION = "main";

/**
 * The Construir sessions in `work.db`, shared by the server (which writes the owner's messages and
 * manages sessions) and the agent runner (which answers and keeps each session's state).
 */
export class BuildChatStore {
  constructor(private readonly db: Db) {}

  create(input: { name?: string; project?: string; repo?: BuildSessionRepo; id?: string }, now: Date): string {
    const id = input.id ?? randomUUID();
    const count = (this.db.prepare("SELECT count(*) AS n FROM build_sessions").get() as { n: number }).n;
    this.db
      .prepare(`INSERT INTO build_sessions (id, name, project, repo_json, rev, created_at, updated_at) VALUES (?, ?, ?, ?, ${NEXT_REV}, ?, ?)`)
      .run(id, input.name?.trim() || `Sesión ${count + 1}`, input.project ?? "jarvis", input.repo ? JSON.stringify(input.repo) : null, now.toISOString(), now.toISOString());
    return id;
  }

  rename(id: string, name: string, now: Date): boolean {
    return this.db.prepare(`UPDATE build_sessions SET name = ?, rev = ${NEXT_REV}, updated_at = ? WHERE id = ? AND archived_at IS NULL`).run(name.trim(), now.toISOString(), id).changes > 0;
  }

  /** Ends a session: it leaves the list at once, and the runner stops it and archives its copy. */
  end(id: string, now: Date): boolean {
    return this.db.prepare(`UPDATE build_sessions SET archived_at = ?, stop_requested = 1, rev = ${NEXT_REV}, updated_at = ? WHERE id = ? AND archived_at IS NULL`).run(now.toISOString(), now.toISOString(), id).changes > 0;
  }

  get(id: string): BuildSessionInfo | undefined {
    const row = this.db.prepare("SELECT * FROM build_sessions WHERE id = ?").get(id) as SessionRow | undefined;
    return row ? toInfo(row) : undefined;
  }

  /** The sessions that are not ended, oldest first. */
  active(): BuildSessionInfo[] {
    return (this.db.prepare("SELECT * FROM build_sessions WHERE archived_at IS NULL ORDER BY created_at, rowid").all() as SessionRow[]).map(toInfo);
  }

  /** Ended sessions whose copy of the project is still on disk. */
  archivable(): BuildSessionInfo[] {
    return (this.db.prepare("SELECT * FROM build_sessions WHERE archived_at IS NOT NULL AND worktree IS NOT NULL").all() as SessionRow[]).map(toInfo);
  }

  /** The session touched last, of `project` when given. */
  latest(project?: string): BuildSessionInfo | undefined {
    const row = this.db
      .prepare(`SELECT * FROM build_sessions WHERE archived_at IS NULL${project ? " AND project = ?" : ""} ORDER BY updated_at DESC, created_at DESC LIMIT 1`)
      .get(...(project ? [project] : [])) as SessionRow | undefined;
    return row ? toInfo(row) : undefined;
  }

  session(id: string): BuildSessionStore {
    return new BuildSessionStore(this.db, id);
  }

  /** For each session with unread messages, the oldest one: the order in which they get a free slot. */
  waiting(): Map<string, number> {
    const rows = this.db.prepare("SELECT session_id, MIN(id) AS first FROM build_messages WHERE handled = 0 GROUP BY session_id").all() as { session_id: string; first: number }[];
    return new Map(rows.map((row) => [row.session_id, row.first]));
  }

  /** The latest write to any message or session. */
  revision(): number {
    return (this.db.prepare(`SELECT ${NEXT_REV} - 1 AS rev`).get() as { rev: number }).rev;
  }

  /** Moves with every write to a session or a message, and with every step of a publication. */
  version(): string {
    const row = this.db
      .prepare("SELECT (SELECT COALESCE(MAX(rev), 0) FROM build_messages) AS m, (SELECT COALESCE(MAX(rev), 0) FROM build_sessions) AS s, (SELECT COALESCE(MAX(updated_at), '') FROM task_publications) AS p")
      .get() as { m: number; s: number; p: string };
    return `${Math.max(row.m, row.s)}:${row.p}`;
  }

  /** The owner has the session on screen now; `null` says nobody does. Never moves the revision. */
  viewed(id: string, at: Date | null): void {
    this.db.prepare("UPDATE build_sessions SET viewed_at = ? WHERE id = ?").run(at?.toISOString() ?? null, id);
  }

  /** Repositories sessions asked to open that the server has not prepared yet, oldest first. */
  requestedRepos(): { sessionId: string; key: string }[] {
    const rows = this.db.prepare("SELECT session_id, repo FROM build_session_repos WHERE status = 'requested' ORDER BY requested_at").all() as { session_id: string; repo: string }[];
    return rows.map((row) => ({ sessionId: row.session_id, key: row.repo }));
  }

  /** The server's answer to a session that asked to open a repository: its copy is ready, or why not. */
  resolveRepo(sessionId: string, key: string, result: (BuildSessionRepo & { project: string }) | { error: string }, now: Date): void {
    const at = now.toISOString();
    const pending = "WHERE session_id = ? AND repo = ? AND status = 'requested'";
    if ("error" in result) {
      this.db.prepare(`UPDATE build_session_repos SET status = 'failed', error = ?, updated_at = ? ${pending}`).run(result.error, at, sessionId, key);
      return;
    }
    this.db.prepare(`UPDATE build_session_repos SET status = 'ready', full_name = ?, project = ?, base = ?, error = NULL, updated_at = ? ${pending}`).run(result.repo, result.project, result.base, at, sessionId, key);
  }

  notices(after: number, limit = 50): BuildNotice[] {
    const rows = this.db.prepare("SELECT id, session_id, kind, created_at FROM build_notices WHERE id > ? ORDER BY id LIMIT ?").all(after, limit) as { id: number; session_id: string; kind: BuildNoticeKind; created_at: string }[];
    return rows.map((row) => ({ id: row.id, sessionId: row.session_id, kind: row.kind, createdAt: row.created_at }));
  }
}

/**
 * One session's conversation and state. `system` messages are notes for the agent, like a failed
 * publication, never shown to the owner; `tool` messages are the agent's activity.
 */
export class BuildSessionStore {
  constructor(
    private readonly db: Db,
    readonly id: string,
  ) {}

  post(role: BuildRole, text: string, now: Date, extra: { files?: BuildMessage["files"]; options?: string[]; multiple?: boolean; secret?: string; secretMeta?: Record<string, unknown>; tool?: BuildToolDetail } = {}): number {
    return Number(
      this.db
        .prepare(`INSERT INTO build_messages (session_id, role, text, handled, created_at, files_json, options_json, multiple, tool_json, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${NEXT_REV})`)
        .run(
          this.id,
          role,
          text,
          role === "assistant" || role === "tool" ? 1 : 0,
          now.toISOString(),
          extra.files ? JSON.stringify(extra.files) : null,
          extra.secret ? JSON.stringify(extra.secretMeta ? [`${SECRET_PREFIX}${extra.secret}`, JSON.stringify(extra.secretMeta)] : [`${SECRET_PREFIX}${extra.secret}`]) : extra.options ? JSON.stringify(extra.options.map((option) => (option.startsWith(SECRET_PREFIX) ? option.slice(1) : option))) : null,
          extra.options && extra.multiple ? 1 : 0,
          extra.tool ? JSON.stringify(extra.tool) : null,
        ).lastInsertRowid,
    );
  }

  name(): string | undefined {
    return (this.db.prepare("SELECT name FROM build_sessions WHERE id = ? AND archived_at IS NULL").get(this.id) as { name: string } | undefined)?.name;
  }

  rename(name: string, now: Date): boolean {
    return this.db.prepare(`UPDATE build_sessions SET name = ?, rev = ${NEXT_REV}, updated_at = ? WHERE id = ? AND archived_at IS NULL`).run(name, now.toISOString(), this.id).changes > 0;
  }

  /** Whether the owner wrote anything after `id`: a question he answered, or one his own words replaced. */
  answered(id: number): boolean {
    return this.db.prepare("SELECT 1 FROM build_messages WHERE session_id = ? AND role = 'owner' AND id > ? LIMIT 1").get(this.id, id) !== undefined;
  }

  postNotice(text: string, now: Date): boolean {
    const last = this.messages(1)[0];
    if (last?.role === "assistant" && (last.options?.length || last.secret)) return false;
    this.post("assistant", text, now);
    return true;
  }

  /** Rewrites a message the agent is still writing. */
  edit(id: number, text: string): void {
    this.db.prepare(`UPDATE build_messages SET text = ?, rev = ${NEXT_REV} WHERE id = ? AND session_id = ?`).run(text, id, this.id);
  }

  /** Records how a tool call ended. */
  editTool(id: number, tool: BuildToolDetail): void {
    this.db.prepare(`UPDATE build_messages SET tool_json = ?, rev = ${NEXT_REV} WHERE id = ? AND session_id = ?`).run(JSON.stringify(tool), id, this.id);
  }

  /** Messages the agent has not read yet, oldest first. */
  pending(): BuildMessage[] {
    return (this.db.prepare(`SELECT ${COLUMNS_READ} FROM build_messages WHERE session_id = ? AND handled = 0 ORDER BY id`).all(this.id) as MessageRow[]).map(toMessage);
  }

  markHandled(ids: number[]): void {
    const mark = this.db.prepare("UPDATE build_messages SET handled = 1 WHERE id = ? AND session_id = ?");
    for (const id of ids) mark.run(id, this.id);
  }

  /** Keeps a request for a later turn without duplicating it. */
  requeue(ids: number[]): void {
    const mark = this.db.prepare("UPDATE build_messages SET handled = 0 WHERE id = ? AND session_id = ? AND role IN ('owner', 'system')");
    for (const id of ids) mark.run(id, this.id);
  }

  /** The conversation itself: the owner's messages and the answers, the last `limit`. */
  messages(limit = 200): BuildMessage[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS_READ} FROM build_messages WHERE session_id = ? AND role IN ('owner', 'assistant') ORDER BY id DESC LIMIT ?`).all(this.id, limit) as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  /** What the owner sees: the conversation and the agent's activity, the last `limit`. */
  timeline(limit = 400): BuildMessage[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS_READ} FROM build_messages WHERE session_id = ? AND role != 'system' ORDER BY id DESC LIMIT ?`).all(this.id, limit) as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  /** What the owner sees, written or rewritten after `rev`, oldest first. */
  changedSince(rev: number, limit = 400): BuildMessage[] {
    return (this.db.prepare(`SELECT ${COLUMNS_READ} FROM build_messages WHERE session_id = ? AND role != 'system' AND rev > ? ORDER BY id LIMIT ?`).all(this.id, rev, limit) as MessageRow[]).map(toMessage);
  }

  info(): BuildSessionInfo | undefined {
    const row = this.row();
    return row ? toInfo(row) : undefined;
  }

  state(): BuildState {
    const row = this.row();
    return row ? toState(row) : { status: "idle", todos: [], stopRequested: false, resetNeeded: false, failedShips: 0, work: false, publishWaiting: false };
  }

  update(patch: BuildStatePatch, now: Date): void {
    const keys = Object.keys(patch) as (keyof BuildStatePatch)[];
    if (keys.length === 0) return;
    this.db
      .prepare(`UPDATE build_sessions SET ${keys.map((key) => `${COLUMNS[key]} = ?`).join(", ")}, rev = ${NEXT_REV}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((key) => toValue(key, patch[key])), now.toISOString(), this.id);
  }

  /** The running turn is alive. Never moves the revision. */
  beat(now: Date): void {
    this.db.prepare("UPDATE build_sessions SET heartbeat_at = ? WHERE id = ?").run(now.toISOString(), this.id);
  }

  /** The other repositories this session opened. */
  openedRepos(): BuildOpenedRepo[] {
    return (this.db.prepare("SELECT * FROM build_session_repos WHERE session_id = ? ORDER BY requested_at").all(this.id) as OpenedRepoRow[]).map(toOpenedRepo);
  }

  openedRepo(key: string): BuildOpenedRepo | undefined {
    const row = this.db.prepare("SELECT * FROM build_session_repos WHERE session_id = ? AND repo = ?").get(this.id, key) as OpenedRepoRow | undefined;
    return row ? toOpenedRepo(row) : undefined;
  }

  /** Asks the server to bring the session's copy of `key` up to date; what it had (its worktree and base) stays. */
  requestRepo(key: string, now: Date): void {
    const at = now.toISOString();
    this.db
      .prepare("INSERT INTO build_session_repos (session_id, repo, status, requested_at, updated_at) VALUES (?, ?, 'requested', ?, ?) ON CONFLICT (session_id, repo) DO UPDATE SET status = 'requested', error = NULL, requested_at = excluded.requested_at, updated_at = excluded.updated_at")
      .run(this.id, key, at, at);
  }

  /** Where the session's worktree of `key` is and the commit its work started from; `null` clears them. */
  placeRepo(key: string, place: { worktree: string | null; baseCommit: string | null }, now: Date): void {
    this.db.prepare("UPDATE build_session_repos SET worktree = ?, base_commit = ?, updated_at = ? WHERE session_id = ? AND repo = ?").run(place.worktree, place.baseCommit, now.toISOString(), this.id, key);
  }

  /** Leaves a notification for the owner; the worker sends it unless the owner is looking at this session. */
  notify(kind: BuildNoticeKind, now: Date): void {
    this.db.prepare("INSERT INTO build_notices (session_id, kind, created_at) VALUES (?, ?, ?)").run(this.id, kind, now.toISOString());
  }

  private row(): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM build_sessions WHERE id = ?").get(this.id) as SessionRow | undefined;
  }
}
