import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { localClock, Maintenance, safeRemove, type MaintenanceSummary } from "./maintenance.js";
import { retentionPolicy } from "./retention.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const DAY = 86_400_000;
const NOW = new Date("2026-12-10T08:30:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

function setup(options: { now?: Date; host?: (dryRun: boolean) => Promise<string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "jarvis-maintenance-"));
  dirs.push(root);
  const dataDir = join(root, "data");
  const workDir = join(root, "work");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const db = openMigratedDatabase(":memory:");
  const workDb = openMigratedDatabase(":memory:", workMigrations);
  let clock = options.now ?? NOW;
  const maintenance = new Maintenance({
    db,
    workDb,
    dataDir,
    workDir,
    policy: retentionPolicy({ MAINTENANCE_TTS_CACHE_MB: "50" }),
    timezone: "America/Argentina/Buenos_Aires",
    disk: () => ({ ratio: 0.47, freeBytes: 48 * 1024 ** 3 }),
    ...(options.host ? { host: options.host } : {}),
    log: { info: () => {}, warn: () => {} },
    now: () => clock,
    pause: async () => {},
  });
  const file = (path: string, bytes = 10) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "x".repeat(bytes));
  };
  const task = (id: string, status: string, updatedAt: string) => {
    workDb.prepare("INSERT INTO tasks (id, ref, project, title, request, status, budget_usd, created_at, updated_at) VALUES (?, ?, 'jarvis', 't', 'r', ?, 0, ?, ?)").run(id, Math.floor(Math.random() * 1e6), status, updatedAt, updatedAt);
    file(join(workDir, "tasks", id, "work", "node_modules", "pkg", "index.js"), 1000);
  };
  const runs = () => db.prepare("SELECT * FROM maintenance_runs ORDER BY id").all() as { trigger: string; mode: string; status: string; summary_json: string | null; local_date: string }[];
  const summary = () => JSON.parse(runs().at(-1)?.summary_json ?? "{}") as MaintenanceSummary;
  return { db, workDb, dataDir, workDir, maintenance, file, task, runs, summary, setNow: (next: Date) => (clock = next) };
}

describe("schedule", () => {
  it("runs once a day at 05:00 in Buenos Aires, not before", async () => {
    const env = setup({ now: new Date("2026-12-10T07:59:00Z") });
    expect(localClock(new Date("2026-12-10T08:00:00Z"), "America/Argentina/Buenos_Aires")).toEqual({ date: "2026-12-10", hour: 5 });
    expect(env.maintenance.tick()).toBeUndefined();
    expect(env.maintenance.nextRun()).toBe("2026-12-10T08:00:00.000Z");
    env.setNow(new Date("2026-12-10T08:00:30Z"));
    await env.maintenance.tick();
    expect(env.runs()).toMatchObject([{ trigger: "schedule", mode: "run", status: "done", local_date: "2026-12-10" }]);
    env.setNow(new Date("2026-12-10T09:00:00Z"));
    expect(env.maintenance.tick()).toBeUndefined();
    expect(env.maintenance.nextRun()).toBe("2026-12-11T08:00:00.000Z");
  });
});

describe("task workspaces", () => {
  it("removes workspaces of tasks that ended long enough ago and keeps active, recent and unknown ones", async () => {
    const env = setup();
    env.task("11111111-1111-4111-8111-111111111111", "accepted", ago(4));
    env.task("22222222-2222-4222-8222-222222222222", "awaiting_owner", ago(20));
    env.task("33333333-3333-4333-8333-333333333333", "failed", ago(5));
    env.task("44444444-4444-4444-8444-444444444444", "failed", ago(8));
    env.file(join(env.workDir, "tasks", "not-a-task", "x"));
    env.maintenance.request("run");
    await env.maintenance.tick();
    const gone = (id: string) => !existsSync(join(env.workDir, "tasks", id));
    expect(gone("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(gone("22222222-2222-4222-8222-222222222222")).toBe(false);
    expect(gone("33333333-3333-4333-8333-333333333333")).toBe(false);
    expect(gone("44444444-4444-4444-8444-444444444444")).toBe(true);
    expect(gone("not-a-task")).toBe(false);
    const summary = env.summary();
    expect(summary.categories["tareas terminadas"]).toMatchObject({ items: 2 });
    expect(summary.categories["tareas terminadas"]?.bytes).toBeGreaterThanOrEqual(2000);
    expect(summary.unknown).toEqual([{ category: "tareas terminadas", path: join(env.workDir, "tasks", "not-a-task") }]);
  });

  it("only lists what it would delete in a dry run", async () => {
    const env = setup();
    env.task("11111111-1111-4111-8111-111111111111", "cancelled", ago(9));
    env.maintenance.request("dry-run");
    await env.maintenance.tick();
    expect(existsSync(join(env.workDir, "tasks", "11111111-1111-4111-8111-111111111111"))).toBe(true);
    expect(env.summary()).toMatchObject({ mode: "dry-run", items: [{ category: "tareas terminadas", reason: "tarea cancelada hace 9 días" }] });
  });
});

describe("video edits", () => {
  it("drops failed and replaced versions after a week and keeps the latest one and edits in progress", async () => {
    const env = setup();
    const edit = (id: string, versions: [number, string, string][]) => {
      env.db.prepare("INSERT INTO video_edits (id, title, instructions, sources_json, current_version, created_at, updated_at) VALUES (?, 't', 'i', '[]', ?, ?, ?)").run(id, versions.length, ago(9), versions.at(-1)?.[2] ?? ago(9));
      for (const [version, status, at] of versions) {
        env.db.prepare("INSERT INTO video_edit_versions (edit_id, version, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, version, status, at, at);
        env.file(join(env.dataDir, "edits", id, `v${version}`, "final.mp4"), 500);
      }
    };
    edit("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", [
      [1, "failed", ago(9)],
      [2, "ready", ago(8)],
      [3, "ready", ago(2)],
    ]);
    edit("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", [
      [1, "failed", ago(9)],
      [2, "render", ago(0)],
    ]);
    edit("cccccccc-cccc-4ccc-8ccc-cccccccccccc", [[1, "ready", ago(40)]]);
    env.maintenance.request("run");
    await env.maintenance.tick();
    const exists = (path: string) => existsSync(join(env.dataDir, "edits", path));
    expect([exists("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/v1"), exists("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/v2"), exists("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/v3")]).toEqual([false, false, true]);
    expect(exists("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/v1")).toBe(true);
    expect(exists("cccccccc-cccc-4ccc-8ccc-cccccccccccc")).toBe(false);
  });

  it("does not fail the next day over versions it already removed", async () => {
    const env = setup();
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    env.db.prepare("INSERT INTO video_edits (id, title, instructions, sources_json, current_version, created_at, updated_at) VALUES (?, 't', 'i', '[]', 2, ?, ?)").run(id, ago(9), ago(2));
    for (const [version, status, at] of [[1, "failed", ago(9)], [2, "ready", ago(2)]] as const) {
      env.db.prepare("INSERT INTO video_edit_versions (edit_id, version, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, version, status, at, at);
      env.file(join(env.dataDir, "edits", id, `v${version}`, "final.mp4"), 500);
    }
    env.maintenance.request("run");
    await env.maintenance.tick();
    expect(env.runs().at(-1)?.status).toBe("done");
    env.setNow(new Date(NOW.getTime() + DAY));
    env.maintenance.request("run");
    await env.maintenance.tick();
    expect(env.runs().at(-1)?.status).toBe("done");
    expect(env.summary().errors).toEqual([]);
  });
});

describe("caches", () => {
  it("keeps a text-to-speech cache under its size by removing the oldest files", async () => {
    const env = setup();
    const cache = join(env.dataDir, "voice-notes", "cache");
    for (let index = 0; index < 6; index += 1) {
      const path = join(cache, `${index}.wav`);
      env.file(path, 10 * 1024 * 1024);
      utimesSync(path, new Date(NOW.getTime() - (10 - index) * DAY), new Date(NOW.getTime() - (10 - index) * DAY));
    }
    env.maintenance.request("run");
    await env.maintenance.tick();
    expect(["0", "1", "2", "3", "4", "5"].map((name) => existsSync(join(cache, `${name}.wav`)))).toEqual([false, false, true, true, true, true]);
  });
});

describe("safety", () => {
  it("refuses symbolic links, the root of a folder and anything outside it", async () => {
    const env = setup();
    const root = join(env.dataDir, "edits");
    env.file(join(root, "a", "x"));
    env.file(join(env.dataDir, "precious.db"));
    symlinkSync(join(env.dataDir, "precious.db"), join(root, "link"));
    await expect(safeRemove(root, join(root, "link"), false)).rejects.toThrow(/enlace/);
    await expect(safeRemove(root, root, false)).rejects.toThrow(/fuera/);
    await expect(safeRemove(root, join(root, "..", "precious.db"), false)).rejects.toThrow(/fuera/);
    await expect(safeRemove("", "/", false)).rejects.toThrow(/raíz/);
    expect(existsSync(join(env.dataDir, "precious.db"))).toBe(true);
    expect(await safeRemove(root, join(root, "a"), false)).toBe(10);
  });

  it("tells the owner once when two daily runs in a row did not finish cleanly, and stays silent otherwise", async () => {
    const env = setup({ now: new Date("2026-12-10T08:00:00Z"), host: async () => Promise.reject(new Error("docker no responde")) });
    await env.maintenance.tick();
    const pushes = () => (env.db.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'push'").get() as { n: number }).n;
    expect(pushes()).toBe(0);
    env.setNow(new Date("2026-12-11T08:00:00Z"));
    await env.maintenance.tick();
    expect(env.runs().map((run) => run.status)).toEqual(["partial", "partial"]);
    expect(pushes()).toBe(1);
  });
});
