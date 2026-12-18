import { execFileSync } from "node:child_process";
import { AgentProviderHealth } from "../tasks/provider-health.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import type { Exec } from "../publisher/publisher.js";
import type { TransferStore } from "../transfers/transfer-store.js";
import { spawnExec } from "../util/spawn-exec.js";
import { Outbox } from "../worker/outbox.js";
import { AppBuilder, contractProblems } from "./app-builder.js";
import { AppHost } from "./app-host.js";
import { AppError, AppService, newSecret, slugify } from "./app-service.js";
import { AppSpool, signAppRequest, verifyAppRequest, type AppRequest } from "./app-spool.js";
import { AppStore } from "./app-store.js";
import type { AgentBackend, AgentRunRequest } from "../tasks/agent-backend.js";
import type { ProviderSettings } from "../runtime/provider-router.js";
import { ClaudeAccounts, ORIGINAL_ACCOUNT } from "../runtime/claude-accounts.js";

const KEY = "k".repeat(40);
const silent = { info: () => {}, warn: () => {} };
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-apps-"));
  dirs.push(dir);
  return dir;
}

function setup(maxActive = 4) {
  const root = temp();
  const workDb = openMigratedDatabase(":memory:", workMigrations);
  const db = openMigratedDatabase(":memory:");
  const store = new AppStore(workDb);
  const spoolDir = join(root, "publish", "apps");
  for (const part of ["requests", "results", "archive"]) mkdirSync(join(spoolDir, part), { recursive: true });
  const spool = new AppSpool(spoolDir, KEY);
  const attachments = new AttachmentStore(db, join(root, "attachments"));
  const transfersDir = join(root, "transfers");
  mkdirSync(transfersDir, { recursive: true });
  writeFileSync(join(transfersDir, "up1"), "zip-bytes");
  const transferStore = { get: (id: string) => (id === "7f8c1c43-4d43-4b8c-9b5c-111111111111" ? { id, name: "chat.zip", size: 9, uploadId: "up1" } : undefined) } as unknown as TransferStore;
  const service = new AppService({
    store,
    spool,
    workDir: join(root, "work"),
    baseUrl: "https://p.example.test",
    outbox: new Outbox(db),
    attachments,
    transfers: { store: transferStore, dir: transfersDir },
    maxActive,
    log: silent,
  });
  const messages = () => db.prepare("SELECT kind, payload_json FROM outbox WHERE kind = 'chat_message' ORDER BY created_at").all() as { payload_json: string }[];
  return { root, store, spool, service, attachments, workDb, messages };
}

const now = new Date("2026-11-30T12:00:00Z");

describe("app store", () => {
  it("queues the request, hands it to one builder and puts interrupted work back", () => {
    const { store } = setup();
    const app = store.create({ slug: "cumple", title: "Cumple", secret: newSecret(), request: "una web" }, now);
    expect(app.status).toBe("queued");
    const claimed = store.claim(now);
    expect(claimed).toMatchObject({ id: app.id, status: "building", working: "una web" });
    expect(claimed?.pending).toBeUndefined();
    expect(store.claim(now)).toBeUndefined();
    store.enqueue(app.id, "más grande", now);
    expect(store.require(app.id)).toMatchObject({ status: "building", pending: "más grande" });
    expect(store.requeueInterrupted(now)).toBe(1);
    expect(store.require(app.id)).toMatchObject({ status: "queued", pending: "una web\n\nmás grande" });
  });

  it("waits for a usage limit before claiming again", () => {
    const { store } = setup();
    const app = store.create({ slug: "a", title: "A", secret: newSecret(), request: "x" }, now);
    store.update(app.id, { resumeAt: "2026-11-30T13:00:00.000Z" }, now);
    expect(store.claim(now)).toBeUndefined();
    expect(store.claim(new Date("2026-11-30T13:00:01Z"))?.id).toBe(app.id);
  });
});

describe("app service", () => {
  it("copies only the attached files into the app's input folder", () => {
    const { service, attachments, root } = setup();
    const photo = attachments.save({ name: "foto.jpg", mediaType: "image/jpeg", data: Buffer.from("jpg") }, now)!;
    const app = service.create({ title: "Cumple de Juli", brief: "galería", attachmentIds: [photo.id], transferIds: ["7f8c1c43-4d43-4b8c-9b5c-111111111111"] }, now);
    expect(app.slug).toBe("cumple-de-juli");
    expect(app.secret).toMatch(/^[a-z0-9]{24}$/);
    const input = join(root, "work", "apps", String(app.id), "input");
    expect(readdirSync(input).sort()).toEqual(["chat.zip", "foto.jpg"]);
    expect(readFileSync(join(input, "chat.zip"), "utf8")).toBe("zip-bytes");
    expect(service.url(app, "/panel?t=1")).toBe(`https://p.example.test/a/${app.secret}/panel?t=1`);
    expect(service.create({ title: "Cumple de Juli", brief: "otra" }, now).slug).toBe("cumple-de-juli-2");
  });

  it("refuses unknown files and too many active apps", () => {
    const { service } = setup(1);
    expect(() => service.create({ title: "A", brief: "x", attachmentIds: [randomUUID()] }, now)).toThrow(AppError);
    service.create({ title: "A", brief: "x" }, now);
    expect(() => service.create({ title: "B", brief: "y" }, now)).toThrow(/Ya hay 1 apps/);
  });

  it("ships a built app as a signed tarball and tells the owner when it is live", async () => {
    const { service, store, spool, root, messages } = setup();
    const app = service.create({ title: "Juego", brief: "un juego" }, now);
    const code = join(root, "work", "apps", String(app.id), "app");
    writeFileSync(join(code, "server.mjs"), "console.log(1)");
    store.claim(now);
    store.update(app.id, { status: "built", summary: "Un juego para la noche.", links: [{ label: "Panel", path: "panel?t=x" }] }, now);
    await service.sync(now);
    const shipped = store.require(app.id);
    expect(shipped.status).toBe("deploying");
    const request = JSON.parse(readFileSync(join(spool.requestsDir, `${shipped.deployRequestId}.json`), "utf8")) as AppRequest;
    expect(request).toMatchObject({ kind: "deploy", appId: app.id, secret: app.secret, version: 1 });
    expect(verifyAppRequest(KEY, request)).toBe(true);
    const listing = execFileSync("tar", ["-tzf", spool.tarPath(request.id)], { encoding: "utf8" });
    expect(listing).toContain("server.mjs");
    writeFileSync(join(spool.resultsDir, `${request.id}.json`), JSON.stringify({ id: request.id, status: "live", at: now.toISOString() }));
    await service.sync(now);
    expect(store.require(app.id)).toMatchObject({ status: "live", version: 1 });
    const [message] = messages();
    const payload = JSON.parse(message!.payload_json) as { text: string; cards: { kind: string; url: string; links: { url: string }[] }[] };
    expect(payload.text).toContain(`https://p.example.test/a/${app.secret}/`);
    expect(payload.cards).toHaveLength(1);
    expect(payload.cards[0]).toMatchObject({ kind: "app", status: "live", url: `https://p.example.test/a/${app.secret}/`, links: [{ url: `https://p.example.test/a/${app.secret}/panel?t=x` }] });
  });

  it("takes an app down: at once if it never ran, through the host if it did", async () => {
    const { service, store, spool, messages } = setup();
    const draft = service.create({ title: "Borrador", brief: "x" }, now);
    expect(service.stop(draft, now).status).toBe("stopped");
    const live = service.create({ title: "Viva", brief: "x" }, now);
    store.update(live.id, { status: "live", version: 2 }, now);
    expect(service.stop(store.require(live.id), now).status).toBe("stopping");
    await service.sync(now);
    const stopId = store.require(live.id).stopRequestId!;
    const request = JSON.parse(readFileSync(join(spool.requestsDir, `${stopId}.json`), "utf8")) as AppRequest;
    expect(request).toMatchObject({ kind: "stop", appId: live.id, version: 2 });
    writeFileSync(join(spool.resultsDir, `${stopId}.json`), JSON.stringify({ id: stopId, status: "stopped", archive: "app-2.tar.gz", at: now.toISOString() }));
    await service.sync(now);
    expect(store.require(live.id)).toMatchObject({ status: "stopped", archive: "app-2.tar.gz" });
    expect(messages().at(-1)?.payload_json).toContain("Di de baja");
  });

  it("sends changes asked during a build after the current version is live", async () => {
    const { service, store } = setup();
    const app = service.create({ title: "X", brief: "x" }, now);
    store.update(app.id, { status: "live", version: 1, pending: "más azul" }, now);
    await service.sync(now);
    expect(store.require(app.id).status).toBe("queued");
    expect(() => service.update(service.stop(store.require(app.id), now), "y", {}, now)).toThrow(/dada de baja/);
  });

  it("shows the owner a card with links only while the app is live", () => {
    const { service, store } = setup();
    const app = service.create({ title: "Galería", brief: "x" }, now);
    store.update(app.id, { status: "building", steps: [{ content: "Armar", status: "in_progress" }], activity: "Armando", links: [{ label: "Panel", path: "panel" }] }, now);
    expect(service.cardById(app.id)).toMatchObject({ kind: "app", status: "building", activity: "Armando", steps: [{ text: "Armar", status: "in_progress" }], links: [] });
    expect(service.cardById(app.id)?.url).toBeUndefined();
    store.update(app.id, { status: "live", version: 1 }, now);
    expect(service.cardById(app.id)).toMatchObject({ url: `https://p.example.test/a/${app.secret}/`, links: [{ label: "Panel", url: `https://p.example.test/a/${app.secret}/panel` }] });
    expect(service.cardById(999)).toBeUndefined();
  });

  it("makes plain slugs", () => {
    expect(slugify("¡Cumple de Juli! 2026")).toBe("cumple-de-juli-2026");
    expect(slugify("***")).toBe("app");
  });
});

describe("app spool", () => {
  it("refuses a request whose fields changed after signing", () => {
    const base = { id: randomUUID(), kind: "deploy" as const, appId: 1, secret: newSecret(), version: 1, tarSha256: "a".repeat(64), requestedAt: now.toISOString() };
    const request = { ...base, signature: signAppRequest(KEY, base) };
    expect(verifyAppRequest(KEY, request)).toBe(true);
    expect(verifyAppRequest(KEY, { ...request, secret: newSecret() })).toBe(false);
    expect(verifyAppRequest("x".repeat(40), request)).toBe(false);
  });
});

describe("app host", () => {
  function host() {
    const root = temp();
    const spoolDir = join(root, "spool");
    const runtimeDir = join(root, "runtime");
    const spool = new AppSpool(spoolDir, KEY);
    for (const part of ["requests", "results"]) mkdirSync(join(spoolDir, part), { recursive: true });
    const calls: string[][] = [];
    const exec: Exec = async (command, args, options) => {
      if (command === "tar") return spawnExec(command, args, options);
      calls.push([command, ...args]);
      if (args[0] === "inspect") return { code: 0, output: "true\n" };
      return { code: 0, output: "" };
    };
    const appHost = new AppHost({ spoolDir, runtimeDir, signingKey: KEY, image: "node:24-slim", network: "jarvis_apps", memory: "256m", cpus: "0.5", user: "1002:1002" }, exec, silent, async () => {});
    const deploy = (secret: string, tamper = false, id: string = randomUUID()) => {
      const code = join(root, "code");
      mkdirSync(code, { recursive: true });
      writeFileSync(join(code, "server.mjs"), "x");
      execFileSync("tar", ["-czf", spool.tarPath(id), "-C", code, "."]);
      const sha = execFileSync("sha256sum", [spool.tarPath(id)], { encoding: "utf8" }).split(" ")[0]!;
      spool.submit({ id, kind: "deploy", appId: 9, secret, version: 1, tarSha256: tamper ? "b".repeat(64) : sha, requestedAt: now.toISOString() });
      return id;
    };
    return { appHost, spool, runtimeDir, spoolDir, calls, deploy };
  }

  it("starts a signed app hardened on the apps network and reports it live", async () => {
    const { appHost, spool, runtimeDir, calls, deploy } = host();
    const secret = newSecret();
    const id = deploy(secret);
    await appHost.runPending();
    expect(spool.result(id)?.status).toBe("live");
    expect(existsSync(join(runtimeDir, "9", "app", "server.mjs"))).toBe(true);
    const run = calls.find((call) => call[1] === "run")!;
    expect(run).toEqual(expect.arrayContaining(["--read-only", "--cap-drop", "ALL", "--network", "jarvis_apps", `app-${secret}`, "--user", "1002:1002", `BASE_PATH=/a/${secret}`, "node:24-slim"]));
    expect(run.join(" ")).toContain(`${join(runtimeDir, "9", "app")}:/app:ro`);
    expect(existsSync(spool.tarPath(id))).toBe(false);
  });

  it("refuses unsigned requests and tampered tarballs", async () => {
    const { appHost, spool, spoolDir, calls, deploy } = host();
    const id = deploy(newSecret(), true);
    const forged = randomUUID();
    writeFileSync(join(spoolDir, "requests", `${forged}.json`), JSON.stringify({ id: forged, kind: "stop", appId: 1, secret: newSecret(), version: 1, requestedAt: now.toISOString(), signature: "0".repeat(64) }));
    await appHost.runPending();
    expect(spool.result(id)).toMatchObject({ status: "failed" });
    expect(spool.result(forged)).toBeUndefined();
    expect(calls.some((call) => call[1] === "run")).toBe(false);
  });

  it("archives code and data when an app is taken down", async () => {
    const { appHost, spool, spoolDir, runtimeDir, deploy } = host();
    const secret = newSecret();
    deploy(secret);
    await appHost.runPending();
    writeFileSync(join(runtimeDir, "9", "data", "votos.json"), "{}");
    const stopId = randomUUID();
    spool.submit({ id: stopId, kind: "stop", appId: 9, secret, version: 1, requestedAt: now.toISOString() });
    await appHost.runPending();
    const result = spool.result(stopId)!;
    expect(result.status).toBe("stopped");
    expect(existsSync(join(runtimeDir, "9"))).toBe(false);
    const listing = execFileSync("tar", ["-tzf", join(spoolDir, "archive", result.archive!)], { encoding: "utf8" });
    expect(listing).toContain("data/votos.json");
    expect(listing).toContain("app/server.mjs");
  });

  it("deletes code, data and earlier archives when an app is deleted for good", async () => {
    const { appHost, spool, spoolDir, runtimeDir, deploy } = host();
    const secret = newSecret();
    deploy(secret);
    await appHost.runPending();
    mkdirSync(join(spoolDir, "archive"), { recursive: true });
    for (const name of ["app-9-2026-11-30-aaaa.tar.gz", "app-90-2026-11-30-bbbb.tar.gz"]) writeFileSync(join(spoolDir, "archive", name), "x");
    const deleteId = randomUUID();
    spool.submit({ id: deleteId, kind: "delete", appId: 9, secret, version: 1, requestedAt: now.toISOString() });
    await appHost.runPending();
    expect(spool.result(deleteId)).toMatchObject({ status: "stopped" });
    expect(spool.result(deleteId)?.archive).toBeUndefined();
    expect(existsSync(join(runtimeDir, "9"))).toBe(false);
    expect(readdirSync(join(spoolDir, "archive"))).toEqual(["app-90-2026-11-30-bbbb.tar.gz"]);
  });

  it("handles requests in the order they arrived, so a delete never runs before an earlier deploy", async () => {
    const { appHost, spool, spoolDir, calls, deploy } = host();
    const secret = newSecret();
    const deployId = deploy(secret, false, "ffffffff-ffff-4fff-bfff-ffffffffffff");
    const deleteId = "00000000-0000-4000-8000-000000000000";
    spool.submit({ id: deleteId, kind: "delete", appId: 9, secret, version: 1, requestedAt: now.toISOString() });
    utimesSync(join(spoolDir, "requests", `${deployId}.json`), 1_000, 1_000);
    utimesSync(join(spoolDir, "requests", `${deleteId}.json`), 2_000, 2_000);
    await appHost.runPending();
    const run = calls.findIndex((call) => call[1] === "run");
    const removed = calls.findLastIndex((call) => call[1] === "rm" && call.includes(`app-${secret}`));
    expect(run).toBeGreaterThanOrEqual(0);
    expect(removed).toBeGreaterThan(run);
  });
});

describe("app builder", () => {
  const init = { type: "system", subtype: "init", session_id: "s1" } as unknown as SDKMessage;
  const say = (text: string) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } }) as unknown as SDKMessage;

  function makeBuilder(script: (builder: AppBuilder, appId: number) => AsyncGenerator<SDKMessage>) {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const prompts: string[] = [];
    const ref: { builder?: AppBuilder } = {};
    const queryFn = ((input: { prompt: string }) => {
      prompts.push(input.prompt);
      const id = store.withStatus("building")[0]!.id;
      return Object.assign(script(ref.builder!, id), { interrupt: async () => {} }) as unknown as Query;
    }) as never;
    ref.builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, queryFn });
    return { store, builder: ref.builder, prompts, root };
  }

  it("publishes an app that meets the contract", async () => {
    const { store, builder, prompts, root } = makeBuilder(async function* (self, id) {
      yield init;
      writeFileSync(join(root, "work", "apps", String(id), "app", "server.mjs"), "x");
      expect(self.publish(id, { resumen: "Listo", links: [{ label: "Panel", path: "/panel" }, { label: "Afuera", path: "https://x.test" }] })).toContain("Listo");
      yield say("Lo estoy publicando");
    });
    const app = store.create({ slug: "a", title: "A", secret: newSecret(), request: "una galería" }, now);
    await builder.tick();
    expect(prompts[0]).toContain("una galería");
    expect(store.require(app.id)).toMatchObject({ status: "built", summary: "Listo", sessionId: "s1", links: [{ label: "Panel", path: "panel" }] });
  });

  it("marks the app failed when the session ends without publishing", async () => {
    const { store, builder } = makeBuilder(async function* () {
      yield init;
      yield say("No pude entender qué hacer con el archivo.");
    });
    const app = store.create({ slug: "b", title: "B", secret: newSecret(), request: "x" }, now);
    await builder.tick();
    expect(store.require(app.id)).toMatchObject({ status: "failed", error: "No pude entender qué hacer con el archivo." });
  });

  it("keeps an app queued while Claude has no valid login, instead of failing it with the refusal", async () => {
    const { store, builder } = makeBuilder(async function* () {
      yield init;
      yield { type: "assistant", parent_tool_use_id: null, error: "authentication_failed", message: { content: [{ type: "text", text: "Invalid API key · Please run /login" }] } } as unknown as SDKMessage;
    });
    const app = store.create({ slug: "c", title: "C", secret: newSecret(), request: "una lista" }, now);
    await builder.tick();
    expect(store.require(app.id)).toMatchObject({ status: "queued", activity: "Esperando disponibilidad de IA", pending: "una lista" });
    expect(store.require(app.id).error).toBeUndefined();
  });

  it("builds on the next Claude account when the first one runs out, in that account's own folder", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const accounts = new ClaudeAccounts({ listPath: join(root, "accounts.json"), statePath: join(root, "account-state.json"), root: join(root, "logins") });
    accounts.save([{ id: "aaaaaaaaaaaa", enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }]);
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } } as unknown as SDKMessage;
    const envs: Record<string, string>[] = [];
    const ref: { builder?: AppBuilder } = {};
    const queryFn = ((input: { options: { env: Record<string, string> } }) => {
      envs.push(input.options.env);
      const id = store.withStatus("building")[0]!.id;
      const script = envs.length === 1
        ? (async function* () { yield { ...init, session_id: "t1" } as SDKMessage; yield quota; })()
        : (async function* () {
            yield { ...init, session_id: "o1" } as SDKMessage;
            writeFileSync(join(root, "work", "apps", String(id), "app", "server.mjs"), "x");
            ref.builder!.publish(id, { resumen: "Listo", links: [] });
          })();
      return Object.assign(script, { interrupt: async () => {} }) as unknown as Query;
    }) as never;
    ref.builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: { CLAUDE_CODE_OAUTH_TOKEN: "agent-token" }, accounts, log: silent, queryFn });
    const app = store.create({ slug: "cuentas", title: "Cuentas", secret: newSecret(), request: "una app" }, now);
    await ref.builder.tick();
    expect(envs[0]).toEqual({ CLAUDE_CONFIG_DIR: join(root, "logins", "aaaaaaaaaaaa") });
    expect(envs[1]).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "agent-token" });
    expect(accounts.resting("aaaaaaaaaaaa")?.reason).toBe("quota");
    expect(store.require(app.id)).toMatchObject({ status: "built", sessionId: "o1" });
  });

  it("checks the production contract", () => {
    const dir = temp();
    expect(contractProblems(dir)).toEqual(["falta app/server.mjs"]);
    writeFileSync(join(dir, "server.mjs"), "x");
    mkdirSync(join(dir, "node_modules", "sharp"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "sharp", "sharp.node"), "x");
    expect(contractProblems(dir)[0]).toContain("módulo nativo");
  });

  it("continues a quota-limited Claude app with Codex and an independent review", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const calls: AgentRunRequest[] = [];
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      calls.push(request);
      if (request.role === "executor") {
        writeFileSync(join(request.dirs.cwd, "app", "server.mjs"), "console.log('app')\n");
        return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "codex-thread", output: { resumen: "Una app terminada", links: [{ label: "Panel", path: "panel" }] } };
      }
      writeFileSync(join(request.dirs.cwd, "app", "reviewer-marker"), "not for publication");
      return { costUsd: 0, turns: 1, models: ["codex"], output: { approved: true, problems: [] } };
    } };
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(now.getTime() / 1000) + 3600 } } as unknown as SDKMessage;
    const queryFn = (() => Object.assign((async function* () { yield init; yield quota; })(), { interrupt: async () => {} })) as never;
    const settings: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true };
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, queryFn, backends: { codex: codexBackend }, providerSettings: () => settings, now: () => now });
    const app = store.create({ slug: "continuar", title: "Continuar", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(calls.map((call) => call.role)).toEqual(["executor", "reviewer"]);
    expect(calls[0]?.prompt).toContain("Inspeccioná app/ antes de escribir");
    expect(calls[0]?.prompt).not.toContain("mcp__jarvis__publicar_app");
    expect(calls[1]?.dirs.cwd).not.toBe(calls[0]?.dirs.cwd);
    expect(existsSync(join(root, "work", "apps", String(app.id), "app", "reviewer-marker"))).toBe(false);
    expect(store.require(app.id)).toMatchObject({ status: "built", summary: "Una app terminada", links: [{ label: "Panel", path: "panel" }], steps: [{ status: "completed" }, { status: "completed" }, { status: "completed" }] });
    expect(store.require(app.id).sessionId).toBeUndefined();
  });

  it("retains instructions added while a Codex fallback is running and then hits quota", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(now.getTime() / 1000) + 3600 } } as unknown as SDKMessage;
    const queryFn = (() => Object.assign((async function* () { yield init; yield quota; })(), { interrupt: async () => {} })) as never;
    const settings: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true };
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      const id = Number(request.taskId.split("-")[1]);
      store.enqueue(id, "Agregá un panel", now);
      return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "quota" } };
    } };
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, queryFn, backends: { codex: codexBackend }, providerSettings: () => settings, now: () => now });
    const app = store.create({ slug: "instrucciones", title: "Instrucciones", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(store.require(app.id)).toMatchObject({ status: "queued", pending: "una app\n\nAgregá un panel" });
  });

  it("falls back to Codex when Claude authentication fails, but not on arbitrary code errors", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const settings: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true };
    let codexCalls = 0;
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      codexCalls++;
      if (request.role === "executor") {
        writeFileSync(join(request.dirs.cwd, "app", "server.mjs"), "console.log('app')\n");
        return { costUsd: 0, turns: 1, models: ["codex"], output: { resumen: "Lista" } };
      }
      return { costUsd: 0, turns: 1, models: ["codex"], output: { approved: true, problems: [] } };
    } };
    let authFailure = true;
    const queryFn = (() => { throw new Error(authFailure ? "Claude authentication_failed" : "tool connection closed"); }) as never;
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, queryFn, backends: { codex: codexBackend }, providerSettings: () => settings, now: () => now });
    const first = store.create({ slug: "auth", title: "Auth", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(store.require(first.id).status).toBe("built");
    expect(codexCalls).toBe(2);
    authFailure = false;
    const second = store.create({ slug: "bug", title: "Bug", secret: newSecret(), request: "otra app" }, now);
    await builder.tick();
    expect(codexCalls).toBe(2);
    expect(store.require(second.id).status).toBe("queued");
  });

  it("builds in Solo Codex without invoking Claude and preserves a blocked app", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    let claudeCalls = 0;
    const queryFn = (() => { claudeCalls++; throw new Error("Claude must not run"); }) as never;
    const settings: ProviderSettings = { mode: "codex", primary: "codex", claudeEnabled: true, codexEnabled: true };
    let available = false;
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      if (!available) return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "quota", retryAfterMs: 120_000 } };
      if (request.role === "executor") {
        writeFileSync(join(request.dirs.cwd, "app", "server.mjs"), "console.log('app')\n");
        return { costUsd: 0, turns: 1, models: ["codex"], output: { resumen: "Lista" } };
      }
      return { costUsd: 0, turns: 1, models: ["codex"], output: { approved: true, problems: [] } };
    } };
    let clock = now;
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, queryFn, backends: { codex: codexBackend }, providerSettings: () => settings, now: () => clock });
    const app = store.create({ slug: "codex", title: "Codex", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(claudeCalls).toBe(0);
    expect(store.require(app.id)).toMatchObject({ status: "queued", pending: "una app" });
    expect(store.require(app.id).resumeAt).toBe(new Date(now.getTime() + 120_000).toISOString());
    clock = new Date(now.getTime() + 121_000);
    available = true;
    await builder.tick();
    expect(store.require(app.id)).toMatchObject({ status: "built", summary: "Lista" });
    expect(claudeCalls).toBe(0);
  });

  it("retries when the earliest exhausted provider recovers, regardless of fallback order", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const settings: ProviderSettings = {
      mode: "automatic", primary: "codex", claudeEnabled: false, codexEnabled: true,
      antigravityEnabled: true, fallbackOrder: ["codex", "antigravity"],
    };
    const limited = (retryAfterMs: number): AgentBackend => ({
      name: "limited", runsCommands: true,
      async run() { return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "quota", retryAfterMs } }; },
    });
    const builder = new AppBuilder({
      store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent,
      backends: { codex: limited(2 * 60 * 60_000), antigravity: limited(150 * 60 * 60_000) },
      providerSettings: () => settings, now: () => now,
    });
    const app = store.create({ slug: "reintento", title: "Reintento", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(store.require(app.id)).toMatchObject({ status: "queued", pending: "una app" });
    expect(store.require(app.id).resumeAt).toBe(new Date(now.getTime() + 2 * 60 * 60_000).toISOString());
  });

  it("waits for Claude's plan reset when it comes before the fallback's weekly quota", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const health = new AgentProviderHealth(join(root, "state.json"), () => now.getTime());
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(now.getTime() / 1000) + 1800 } } as unknown as SDKMessage;
    const queryFn = (() => Object.assign((async function* () { yield init; yield quota; })(), { interrupt: async () => {} })) as never;
    const weekly: AgentBackend = { name: "weekly", runsCommands: true, async run() { return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "weekly", retryAfterMs: 48 * 3_600_000 } }; } };
    const settings: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true, fallbackOrder: ["claude", "codex"] };
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, queryFn, backends: { codex: weekly }, providerSettings: () => settings, health, now: () => now });
    const app = store.create({ slug: "sin-viernes", title: "Sin viernes", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(store.require(app.id)).toMatchObject({ status: "queued", pending: "una app" });
    expect(store.require(app.id).resumeAt).toBe(new Date(now.getTime() + 1_800_000).toISOString());
  });

  it("does not wait for a distant quota reset when another provider had a repairable failure", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const settings: ProviderSettings = { mode: "automatic", primary: "codex", claudeEnabled: false, codexEnabled: true, antigravityEnabled: true, fallbackOrder: ["codex", "antigravity"] };
    const failed = (code: "invalid_output" | "usage_limit", retryAfterMs?: number): AgentBackend => ({ name: code, runsCommands: true, async run() { return { costUsd: 0, turns: 1, models: [], error: { code, message: code, ...(retryAfterMs ? { retryAfterMs } : {}) } }; } });
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, backends: { codex: failed("invalid_output"), antigravity: failed("usage_limit", 150 * 60 * 60_000) }, providerSettings: () => settings, now: () => now });
    const app = store.create({ slug: "reparable", title: "Reparable", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(store.require(app.id).resumeAt).toBe(new Date(now.getTime() + 10 * 60_000).toISOString());
  });

  it("does not publish a Codex app until the independent reviewer accepts its repair", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const settings: ProviderSettings = { mode: "codex", primary: "codex", claudeEnabled: false, codexEnabled: true };
    const prompts: string[] = [];
    let reviews = 0;
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      prompts.push(request.prompt);
      if (request.role === "executor") {
        writeFileSync(join(request.dirs.cwd, "app", "server.mjs"), "console.log('app')\n");
        return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-1", output: { resumen: "Lista" } };
      }
      reviews++;
      return { costUsd: 0, turns: 1, models: ["codex"], output: { approved: reviews > 1, problems: reviews > 1 ? [] : ["Falta comprobar la ruta principal"] } };
    } };
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, backends: { codex: codexBackend }, providerSettings: () => settings, now: () => now });
    const app = store.create({ slug: "revisada", title: "Revisada", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(store.require(app.id).status).toBe("built");
    expect(reviews).toBe(2);
    expect(prompts[2]).toContain("Falta comprobar la ruta principal");
  });

  it("does not review or publish when the owner stops an app during a Codex build", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const settings: ProviderSettings = { mode: "codex", primary: "codex", claudeEnabled: false, codexEnabled: true };
    let reviewed = false;
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      if (request.role === "reviewer") reviewed = true;
      store.update(Number(request.taskId.split("-")[1]), { status: "stopped" }, now);
      return { costUsd: 0, turns: 1, models: ["codex"], output: { resumen: "No publicar" } };
    } };
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, backends: { codex: codexBackend }, providerSettings: () => settings, now: () => now });
    const app = store.create({ slug: "cancelada", title: "Cancelada", secret: newSecret(), request: "una app" }, now);
    await builder.tick();
    expect(store.require(app.id).status).toBe("stopped");
    expect(reviewed).toBe(false);
  });

  it("cleans an interrupted Codex review copy after the runner restarts", async () => {
    const root = temp();
    const workDir = join(root, "work");
    const orphan = join(workDir, "app-review-orphan", "workspace");
    mkdirSync(orphan, { recursive: true });
    writeFileSync(join(orphan, "partial"), "x");
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const builder = new AppBuilder({ store, workDir, model: "m", reviewerModel: "m", env: {}, log: silent });
    builder.start();
    await builder.stop();
    expect(existsSync(join(workDir, "app-review-orphan"))).toBe(false);
  });

  it("falls back to Codex when Claude throws a weekly limit error string during an app build", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const queryFn = (() => Object.assign((async function* () {
      yield init;
      throw new Error("Claude Code returned an error result: You've hit your weekly limit · resets Dec 7, 3am (America/Argentina/Buenos_Aires)");
    })(), { interrupt: async () => {} })) as never;
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      if (request.role === "executor") {
        writeFileSync(join(request.dirs.cwd, "app", "server.mjs"), "console.log('codex')\n");
        return { costUsd: 0, turns: 1, models: ["gpt-6.2-sol"], output: { resumen: "App creada con Codex tras límite semanal" } };
      }
      return { costUsd: 0, turns: 1, models: ["gpt-6.2-sol"], output: { approved: true, problems: [] } };
    } };
    const settings: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true, antigravityEnabled: false, fallbackOrder: ["claude", "codex", "antigravity"] };
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, queryFn, backends: { codex: codexBackend }, providerSettings: () => settings, now: () => now });
    const app = store.create({ slug: "torneo", title: "Torneo", secret: newSecret(), request: "una app de torneos" }, now);
    await builder.tick();
    expect(store.require(app.id)).toMatchObject({ status: "built", summary: "App creada con Codex tras límite semanal" });
  });

  it("builds and reviews an app with Antigravity after Claude and Codex both exhaust quota", async () => {
    const root = temp();
    const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(now.getTime() / 1000) + 3600 } } as unknown as SDKMessage;
    const queryFn = (() => Object.assign((async function* () { yield init; yield quota; })(), { interrupt: async () => {} })) as never;
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() { return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "codex quota" } }; } };
    const agyBackend: AgentBackend = { name: "fake-agy", runsCommands: true, async run(request) {
      if (request.role === "executor") {
        writeFileSync(join(request.dirs.cwd, "app", "server.mjs"), "console.log('agy')\n");
        return { costUsd: 0, turns: 1, models: ["gemini-4-carbon-medium"], output: { resumen: "App creada con Antigravity" } };
      }
      return { costUsd: 0, turns: 1, models: ["gemini-4-neon-medium"], output: { approved: true, problems: [] } };
    } };
    const settings: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true, antigravityEnabled: true, fallbackOrder: ["claude", "codex", "antigravity"] };
    const builder = new AppBuilder({ store, workDir: join(root, "work"), model: "m", reviewerModel: "m", env: {}, log: silent, queryFn, backends: { codex: codexBackend, antigravity: agyBackend }, providerSettings: () => settings, now: () => now });
    const app = store.create({ slug: "agy-app", title: "Agy App", secret: newSecret(), request: "una app simple" }, now);
    await builder.tick();
    expect(store.require(app.id)).toMatchObject({ status: "built", summary: "App creada con Antigravity" });
  });
});
