import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import type { Exec } from "../publisher/publisher.js";
import { BLOCKED_TABLES, OpsRequest, OpsSpool, QUERY_SCRIPT, redact, relayOps, runPendingOps, ServerOps } from "./server-ops.js";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-ops-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const at = new Date("2026-12-01T03:00:00Z");
const quiet = { info: () => {}, warn: () => {} };

function fakeExec(answers: Record<string, string>, calls: string[][] = []): Exec {
  return async (command, args) => {
    calls.push([command, ...args]);
    const key = Object.keys(answers).find((prefix) => [command, ...args].join(" ").startsWith(prefix));
    return key ? { code: 0, output: answers[key] ?? "" } : { code: 1, output: "no existe" };
  };
}

describe("server operations", () => {
  it("hides keys, tokens and passwords in anything it returns", () => {
    const text = redact("token=abc123secret ghp_abcdefghijklmnopqrstuvwxyz0123 sk-ant-oat01-abcdefghijklmnopqrstu Authorization: Bearer x y");
    expect(text).not.toContain("abc123secret");
    expect(text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123");
    expect(text).not.toContain("sk-ant-oat01");
    expect(text).toContain("token=[oculto]");
  });

  it("reads logs only of services that exist", async () => {
    const calls: string[][] = [];
    const ops = new ServerOps({ jarvisDir: "/opt/jarvis" }, fakeExec({ "docker compose config --services": "server\nvideo\nwhatsapp-bridge", "docker compose logs": "linea con ERROR\nlinea normal" }, calls), () => at);
    const found = await ops.run({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a11", action: "logs", service: "server", since: "2h", search: "error", requestedAt: at.toISOString() });
    expect(found).toMatchObject({ ok: true, output: "linea con ERROR" });
    expect(calls.at(-1)).toEqual(["docker", "compose", "logs", "--no-color", "--since", "2h", "--tail", "200", "server"]);
    const unknown = await ops.run({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a12", action: "reiniciar", service: "postgres", requestedAt: at.toISOString() });
    expect(unknown).toMatchObject({ ok: false });
    expect(unknown.output).toContain("server, video, whatsapp-bridge");
  });

  it("reads the workspace only through its read-only command, by parts", async () => {
    const calls: string[][] = [];
    const ops = new ServerOps({ jarvisDir: "/opt/jarvis" }, fakeExec({ "docker exec workspace-server-1 node dist/cli.js lectura": "[]" }, calls), () => at);
    const read = (extra: object) => ops.run({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a20", action: "workspace", requestedAt: at.toISOString(), ...extra });
    expect(await read({})).toMatchObject({ ok: true, output: "[]" });
    expect(calls.at(-1)).toEqual(["docker", "exec", "workspace-server-1", "node", "dist/cli.js", "lectura", "encuestas"]);
    await read({ part: "respuestas", round: 2, from: 40 });
    expect(calls.at(-1)).toEqual(["docker", "exec", "workspace-server-1", "node", "dist/cli.js", "lectura", "respuestas", "2", "40"]);
    expect(await read({ part: "respuestas" })).toMatchObject({ ok: false, output: "Falta la ronda." });
    await read({ part: "reuniones" });
    expect(calls.at(-1)).toEqual(["docker", "exec", "workspace-server-1", "node", "dist/cli.js", "lectura", "reuniones"]);
    await read({ part: "reuniones", search: " cliente " });
    expect(calls.at(-1)).toEqual(["docker", "exec", "workspace-server-1", "node", "dist/cli.js", "lectura", "reuniones", "cliente"]);
    await read({ part: "reunion", meeting: "0b9d2c4e-5f1a-4c3b-8d7e-2a6f9c1e4b30", from: 150 });
    expect(calls.at(-1)).toEqual(["docker", "exec", "workspace-server-1", "node", "dist/cli.js", "lectura", "reunion", "0b9d2c4e-5f1a-4c3b-8d7e-2a6f9c1e4b30", "150"]);
    expect(await read({ part: "reunion" })).toMatchObject({ ok: false, output: "Falta la reunión." });
    expect(OpsRequest.safeParse({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a22", action: "workspace", part: "reunion", meeting: "../canales", requestedAt: at.toISOString() }).success).toBe(false);
    expect(OpsRequest.safeParse({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a21", action: "workspace", part: "canales", requestedAt: at.toISOString() }).success).toBe(false);
  });

  it("runs any command on the host through bash and hides what looks like a key", async () => {
    const calls: string[][] = [];
    const ops = new ServerOps({ jarvisDir: "/opt/jarvis" }, fakeExec({ "bash -c docker ps": "workspace-server-1 Up\nGITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123" }, calls), () => at);
    const done = await ops.run(OpsRequest.parse({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a13", action: "comando", command: "docker ps -a", requestedAt: at.toISOString() }));
    expect(done.ok).toBe(true);
    expect(done.output).toContain("workspace-server-1 Up");
    expect(done.output).not.toContain("ghp_");
    expect(calls).toEqual([["bash", "-c", "docker ps -a"]]);
    const failed = await ops.run(OpsRequest.parse({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a14", action: "comando", command: "false", requestedAt: at.toISOString() }));
    expect(failed).toMatchObject({ ok: false, output: expect.stringContaining("código 1") });
    const empty = await ops.run(OpsRequest.parse({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a15", action: "comando", requestedAt: at.toISOString() }));
    expect(empty).toMatchObject({ ok: false, output: "Falta el comando." });
  });

  it("queries read-only and never the tables with credentials", () => {
    const dir = tempDir();
    const path = join(dir, "jarvis.db");
    const db = new Database(path);
    db.exec("CREATE TABLE messages (role TEXT, content TEXT); INSERT INTO messages VALUES ('user', 'hola'); CREATE TABLE oauth_accounts (token_ciphertext TEXT); INSERT INTO oauth_accounts VALUES ('x');");
    db.close();
    const run = (sql: string) => execFileSync("node", ["-e", QUERY_SCRIPT, path, sql, "10", BLOCKED_TABLES.join(",")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(JSON.parse(run("SELECT role, content FROM messages"))).toEqual([{ role: "user", content: "hola" }]);
    expect(() => run("SELECT * FROM oauth_accounts")).toThrow(/credenciales/);
    expect(() => run("SELECT m.content FROM messages m JOIN oauth_accounts o ON 1")).toThrow(/credenciales/);
    expect(() => run("DELETE FROM messages")).toThrow(/solo consultas de lectura/);
  });

  it("goes from Construir through the server to the host and back", async () => {
    const work = join(tempDir(), "ops");
    const publish = tempDir();
    mkdirSync(join(publish, "requests"));
    mkdirSync(join(publish, "results"));
    const spool = new OpsSpool(work);
    expect(spool.available()).toBe(true);
    const request = spool.submit({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a13", action: "estado" }, at);
    relayOps(work, publish);
    expect(readdirSync(join(publish, "requests"))).toEqual([`ops-${request.id}.json`]);
    const ops = new ServerOps({ jarvisDir: "/opt/jarvis" }, fakeExec({ "docker compose ps": "server Up", df: "50% usado" }), () => at);
    await runPendingOps(publish, ops, quiet);
    expect(readdirSync(join(publish, "done"))).toEqual([`ops-${request.id}.json`]);
    relayOps(work, publish);
    const result = spool.result(request.id);
    expect(result?.ok).toBe(true);
    expect(result?.output).toContain("## Servicios\nserver Up");
    expect(result?.output).toContain("## Memoria (MB)\n(no disponible");
  });

  it("does not rerun a mutable operation with the same request id after a runner retry", async () => {
    const work = join(tempDir(), "ops");
    const publish = tempDir();
    const spool = new OpsSpool(work);
    expect(spool.available()).toBe(true);
    const id = "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a20";
    const calls: string[][] = [];
    const ops = new ServerOps({ jarvisDir: "/opt/jarvis" }, fakeExec({ "docker compose config --services": "server", "docker compose restart": "reiniciado", "docker compose ps": "server Up" }, calls), () => at);
    for (let attempt = 0; attempt < 2; attempt++) {
      spool.submit({ id, action: "reiniciar", service: "server" }, at);
      relayOps(work, publish);
      await runPendingOps(publish, ops, quiet);
      relayOps(work, publish);
    }
    expect(calls.filter((call) => call.join(" ").startsWith("docker compose restart"))).toHaveLength(1);
    expect(spool.result(id)).toMatchObject({ ok: true });
  });

  it("fails closed when an operation was in flight during a host crash", async () => {
    const work = join(tempDir(), "ops");
    const publish = tempDir();
    const spool = new OpsSpool(work);
    expect(spool.available()).toBe(true);
    const id = "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a21";
    mkdirSync(join(publish, "inflight"));
    writeFileSync(join(publish, "inflight", `ops-${id}`), id);
    spool.submit({ id, action: "reiniciar", service: "server" }, at);
    relayOps(work, publish);
    const calls: string[][] = [];
    const ops = new ServerOps({ jarvisDir: "/opt/jarvis" }, fakeExec({ "docker compose restart": "reiniciado" }, calls), () => at);
    await runPendingOps(publish, ops, quiet);
    relayOps(work, publish);
    expect(calls).toEqual([]);
    expect(spool.result(id)).toMatchObject({ ok: false, output: expect.stringContaining("estado incierto") });
  });
});
