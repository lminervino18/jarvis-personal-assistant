export type NotificationLevel = "sound" | "quiet" | "off";
export type NotificationCategory = "approvals" | "reminders" | "whatsapp" | "leads" | "agents" | "creations" | "downloads" | "server" | "studies";
export type NotificationLevels = Record<NotificationCategory, NotificationLevel>;

/** How the owner set each category to arrive; null when the server could not be reached. */
export async function fetchNotificationLevels(): Promise<NotificationLevels | null> {
  try {
    const response = await fetch("/api/notifications/settings", { credentials: "same-origin" });
    return response.ok ? ((await response.json()) as { levels: NotificationLevels }).levels : null;
  } catch {
    return null;
  }
}

/** Saves one category's level; answers every level as the server kept them, or null when it failed. */
export async function saveNotificationLevel(category: NotificationCategory, level: NotificationLevel): Promise<NotificationLevels | null> {
  try {
    const response = await fetch("/api/notifications/settings", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ levels: { [category]: level } }),
    });
    return response.ok ? ((await response.json()) as { levels: NotificationLevels }).levels : null;
  } catch {
    return null;
  }
}

/** Asks the server to send a test alert to every device; false when it could not. */
export async function sendTestNotification(): Promise<boolean> {
  try {
    const response = await fetch("/api/notifications/test", { method: "POST", credentials: "same-origin" });
    return response.ok;
  } catch {
    return false;
  }
}
