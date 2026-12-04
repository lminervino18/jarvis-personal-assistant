import type { Db } from "../db/database.js";

/** Verified effects from the current turn, independent of either model's native session. */
export function providerCheckpoint(db: Db, turnId: string): string | undefined {
  const executions = db.prepare("SELECT tool, result_json, created_at FROM tool_executions WHERE turn_id = ? ORDER BY created_at, idempotency_key LIMIT 31").all(turnId) as { tool: string; result_json: string; created_at: string }[];
  const confirmations = db.prepare("SELECT id, tool, summary, status FROM pending_actions WHERE turn_id = ? ORDER BY created_at, id LIMIT 31").all(turnId) as { id: string; tool: string; summary: string; status: string }[];
  if (!executions.length && !confirmations.length) return undefined;
  // Never describe a truncated set of effects as a complete verified checkpoint.
  if (executions.length > 30 || confirmations.length > 30) return undefined;
  if (executions.some((item) => item.result_json === '{"inProgress":true}')) return undefined;
  const lines = [
    ...executions.map((item) => `- ${item.tool} · completada ${item.created_at}: ${item.result_json.slice(0, 2_000)}`),
    ...confirmations.map((item) => `- ${item.tool} · confirmación ${item.status} (${item.id}): ${item.summary.slice(0, 500)}`),
  ];
  const body = lines.join("\n");
  if (body.length > 20_000) return undefined;
  return `[Checkpoint verificado por JARVIS; no repitas estos efectos. Inspeccioná el estado antes de continuar.]\n${body}\n[Fin del checkpoint]`;
}
