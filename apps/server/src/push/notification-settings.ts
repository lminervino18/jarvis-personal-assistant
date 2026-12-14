import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { DEFAULT_NOTIFICATION_LEVELS, NotificationCategory, NotificationLevel } from "./notification.js";

export type NotificationLevels = Record<NotificationCategory, NotificationLevel>;

/** Kept in the data directory, next to the database, where both the server and the worker read it. */
export const NOTIFICATION_SETTINGS_FILE = "notifications.json";

const StoredLevels = z.partialRecord(NotificationCategory, NotificationLevel);
const SettingsBody = z.object({ levels: StoredLevels });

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
      const parsed = StoredLevels.safeParse(JSON.parse(readFileSync(this.path, "utf8")));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }
}

export function registerNotificationSettingsRoutes(app: FastifyInstance, helpers: RouteHelpers, store: NotificationSettingsStore): void {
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
}
