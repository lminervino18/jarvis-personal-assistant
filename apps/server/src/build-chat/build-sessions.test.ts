import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase, openMigratedDatabase, workMigrations, migrations } from "../db/database.js";
import { TaskStore } from "../tasks/task-store.js";
import { WorkLayout } from "../tasks/workspace.js";
import { BuildChatService } from "./build-chat-service.js";
import { BuildChatStore } from "./build-chat-store.js";
import { BuildNotifier } from "./build-notifier.js";
import { BuildSession } from "./build-session.js";
import { BuildSessions, buildPaths } from "./build-sessions.js";
import { BuildWatch } from "./build-watch.js";
import { BuildChannel, type BuildHandlers } from "../ws/build-channel.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Script = (interrupted: () => boolean) => AsyncGenerator<SDKMessage>;

/** A fake `query` that picks its script by the words of the turn's first message. */
function scriptedQuery(scripts: Record<string, Script>, seen: string[]) {
  return ((input: { prompt: AsyncIterable<SDKUserMessage> }) => {
    let interrupted = false;
    async function* run() {
      const first = await input.prompt[Symbol.asyncIterator]().next();
      const prompt = first.done ? "" : String(first.value.message.content);
      seen.push(prompt);
      const key = Object.keys(scripts).find((word) => prompt.includes(word));
      if (key) yield* scripts[key]!(() => interrupted);
    }
    return Object.assign(run(), { interrupt: async () => void (interrupted = true) });
  }) as never;
}

const init = () => ({ type: "system", subtype: "init", session_id: "s1" }) as unknown as SDKMessage;
const say = (...content: object[]) => ({ type: "assistant", parent_tool_use_id: null, message: { content } }) as unknown as SDKMessage;
const result = (id: string, content: string, isError = false) => ({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] } }) as unknown as SDKMessage;
const done = () => ({ type: "result", subtype: "success", session_id: "s1" }) as unknown as SDKMessage;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition: () => boolean) => {
  for (let tries = 0; tries < 500 && !condition(); tries++) await wait(2);
};

function world(scripts: Record<string, Script> = {}, git: (args: string[], cwd: string) => string = () => "") {
  const root = mkdtempSync(join(tmpdir(), "jarvis-sessions-"));
  dirs.push(root);
  const db = openMigratedDatabase(":memory:", workMigrations);
  const chats = new BuildChatStore(db);
  const tasks = new TaskStore(db);
  let now = new Date("2026-12-18T10:00:00Z");
  tasks.beat(now, {});
  const layout = new WorkLayout(join(root, "work"));
  const seen: string[] = [];
  const gitCalls: { args: string[]; cwd: string }[] = [];
  const fakeGit = async (args: string[], cwd: string) => {
    gitCalls.push({ args, cwd });
    if (args[0] === "clone") mkdirSync(args.at(-1)!, { recursive: true });
    if (args[0] === "worktree" && args[1] === "add") mkdirSync(join(args[4]!, ".git"), { recursive: true });
    if (args[0] === "rev-parse") return "base123\n";
    return git(args, cwd);
  };
  const deps = {
    tasks,
    layout,
    model: "claude-sonnet-5-5",
    reviewerModel: "claude-sonnet-5-5",
    env: {},
    log: { info: () => {}, warn: () => {} },
    timezone: "America/Argentina/Buenos_Aires",
    now: () => now,
    queryFn: scriptedQuery(scripts, seen),
    git: fakeGit,
  };
  const service = new BuildChatService(chats, tasks, () => now);
  const single = (id = "main", limits?: { silentMs?: number; maxMs?: number; abandonMs?: number }) => {
    if (!chats.get(id)) chats.create({ id }, now);
    return new BuildSession({ ...deps, store: chats.session(id), workspace: join(root, "work", "build", "sessions", id), mirror: join(root, "work", "build-git", "jarvis.git"), projectDir: join(root, "work", "projects", "jarvis"), ...(limits ? { limits } : {}) });
  };
  const manager = (maxRunning = 2) => new BuildSessions({ ...deps, chats, maxRunning });
  return { root, db, chats, tasks, service, seen, gitCalls, single, manager, advance: (ms: number) => (now = new Date(now.getTime() + ms)), at: () => now };
}

const kinds = (chats: BuildChatStore) => chats.notices(0).map((notice) => notice.kind);

describe("Construir sessions: a question is not a build", () => {
  it("answers a question in place: no steps, no publication, no notification", async () => {
    const env = world({
      "¿Cómo": async function* () {
        yield init();
        yield say({ type: "tool_use", id: "t1", name: "Read", input: { file_path: "apps/web/src/a.ts" } });
        yield result("t1", "export const secret = 1;");
        yield say({ type: "text", text: "Lo resuelve el componente de la barra." });
        yield done();
      },
    });
    const session = env.single();
    env.service.request("¿Cómo funciona la barra?");
    await session.tick();
    const store = env.chats.session("main");
    expect(store.state()).toMatchObject({ status: "idle", work: false, todos: [] });
    expect(kinds(env.chats)).toEqual([]);
    expect(env.tasks.list("all", 10)).toEqual([]);
    expect(env.gitCalls.some(({ args }) => args[0] === "status")).toBe(false);
    const tool = store.timeline().find((message) => message.role === "tool");
    expect(tool).toMatchObject({ text: "Lee apps/web/src/a.ts", tool: { name: "Read", status: "ok" } });
    expect(tool?.tool?.output).toBeUndefined();
    expect(store.messages().map((message) => message.text)).toEqual(["¿Cómo funciona la barra?", "Lo resuelve el componente de la barra."]);
  });

  it("streams an implementation's activity: edits, commands with their output, the files it changed, and tells the owner when it is done", async () => {
    const statuses: string[] = [];
    const env = world(
      {
        Agregá: async function* () {
          yield init();
          yield say({ type: "text", text: "Agrego el botón y corro los chequeos." });
          yield say({ type: "tool_use", id: "t1", name: "Edit", input: { file_path: "/x/apps/web/a.ts" } });
          statuses.push(env.chats.session("main").state().status);
          yield result("t1", "ok");
          yield say({ type: "tool_use", id: "t2", name: "Bash", input: { command: "pnpm check", description: "Lint, tipos y tests" } });
          yield result("t2", "FAIL a.test.ts\n token=abc123secretvalue", true);
          yield say({ type: "text", text: "Falló un test; lo arreglé." });
          yield done();
        },
      },
      (args) => (args[0] === "status" ? " M apps/web/a.ts\n?? apps/web/b.ts\n" : ""),
    );
    const session = env.single();
    env.service.request("Agregá un botón");
    await session.tick();
    const store = env.chats.session("main");
    expect(statuses).toEqual(["working"]);
    expect(store.state()).toMatchObject({ status: "idle", work: true });
    const tools = store.timeline().filter((message) => message.role === "tool");
    expect(tools.map((message) => message.text)).toEqual(["Edita /x/apps/web/a.ts", "Corre los chequeos: Lint, tipos y tests", "2 archivos cambiados en esta sesión"]);
    expect(tools[0]?.tool).toMatchObject({ status: "ok", files: ["/x/apps/web/a.ts"] });
    expect(tools[1]?.tool).toMatchObject({ name: "Bash", status: "error", input: "pnpm check" });
    expect(tools[1]?.tool?.output).toContain("FAIL a.test.ts");
    expect(tools[1]?.tool?.output).not.toContain("abc123secretvalue");
    expect(tools[2]?.tool?.files).toEqual(["apps/web/a.ts", "apps/web/b.ts"]);
    expect(kinds(env.chats)).toEqual(["done"]);
    expect(env.service.view("main").messages.some((message) => message.role === "tool")).toBe(true);
    expect(env.service.view("main", true).messages.some((message) => message.role === "tool")).toBe(false);
  });

  it("waits for the owner when it asks, and says so with a notification instead of «done»", async () => {
    const env = world({
      Cambiá: async function* () {
        yield init();
        yield say({ type: "tool_use", id: "t1", name: "mcp__jarvis__pasos", input: {} });
        session.setSteps([{ text: "Elegir color", status: "in_progress" }]);
        session.ask("¿Azul o rojo?", ["Azul", "Rojo"]);
        yield done();
      },
    });
    const session = env.single();
    env.service.request("Cambiá el color");
    await session.tick();
    expect(env.chats.session("main").state()).toMatchObject({ status: "asking", work: true });
    expect(kinds(env.chats)).toEqual(["question"]);
    expect(env.service.view("main").state.status).toBe("asking");
    expect(env.service.view("main", true).state.status).toBe("idle");
  });
});

describe("Construir sessions: turns that hang", () => {
  it("interrupts a silent turn, keeps the request and waits for the owner's retry", async () => {
    const env = world({
      Reintento: async function* () {
        yield init();
        yield say({ type: "text", text: "Retomé." });
        yield done();
      },
      Revisá: async function* (interrupted) {
        yield init();
        while (!interrupted()) await wait(2);
      },
    });
    const session = env.single("main", { silentMs: 1_000 });
    env.service.request("Revisá todo");
    const running = session.tick();
    await until(() => env.seen.length === 1);
    env.advance(2_000);
    session.tick();
    await running;
    const store = env.chats.session("main");
    expect(store.state()).toMatchObject({ status: "error", error: expect.stringContaining("dejó de responder") });
    expect(store.pending().map((message) => message.text)).toEqual(["Revisá todo"]);
    expect(store.messages().at(-1)?.text).toContain("Reintentar");
    expect(kinds(env.chats)).toEqual(["error"]);
    expect(session.tick()).toBeUndefined();

    env.service.request("Reintento ahora");
    await session.tick();
    expect(store.state().status).toBe("idle");
    expect(env.seen.at(-1)).toContain("Lorenzo pidió retomar");
    expect(store.messages().at(-1)?.text).toBe("Retomé.");
  });

  it("lets go of a turn that does not even end when interrupted, so the session is never blocked", async () => {
    const env = world({
      Después: async function* () {
        yield init();
        yield say({ type: "text", text: "Acá estoy." });
        yield done();
      },
      Colgate: async function* () {
        yield init();
        await new Promise(() => {});
      },
    });
    const session = env.single("main", { silentMs: 1_000, abandonMs: 5_000 });
    env.service.request("Colgate");
    session.tick();
    await until(() => env.seen.length === 1);
    env.advance(2_000);
    session.tick();
    expect(session.busy).toBe(true);
    env.advance(6_000);
    session.tick();
    expect(session.busy).toBe(false);
    expect(env.chats.session("main").state().status).toBe("error");

    await env.service.session({ action: "retry", sessionId: "main" });
    env.service.request("Después de eso");
    await session.tick();
    expect(env.chats.session("main").messages().at(-1)?.text).toBe("Acá estoy.");
  });
});

describe("Construir sessions in the runner", () => {
  const blocking = (gate: { open: boolean }): Script =>
    async function* () {
      yield init();
      while (!gate.open) await wait(2);
      yield say({ type: "text", text: "Hecho." });
      yield done();
    };

  it("runs two sessions at once in their own worktrees and queues the third until a slot frees", async () => {
    const gate = { open: false };
    const env = world({ uno: blocking(gate), dos: blocking(gate), tres: blocking(gate) });
    const ids = ["a", "b", "c"].map((name) => env.chats.create({ name }, env.at()));
    env.service.request("uno", undefined, ids[0]);
    env.service.request("dos", undefined, ids[1]);
    env.service.request("tres", undefined, ids[2]);
    const manager = env.manager(2);
    void manager.tick();
    await flush();
    const status = () => ids.map((id) => env.chats.session(id).state().status);
    expect(status()).toEqual(["thinking", "thinking", "queued"]);
    expect(env.service.sessions().map((summary) => summary.status)).toEqual(["thinking", "thinking", "queued"]);
    const worktrees = env.gitCalls.filter(({ args }) => args[0] === "worktree" && args[1] === "add").map(({ args }) => args[4]);
    expect(worktrees.sort()).toEqual([ids[0]!, ids[1]!].map((id) => buildPaths(join(env.root, "work")).session(id)).sort());

    gate.open = true;
    await wait(20);
    await manager.tick();
    expect(status()).toEqual(["idle", "idle", "idle"]);
    expect(env.chats.session(ids[2]!).messages().at(-1)?.text).toBe("Hecho.");
  });

  it("interrupts one session without touching the others, and drops a request still in line", async () => {
    const gate = { open: false };
    const env = world({ uno: async function* (interrupted) { yield init(); while (!interrupted()) await wait(2); }, dos: blocking(gate), tres: blocking(gate) });
    const ids = ["a", "b", "c"].map((name) => env.chats.create({ name }, env.at()));
    env.service.request("uno", undefined, ids[0]);
    env.service.request("dos", undefined, ids[1]);
    env.service.request("tres", undefined, ids[2]);
    const manager = env.manager(2);
    void manager.tick();
    await flush();
    env.service.stop(ids[0]);
    env.service.stop(ids[2]);
    void manager.tick();
    await wait(20);
    void manager.tick();
    await flush();
    expect(env.chats.session(ids[0]!).messages().at(-1)?.text).toBe("Listo, frené.");
    expect(env.chats.session(ids[2]!).messages().at(-1)?.text).toBe("Listo, frené.");
    expect(env.chats.session(ids[2]!).pending()).toEqual([]);
    expect(env.chats.session(ids[1]!).state().status).toBe("thinking");
    gate.open = true;
  });

  it("ends a session: stops it, archives what it had not published and removes its worktree", async () => {
    const env = world({ uno: async function* () { yield init(); yield done(); } }, (args) => (args[0] === "diff" && args.includes("--binary") ? "diff --git a/a.ts b/a.ts\n" : ""));
    const id = env.chats.create({ name: "a" }, env.at());
    env.service.request("uno", undefined, id);
    const manager = env.manager();
    await manager.tick();
    const workspace = env.chats.get(id)!.worktree!;
    expect(existsSync(join(workspace, ".git"))).toBe(true);

    expect(await env.service.session({ action: "end", sessionId: id })).toEqual({ sessionId: id });
    expect(env.service.sessions()).toEqual([]);
    await manager.tick();
    expect(existsSync(workspace)).toBe(false);
    expect(readFileSync(buildPaths(join(env.root, "work")).archive(id), "utf8")).toContain("a.ts");
    expect(env.chats.get(id)).toMatchObject({ archivedAt: expect.any(String) });
    expect(env.chats.get(id)?.worktree).toBeUndefined();
  });

  it("publishes one session at a time and wakes the one that waited when the other's publication ends", async () => {
    const env = world({}, (args) => (args[0] === "diff" && args.includes("--binary") ? "diff --git a/a.ts b/a.ts\n" : args.includes("--name-only") && !args.includes("--diff-filter=U") ? "a.ts\n" : ""));
    const first = env.chats.create({ name: "Primera" }, env.at());
    const second = env.chats.create({ name: "Segunda" }, env.at());
    for (const id of [first, second]) env.chats.session(id).update({ baseCommit: "base123" }, env.at());
    const manager = env.manager();
    await manager.tick();
    const sessions = (manager as unknown as { sessions: Map<string, BuildSession> }).sessions;
    const [one, two] = await Promise.all([sessions.get(first)!.ship({ commitTitle: "feat(a): one", summary: "x" }), sessions.get(second)!.ship({ commitTitle: "feat(b): two", summary: "y" })]);
    expect(one).toContain("Listo:");
    expect(two).toContain("«Primera» está publicando");
    expect(env.chats.session(second).state().publishWaiting).toBe(true);
    expect(env.tasks.readyToPublish()).toHaveLength(1);

    const shipped = env.chats.session(first).state().shipTaskId!;
    const publication = env.tasks.createPublication(shipped, "feat(a): one", env.at())!;
    env.tasks.updatePublication(publication.id, { status: "published", step: "deploy" }, env.at());
    await manager.tick();
    await manager.tick();
    expect(env.chats.session(second).state().publishWaiting).toBe(false);
    expect(env.seen.some((prompt) => prompt.includes("Terminó la publicación de la otra sesión"))).toBe(true);
    expect(kinds(env.chats)).toContain("published");
  });
});

describe("Construir sessions: what reaches the server and what runs once", () => {
  const handlers = (service: BuildChatService): BuildHandlers => ({
    view: (id, legacy) => service.view(id, legacy),
    changes: (id, legacy, rev) => service.changes(id, legacy, rev),
    revision: () => service.revision(),
    watch: () => () => {},
    request: (text, _files, id) => service.request(text, undefined, id),
    stop: (id) => service.stop(id),
    session: (action) => service.session(action),
    repos: () => service.repos(),
    viewed: (id, previous) => service.viewed(id, previous),
  });

  it("keeps a turn running when Construir is hidden or the app closes; interrupting stops only the turn and keeps the session; ending archives it", async () => {
    const env = world({ uno: async function* (interrupted) { yield init(); while (!interrupted()) await wait(2); } }, (args) => (args[0] === "diff" && args.includes("--binary") ? "diff --git a/a.ts b/a.ts\n" : ""));
    const id = env.chats.create({ name: "a" }, env.at());
    const channel = new BuildChannel(handlers(env.service), () => {});
    channel.handle({ type: "build.request", text: "uno", sessionId: id });
    const manager = env.manager();
    void manager.tick();
    await until(() => env.seen.length === 1);

    channel.handle({ type: "build.view", sessionId: null });
    channel.close();
    await manager.tick();
    expect(env.chats.session(id).state()).toMatchObject({ status: "thinking", stopRequested: false });
    expect(env.chats.get(id)?.archivedAt).toBeUndefined();

    const again = new BuildChannel(handlers(env.service), () => {});
    again.handle({ type: "build.stop", sessionId: id });
    void manager.tick();
    await until(() => env.chats.session(id).state().status === "idle");
    expect(env.chats.session(id).messages().at(-1)?.text).toBe("Listo, frené.");
    expect(env.service.sessions().map((session) => session.id)).toEqual([id]);
    const workspace = env.chats.get(id)!.worktree!;
    expect(existsSync(join(workspace, ".git"))).toBe(true);

    again.handle({ type: "build.session", action: "end", sessionId: id });
    await until(() => env.chats.get(id)?.archivedAt !== undefined);
    await manager.tick();
    expect(env.service.sessions()).toEqual([]);
    expect(existsSync(workspace)).toBe(false);
    expect(readFileSync(buildPaths(join(env.root, "work")).archive(id), "utf8")).toContain("a.ts");
    expect(env.chats.session(id).messages().map((message) => message.text)).toContain("uno");
  });

  it("keeps a double tap on an answer once, but takes the same words again once the first were read, and resumes an errored session with them", async () => {
    const env = world({ Azul: async function* () { yield init(); yield say({ type: "text", text: "Uso azul." }); yield done(); } });
    const id = env.chats.create({ name: "a" }, env.at());
    const store = env.chats.session(id);
    env.service.request("Azul", undefined, id);
    env.service.request("Azul", undefined, id);
    expect(store.pending().map((message) => message.text)).toEqual(["Azul"]);
    await env.manager().tick();
    expect(env.seen).toEqual(["Azul"]);

    env.service.request("Azul", undefined, id);
    expect(store.pending().map((message) => message.text)).toEqual(["Azul"]);
    store.update({ status: "error", error: "El turno dejó de responder y lo corté." }, env.at());
    env.service.request("Azul", undefined, id);
    expect(store.state().status).toBe("idle");
    expect(store.pending().map((message) => message.role)).toEqual(["owner", "system"]);
  });

  it("after a runner restart cut a turn, answers the owner's request once, with a note, and never runs a finished turn again", async () => {
    const env = world({ Arreglá: async function* () { yield init(); yield say({ type: "text", text: "Retomé y terminé." }); yield done(); } });
    const id = env.chats.create({ name: "a" }, env.at());
    env.service.request("Arreglá el botón", undefined, id);
    env.chats.session(id).update({ status: "working", work: true, turnStartedAt: env.at().toISOString() }, env.at());

    const restarted = env.manager();
    restarted.start();
    await until(() => env.chats.session(id).state().status === "idle" && env.seen.length === 1);
    await restarted.tick();
    await restarted.tick();
    await restarted.stop();
    expect(env.seen).toHaveLength(1);
    expect(env.seen[0]).toContain("La sesión se reinició");
    expect(env.seen[0]).toContain("Arreglá el botón");
    expect(env.chats.session(id).pending()).toEqual([]);
    expect(env.chats.session(id).messages().map((message) => message.text)).toEqual(["Arreglá el botón", "Retomé y terminé."]);

    const again = env.manager();
    again.start();
    await again.tick();
    await again.stop();
    expect(env.seen).toHaveLength(1);
  });

  it("never shows a question waiting in line on the Live Activity, even right after real work in the same session", async () => {
    const gate = { open: false };
    const hold: Script = async function* () { yield init(); while (!gate.open) await wait(2); yield done(); };
    const env = world({ uno: hold, dos: hold, "¿Qué": async function* () { yield init(); yield say({ type: "text", text: "Esto." }); yield done(); } });
    const [busyOne, busyTwo, asked] = ["a", "b", "c"].map((name) => env.chats.create({ name }, env.at()));
    env.chats.session(asked!).update({ work: true, status: "idle" }, env.at());
    env.service.request("uno", undefined, busyOne);
    env.service.request("dos", undefined, busyTwo);
    const manager = env.manager(2);
    void manager.tick();
    await until(() => env.seen.length === 2);
    env.service.request("¿Qué cambió?", undefined, asked);
    await Promise.race([manager.tick(), wait(20)]);

    expect(env.chats.session(asked!).state()).toMatchObject({ status: "queued", work: false });
    expect(env.service.sessions().find((session) => session.id === asked)).toMatchObject({ status: "queued", work: false });
    expect(env.service.glance()).toMatchObject({ queued: false });
    gate.open = true;
    await wait(20);
    await manager.tick();
    expect(env.chats.session(asked!).messages().at(-1)?.text).toBe("Esto.");
    expect(kinds(env.chats)).toEqual([]);
  });
});

describe("Construir sessions on the server", () => {
  it("moves the old single conversation into its first session, with its history and provider session", () => {
    const db = openDatabase(":memory:");
    migrate(db, workMigrations.slice(0, 10));
    db.prepare("INSERT INTO build_state (id, session_id, status, base_commit, updated_at) VALUES (1, 'claude-session', 'idle', 'abc', '2026-12-17T10:00:00Z')").run();
    db.prepare("INSERT INTO build_messages (role, text, handled, created_at, rev) VALUES ('owner', 'Hola', 1, '2026-12-17T09:00:00Z', 1), ('assistant', 'Qué tal', 1, '2026-12-17T09:00:01Z', 2), ('owner', 'Pendiente', 0, '2026-12-17T09:00:02Z', 3)").run();
    migrate(db, workMigrations);
    const chats = new BuildChatStore(db);
    expect(chats.active()).toEqual([expect.objectContaining({ id: "main", name: "Construir", project: "jarvis" })]);
    const store = chats.session("main");
    expect(store.state()).toMatchObject({ sessionId: "claude-session", baseCommit: "abc", status: "idle" });
    expect(store.messages().map((message) => message.text)).toEqual(["Hola", "Qué tal", "Pendiente"]);
    expect(store.pending().map((message) => message.text)).toEqual(["Pendiente"]);
    expect(store.post("owner", "Nuevo", new Date())).toBeGreaterThan(3);
    expect(chats.revision()).toBeGreaterThan(3);
  });

  it("makes the first session from old messages even without a saved state, and none from an empty Construir", () => {
    const empty = openDatabase(":memory:");
    migrate(empty, workMigrations);
    expect(new BuildChatStore(empty).active()).toEqual([]);
    const db = openDatabase(":memory:");
    migrate(db, workMigrations.slice(0, 10));
    db.prepare("INSERT INTO build_messages (role, text, handled, created_at, rev) VALUES ('owner', 'Hola', 1, '2026-12-17T09:00:00Z', 1)").run();
    migrate(db, workMigrations);
    expect(new BuildChatStore(db).session("main").messages().map((message) => message.text)).toEqual(["Hola"]);
  });

  it("notifies only when the owner is not looking at the session, and never says what it is about", () => {
    const db = openMigratedDatabase(":memory:", migrations);
    const env = world();
    const notifier = new BuildNotifier(db, env.chats);
    const watched = env.chats.create({ name: "Mirada" }, env.at());
    const away = env.chats.create({ name: "Secreto del dueño" }, env.at());
    env.service.viewed(watched);
    env.chats.session(watched).notify("done", env.at());
    env.chats.session(away).notify("question", env.at());
    expect(notifier.runOnce(env.at())).toBe(1);
    const pushes = db.prepare("SELECT payload_json FROM outbox WHERE kind = 'push'").all() as { payload_json: string }[];
    expect(pushes).toHaveLength(1);
    expect(JSON.parse(pushes[0]!.payload_json)).toMatchObject({ body: "Construir necesita una respuesta tuya para seguir.", url: "/construir", category: "agents" });
    expect(pushes[0]!.payload_json).not.toContain("Secreto");
    expect(notifier.runOnce(env.at())).toBe(0);

    env.advance(60_000);
    env.chats.session(watched).notify("published", env.at());
    expect(notifier.runOnce(env.at())).toBe(1);
  });

  it("shows the Live Activity only the session doing real work, in the statuses the iPhone knows", () => {
    const env = world();
    const question = env.chats.create({ name: "Pregunta" }, env.at());
    env.chats.session(question).update({ status: "thinking" }, env.at());
    expect(env.service.glance()).toEqual({ state: { status: "idle", steps: [] }, queued: false });
    const work = env.chats.create({ name: "Trabajo" }, env.at());
    env.chats.session(work).update({ status: "working", work: true, activity: "Escribiendo el cambio…" }, env.at());
    expect(env.service.glance()).toEqual({ state: expect.objectContaining({ status: "working", activity: "Escribiendo el cambio…" }), queued: false });
    env.chats.session(work).update({ status: "queued" }, env.at());
    expect(env.service.glance()).toMatchObject({ state: { status: "idle" }, queued: true });
  });

  it("watches once for the whole server and calls listeners only when something moved", () => {
    let version = "1";
    const watch = new BuildWatch(() => version, 60_000);
    const calls: string[] = [];
    const stop = watch.subscribe(() => calls.push("a"));
    watch.subscribe(() => calls.push("b"));
    watch.check();
    expect(calls).toEqual([]);
    version = "2";
    watch.check();
    stop();
    version = "3";
    watch.check();
    expect(calls).toEqual(["a", "b", "b"]);
    expect(watch.stats).toEqual({ checks: 3, changes: 2 });
  });
});
