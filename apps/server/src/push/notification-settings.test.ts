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

  it("keeps the owner's levels when the file still names a category that no longer exists", () => {
    const path = settingsPath();
    writeFileSync(path, JSON.stringify({ ...DEFAULT_NOTIFICATION_LEVELS, agents: "quiet", whatsapp: "off", leads: "sound" }));
    const store = new NotificationSettingsStore(path);
    expect(store.read()).toEqual({ ...DEFAULT_NOTIFICATION_LEVELS, agents: "quiet", whatsapp: "off" });
    store.save({ studies: "sound" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ ...DEFAULT_NOTIFICATION_LEVELS, agents: "quiet", whatsapp: "off", studies: "sound" });
  });
});

describe("notification settings routes", () => {
  async function serve(owner: boolean) {
    const path = settingsPath();
    const queued: unknown[] = [];
    const app = Fastify();
    const outbox = { enqueue: (entry: unknown) => (queued.push(entry), true) };
    registerNotificationSettingsRoutes(app, { requireOwner: () => owner }, new NotificationSettingsStore(path), outbox, () => new Date("2026-12-14T17:00:00.000Z"));
    await app.ready();
    return { app, path, queued };
  }

  it("lets only the owner read and change the levels", async () => {
    const { app } = await serve(false);
    expect((await app.inject({ method: "GET", url: "/api/notifications/settings" })).statusCode).toBe(401);
    expect((await app.inject({ method: "PUT", url: "/api/notifications/settings", payload: { levels: { agents: "off" } } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/notifications/test" })).statusCode).toBe(401);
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

  it("queues a test alert for every device, with no category so the owner's levels never mute it", async () => {
    const { app, queued } = await serve(true);
    expect((await app.inject({ method: "POST", url: "/api/notifications/test" })).statusCode).toBe(202);
    expect(queued).toEqual([
      {
        kind: "push",
        dedupeKey: "notification-test:2026-12-14T17:00:00.000Z",
        payload: { title: "J.A.R.V.IS", body: expect.stringContaining("Aviso de prueba"), tag: "notification-test", url: "/" },
      },
    ]);
    await app.close();
  });
});
