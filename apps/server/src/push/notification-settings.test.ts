import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_NOTIFICATION_LEVELS } from "./notification.js";
import { NOTIFICATION_SETTINGS_FILE, NotificationSettingsStore, registerNotificationSettingsRoutes } from "./notification-settings.js";

const dirs: string[] = [];

function settingsPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-notify-"));
  dirs.push(dir);
  return join(dir, NOTIFICATION_SETTINGS_FILE);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("notification settings store", () => {
  it("starts from the owner's first choices and keeps each change for the worker to read", () => {
    const path = settingsPath();
    expect(new NotificationSettingsStore(path).read()).toEqual(DEFAULT_NOTIFICATION_LEVELS);
    new NotificationSettingsStore(path).save({ agents: "quiet" });
    new NotificationSettingsStore(path).save({ studies: "sound" });
    expect(new NotificationSettingsStore(path).read()).toEqual({ ...DEFAULT_NOTIFICATION_LEVELS, agents: "quiet", studies: "sound" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("falls back to the first choices when the file is unreadable", () => {
    const path = settingsPath();
    writeFileSync(path, "{not json");
    expect(new NotificationSettingsStore(path).read()).toEqual(DEFAULT_NOTIFICATION_LEVELS);
    writeFileSync(path, JSON.stringify({ agents: "loud" }));
    expect(new NotificationSettingsStore(path).read()).toEqual(DEFAULT_NOTIFICATION_LEVELS);
  });
});

describe("notification settings routes", () => {
  async function serve(owner: boolean) {
    const path = settingsPath();
    const app = Fastify();
    registerNotificationSettingsRoutes(app, { requireOwner: () => owner }, new NotificationSettingsStore(path));
    await app.ready();
    return { app, path };
  }

  it("lets only the owner read and change the levels", async () => {
    const { app } = await serve(false);
    expect((await app.inject({ method: "GET", url: "/api/notifications/settings" })).statusCode).toBe(401);
    expect((await app.inject({ method: "PUT", url: "/api/notifications/settings", payload: { levels: { agents: "off" } } })).statusCode).toBe(401);
    await app.close();
  });

  it("saves one category at a time and refuses unknown categories or levels", async () => {
    const { app, path } = await serve(true);
    expect((await app.inject({ method: "GET", url: "/api/notifications/settings" })).json()).toEqual({ levels: DEFAULT_NOTIFICATION_LEVELS });
    const saved = await app.inject({ method: "PUT", url: "/api/notifications/settings", payload: { levels: { creations: "quiet" } } });
    expect(saved.json()).toEqual({ levels: { ...DEFAULT_NOTIFICATION_LEVELS, creations: "quiet" } });
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ creations: "quiet" });
    expect((await app.inject({ method: "PUT", url: "/api/notifications/settings", payload: { levels: { birthdays: "off" } } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/notifications/settings", payload: { levels: { agents: "loud" } } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/notifications/settings" })).json()).toEqual({ levels: { ...DEFAULT_NOTIFICATION_LEVELS, creations: "quiet" } });
    await app.close();
  });
});
