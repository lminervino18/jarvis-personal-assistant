import type { Db } from "../db/database.js";

/** Chat confirmations still open plus approvals that hold a task waiting for the owner. */
export function countPendingApprovals(db: Db, workDb: Db | undefined, now: Date): number {
  const chat = db.prepare("SELECT count(*) AS n FROM pending_actions WHERE status = 'pending' AND expires_at > ?").get(now.toISOString()) as { n: number };
  if (!workDb) return chat.n;
  const tasks = workDb
    .prepare(
      `SELECT count(*) AS n FROM task_approvals a JOIN tasks t ON t.id = a.task_id
       WHERE a.status = 'pending' AND t.status = 'awaiting_owner'`,
    )
    .get() as { n: number };
  return chat.n + tasks.n;
}
