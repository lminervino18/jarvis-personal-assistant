import type { Db } from "../db/database.js";

export type BuildRole = "owner" | "assistant" | "system";

export interface BuildMessage {
  id: number;
  role: BuildRole;
  text: string;
  createdAt: string;
  /** Files the owner sent with it: their folder under the work directory and their names. */
  files?: { dir: string; names: string[] };
  /** The answers the agent offers when it asks the owner something. */
  options?: string[];
  /** Grows on every write to any message, so readers can ask only for what changed. */
  rev: number;
}

interface MessageRow {
  id: number;
  role: BuildRole;
  text: string;
  created_at: string;
  files_json: string | null;
  options_json: string | null;
  rev: number;
}

const COLUMNS_READ = "id, role, text, created_at, files_json, options_json, rev";
const NEXT_REV = "(SELECT COALESCE(MAX(rev), 0) + 1 FROM build_messages)";

const toMessage = (row: MessageRow): BuildMessage => ({
  id: row.id,
  role: row.role,
  text: row.text,
  createdAt: row.created_at,
  rev: row.rev,
  ...(row.files_json ? { files: JSON.parse(row.files_json) as BuildMessage["files"] } : {}),
  ...(row.options_json ? { options: JSON.parse(row.options_json) as string[] } : {}),
});

export interface BuildTodo {
  content: string;
  status: "pending" | "in_progress" | "completed";
  activeForm?: string;
}

export interface BuildState {
  sessionId?: string;
  status: "idle" | "working" | "waiting";
  activity?: string;
  todos: BuildTodo[];
  resumeAt?: string;
  stopRequested: boolean;
  baseCommit?: string;
  resetNeeded: boolean;
  shipTaskId?: string;
  reportedTaskId?: string;
  failedShips: number;
  updatedAt?: string;
}

interface StateRow {
  session_id: string | null;
  status: BuildState["status"];
  activity: string | null;
  todos_json: string | null;
  resume_at: string | null;
  stop_requested: number;
  base_commit: string | null;
  reset_needed: number;
  ship_task_id: string | null;
  reported_task_id: string | null;
  failed_ships: number;
  updated_at: string;
}

const COLUMNS: Record<keyof Omit<BuildState, "updatedAt">, string> = {
  sessionId: "session_id",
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
};

/** What a patch may change; `null` clears an optional field. */
export type BuildStatePatch = { [K in keyof Omit<BuildState, "updatedAt">]?: BuildState[K] | null };

function toValue(key: keyof BuildStatePatch, value: unknown): string | number | null {
  if (value === null || value === undefined) return key === "todos" ? "[]" : key === "stopRequested" || key === "resetNeeded" || key === "failedShips" ? 0 : key === "status" ? "idle" : null;
  if (key === "todos") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  return value as string | number;
}

/**
 * The Construir conversation in `work.db`, shared by the server (which writes the owner's
 * messages and reads everything) and the agent runner (which answers and keeps the state).
 * `system` messages are notes for the agent, like a failed publication, never shown to the owner.
 */
export class BuildChatStore {
  constructor(private readonly db: Db) {}

  post(role: BuildRole, text: string, now: Date, extra: { files?: BuildMessage["files"]; options?: string[] } = {}): number {
    return Number(
      this.db
        .prepare(`INSERT INTO build_messages (role, text, handled, created_at, files_json, options_json, rev) VALUES (?, ?, ?, ?, ?, ?, ${NEXT_REV})`)
        .run(role, text, role === "assistant" ? 1 : 0, now.toISOString(), extra.files ? JSON.stringify(extra.files) : null, extra.options ? JSON.stringify(extra.options) : null).lastInsertRowid,
    );
  }

  postNotice(text: string, now: Date): boolean {
    const last = this.messages(1)[0];
    if (last?.role === "assistant" && last.options?.length) return false;
    this.post("assistant", text, now);
    return true;
  }

  /** Rewrites a message the agent is still writing. */
  edit(id: number, text: string): void {
    this.db.prepare(`UPDATE build_messages SET text = ?, rev = ${NEXT_REV} WHERE id = ?`).run(text, id);
  }

  /** Messages the agent has not read yet, oldest first. */
  pending(): BuildMessage[] {
    return (this.db.prepare(`SELECT ${COLUMNS_READ} FROM build_messages WHERE handled = 0 ORDER BY id`).all() as MessageRow[]).map(toMessage);
  }

  markHandled(ids: number[]): void {
    const mark = this.db.prepare("UPDATE build_messages SET handled = 1 WHERE id = ?");
    for (const id of ids) mark.run(id);
  }

  /** Retry the same request after both providers become unavailable without duplicating it. */
  requeue(ids: number[]): void {
    const mark = this.db.prepare("UPDATE build_messages SET handled = 0 WHERE id = ? AND role != 'assistant'");
    for (const id of ids) mark.run(id);
  }

  /** The conversation the owner sees: their messages and the answers, the last `limit`. */
  messages(limit = 200): BuildMessage[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS_READ} FROM build_messages WHERE role != 'system' ORDER BY id DESC LIMIT ?`).all(limit) as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  /** The visible messages written or rewritten after `rev`, oldest first. */
  changedSince(rev: number, limit = 200): BuildMessage[] {
    return (this.db.prepare(`SELECT ${COLUMNS_READ} FROM build_messages WHERE role != 'system' AND rev > ? ORDER BY id LIMIT ?`).all(rev, limit) as MessageRow[]).map(toMessage);
  }

  /** The latest write to any message. */
  revision(): number {
    return (this.db.prepare("SELECT COALESCE(MAX(rev), 0) AS rev FROM build_messages").get() as { rev: number }).rev;
  }

  state(): BuildState {
    const row = this.db.prepare("SELECT * FROM build_state WHERE id = 1").get() as StateRow | undefined;
    if (!row) return { status: "idle", todos: [], stopRequested: false, resetNeeded: false, failedShips: 0 };
    return {
      ...(row.session_id ? { sessionId: row.session_id } : {}),
      status: row.status,
      ...(row.activity ? { activity: row.activity } : {}),
      todos: row.todos_json ? (JSON.parse(row.todos_json) as BuildTodo[]) : [],
      ...(row.resume_at ? { resumeAt: row.resume_at } : {}),
      stopRequested: row.stop_requested === 1,
      ...(row.base_commit ? { baseCommit: row.base_commit } : {}),
      resetNeeded: row.reset_needed === 1,
      ...(row.ship_task_id ? { shipTaskId: row.ship_task_id } : {}),
      ...(row.reported_task_id ? { reportedTaskId: row.reported_task_id } : {}),
      failedShips: row.failed_ships,
      updatedAt: row.updated_at,
    };
  }

  update(patch: BuildStatePatch, now: Date): void {
    this.db.prepare("INSERT INTO build_state (id, updated_at) VALUES (1, ?) ON CONFLICT(id) DO NOTHING").run(now.toISOString());
    const keys = Object.keys(patch) as (keyof BuildStatePatch)[];
    if (keys.length === 0) return;
    this.db
      .prepare(`UPDATE build_state SET ${keys.map((key) => `${COLUMNS[key]} = ?`).join(", ")}, updated_at = ? WHERE id = 1`)
      .run(...keys.map((key) => toValue(key, patch[key])), now.toISOString());
  }
}
