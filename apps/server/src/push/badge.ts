import type { Db } from "../db/database.js";

/** Approvals that hold a delegated task waiting for the owner. */
export function countPendingApprovals(workDb: Db | undefined): number {
  if (!workDb) return 0;
  const tasks = workDb
    .prepare(
      `SELECT count(*) AS n FROM task_approvals a JOIN tasks t ON t.id = a.task_id
       WHERE a.status = 'pending' AND t.status = 'awaiting_owner'`,
    )
    .get() as { n: number };
  return tasks.n;
}
