import type { Db } from "../db/database.js";
import { NOTIFICATION_TITLE, type PushNotification } from "../push/notification.js";
import { Outbox } from "../worker/outbox.js";
import type { BuildChatStore, BuildNoticeKind } from "./build-chat-store.js";

const CURSOR = "build_notices";
/** How long a session counts as on screen after the owner's app last said so. */
export const VIEW_FRESH_MS = 45_000;

const BODIES: Record<BuildNoticeKind, string> = {
  done: "Construir terminó un trabajo.",
  question: "Construir necesita una respuesta tuya para seguir.",
  published: "Construir publicó un cambio.",
  error: "Construir se trabó y necesita que lo mires.",
};

/**
 * Turns Construir's notices into pushes: real work that finished, a publication that landed, a
 * question for the owner, or a stop that needs them. Nothing is sent for a session the owner is
 * looking at, and the text never carries what the session is about.
 */
export class BuildNotifier {
  private readonly outbox: Outbox;

  constructor(
    private readonly personalDb: Db,
    private readonly chats: BuildChatStore,
  ) {
    this.outbox = new Outbox(personalDb);
  }

  runOnce(now: Date): number {
    let sent = 0;
    const notices = this.chats.notices(this.cursor());
    for (const notice of notices) {
      const session = this.chats.get(notice.sessionId);
      const viewed = session?.viewedAt !== undefined && now.getTime() - Date.parse(session.viewedAt) < VIEW_FRESH_MS;
      if (session && !session.archivedAt && !viewed) {
        const push: PushNotification = { title: NOTIFICATION_TITLE, body: BODIES[notice.kind], tag: `build:${notice.sessionId}`, url: "/construir", category: "agents" };
        this.outbox.enqueue({ kind: "push", dedupeKey: `build-notice:${notice.id}`, payload: push }, now);
        sent += 1;
      }
      this.saveCursor(notice.id, now);
    }
    return sent;
  }

  private cursor(): number {
    const row = this.personalDb.prepare("SELECT value FROM sync_cursors WHERE name = ?").get(CURSOR) as { value: string } | undefined;
    return row ? Number(row.value) : 0;
  }

  private saveCursor(id: number, now: Date): void {
    this.personalDb
      .prepare(
        `INSERT INTO sync_cursors (name, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(CURSOR, String(id), now.toISOString());
  }
}
