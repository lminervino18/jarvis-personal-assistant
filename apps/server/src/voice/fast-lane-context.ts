import type { Database } from "better-sqlite3";
import type { ConversationStore } from "../conversation/conversation-store.js";

const LOOKBACK_TURNS = 3;
const HISTORY_MESSAGES = 6;
const HISTORY_CHARS = 400;

/**
 * What the fast lane may read of the conversation. Nothing outside a call (a turn spoken and answered by voice), and nothing when one of the last turns used a tool or
 * read third-party content: the follow-up depends on data only the main engine has, and that data
 * must not travel to the fast model's provider. Otherwise the last few messages, never the summary.
 */
export function fastLaneContext(db: Database, _store: ConversationStore, ownerName: string): (conversationId: string, turnId: string) => string | undefined {
  const recent = db.prepare("SELECT used_tools AS usedTools, tainted FROM turns WHERE conversation_id = ? AND id != ? ORDER BY started_at DESC LIMIT ?");
  const messages = db.prepare(
    `SELECT m.role, m.content FROM messages m JOIN turns t ON t.id = m.turn_id
     WHERE m.conversation_id = ? AND m.turn_id != ? AND m.role != 'system' AND TRIM(m.content) != '' AND t.used_tools = 0 AND t.tainted = 0
     ORDER BY m.rid DESC LIMIT ?`,
  );
  const mode = db.prepare("SELECT input_mode AS input, reply_mode AS reply FROM turns WHERE id = ?");
  return (conversationId, turnId) => {
    const turn = mode.get(turnId) as { input: string; reply: string } | undefined;
    if (turn?.input !== "voice" || turn.reply !== "voice") return undefined;
    const turns = recent.all(conversationId, turnId, LOOKBACK_TURNS) as { usedTools: number; tainted: number }[];
    if (turns.some((turn) => turn.usedTools === 1 || turn.tainted === 1)) return undefined;
    const rows = messages.all(conversationId, turnId, HISTORY_MESSAGES) as { role: string; content: string }[];
    return rows
      .reverse()
      .map((row) => `${row.role === "user" ? ownerName : "J.A.R.V.I.S"}: ${row.content.slice(0, HISTORY_CHARS)}`)
      .join("\n");
  };
}
