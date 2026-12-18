import { z } from "zod";

export const NOTIFICATION_TITLE = "J.A.R.V.IS";
/** A reminder's buttons on the iPhone: postpone it, answer it or let it go. */
export const REMINDER_BUTTONS = "jarvis.reminder";
export const SENSITIVE_BODY = "Tenés un recordatorio.";
const MAX_BODY_LENGTH = 140;

/** What a notification is about; the owner chose how each one reaches them (`docs/iphone/decisions.md`). */
export const NotificationCategory = z.enum(["agents", "approvals", "creations", "downloads", "reminders", "leads", "whatsapp", "server", "studies"]);
export type NotificationCategory = z.infer<typeof NotificationCategory>;

/** How a category reaches the owner: with sound, silently (no sound or vibration), or not at all. */
export const NotificationLevel = z.enum(["sound", "quiet", "off"]);
export type NotificationLevel = z.infer<typeof NotificationLevel>;

/** Categories the owner marked urgent: they rank first in the iPhone's notification list. */
export const URGENT_CATEGORIES: ReadonlySet<NotificationCategory> = new Set(["approvals", "reminders", "leads", "whatsapp"]);

/** Categories that sound through the iPhone's Focus modes: only the server's own trouble (owner's decision, `docs/iphone/decisions.md`). */
export const FOCUS_BREAKING_CATEGORIES: ReadonlySet<NotificationCategory> = new Set(["server"]);

/** The owner's first choices (`docs/iphone/decisions.md`), until they change them in Configuración. */
export const DEFAULT_NOTIFICATION_LEVELS: Record<NotificationCategory, NotificationLevel> = {
  agents: "sound",
  approvals: "sound",
  creations: "sound",
  downloads: "sound",
  reminders: "sound",
  leads: "sound",
  whatsapp: "sound",
  server: "sound",
  studies: "off",
};

/** What the service worker receives. Built when the reminder fires, so private text never reaches the outbox. */
export const PushNotification = z.object({
  title: z.string(),
  body: z.string(),
  tag: z.string(),
  url: z.string(),
  category: NotificationCategory.optional(),
  /** The buttons the iPhone app shows under it, by the set's id in `apps/web/src/native/notification-buttons.ts`; «Responder» and «Ignorar» when absent. */
  buttons: z.string().optional(),
});
export type PushNotification = z.infer<typeof PushNotification>;

/** One alert as it leaves for a device: the app badge, and silent when the owner set its category to quiet. */
export type PushDelivery = PushNotification & { badge?: number; silent?: boolean };

export function reminderNotification(reminder: { id: string; text: string; sensitive: boolean }): PushNotification {
  const text = reminder.text.trim();
  const body = reminder.sensitive ? SENSITIVE_BODY : text.length > MAX_BODY_LENGTH ? `${text.slice(0, MAX_BODY_LENGTH - 1)}…` : text;
  return { title: NOTIFICATION_TITLE, body, tag: `reminder:${reminder.id}`, url: "/", category: "reminders", buttons: REMINDER_BUTTONS };
}

export function missedRemindersNotification(count: number): PushNotification {
  const body = count === 1 ? "Se te pasó un recordatorio mientras no estaba disponible." : `Se te pasaron ${count} recordatorios mientras no estaba disponible.`;
  return { title: NOTIFICATION_TITLE, body, tag: "reminders:missed", url: "/", category: "reminders" };
}
