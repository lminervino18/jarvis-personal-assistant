import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { Outbox } from "../worker/outbox.js";
import { DEFAULT_NOTIFICATION_LEVELS, NOTIFICATION_TITLE, NotificationCategory, NotificationLevel, type PushNotification } from "./notification.js";

export type NotificationLevels = Record<NotificationCategory, NotificationLevel>;

/** Kept in the data directory, next to the database, where both the server and the worker read it. */
export const NOTIFICATION_SETTINGS_FILE = "notifications.json";

const StoredLevels = z.partialRecord(NotificationCategory, NotificationLevel);
const SettingsBody = z.object({ levels: StoredLevels });
const StoredFile = z.record(z.string(), z.unknown()).transform(withoutRetiredCategories).pipe(StoredLevels);

const TEST_NOTIFICATION: PushNotification = {
  title: NOTIFICATION_TITLE,
  body: "Aviso de prueba: si lo ves, los avisos llegan a este teléfono.",
  tag: "notification-test",
  url: "/",
};

/** The owner's choice of how each category arrives: a small file the server writes and the worker reads on every alert. */
export class NotificationSettingsStore {
  constructor(private readonly path: string) {}

  read(): NotificationLevels {
    return { ...DEFAULT_NOTIFICATION_LEVELS, ...this.stored() };
  }

  save(changes: Partial<NotificationLevels>): NotificationLevels {
    const levels = { ...this.read(), ...changes };
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(levels), { mode: 0o600 });
    renameSync(tmp, this.path);
    return levels;
  }

  private stored(): Partial<NotificationLevels> {
    try {
      const parsed = StoredFile.safeParse(JSON.parse(readFileSync(this.path, "utf8")));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }
}

function withoutRetiredCategories(stored: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(stored).filter(([category]) => NotificationCategory.safeParse(category).success));
}

export function registerNotificationSettingsRoutes(
  app: FastifyInstance,
  helpers: RouteHelpers,
  store: NotificationSettingsStore,
  outbox: Pick<Outbox, "enqueue">,
  now: () => Date = () => new Date(),
): void {
  app.get("/api/notifications/settings", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return { levels: store.read() };
  });
  app.put("/api/notifications/settings", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const body = SettingsBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_settings" });
    return { levels: store.save(body.data.levels) };
  });
  app.post("/api/notifications/test", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const at = now();
    outbox.enqueue({ kind: "push", dedupeKey: `notification-test:${at.toISOString()}`, payload: TEST_NOTIFICATION }, at);
    return reply.code(202).send({ queued: true });
  });
}
