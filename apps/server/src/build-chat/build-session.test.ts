import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanUseTool, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { TaskStore } from "../tasks/task-store.js";
import { WorkLayout } from "../tasks/workspace.js";
import type { OpsSpool } from "../ops/server-ops.js";
import type { AgentBackend, AgentRunRequest } from "../tasks/agent-backend.js";
import { CodexAgentBackend } from "../tasks/codex-agent-backend.js";
import { AgentProviderHealth } from "../tasks/provider-health.js";
import type { ProviderSettings } from "../runtime/provider-router.js";
import { ClaudeAccounts, ORIGINAL_ACCOUNT } from "../runtime/claude-accounts.js";
import { BuildChatService } from "./build-chat-service.js";
import { BuildChatStore } from "./build-chat-store.js";
import { allowEverything, buildOperationId, BuildSession, describeTool, runsInBackground, type BuildSessionDeps } from "./build-session.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Script = (interrupted: () => boolean) => AsyncGenerator<SDKMessage>;
type Prompt = string | AsyncIterable<SDKUserMessage>;

/**
 * A fake `query`: it reads the turn's first message before running the script, then keeps reading
 * what the session folds into the turn, into `received`. Like the SDK, an interrupt makes it throw.
 */
function fakeQuery(scripts: (Script | AsyncGenerator<SDKMessage>)[], prompts: string[], received: string[][], interrupted: { value: boolean }) {
  return ((input: { prompt: Prompt }) => {
    interrupted.value = false;
    const index = received.length;
    const inbox: string[] = [];
    received.push(inbox);
    const script = scripts[index] ?? (async function* () {})();
    async function* run() {
      if (typeof input.prompt === "string") inbox.push(input.prompt);
      else {
        const messages = input.prompt[Symbol.asyncIterator]();
        const read = async () => {
          const next = await messages.next();
          if (!next.done) inbox.push(String(next.value.message.content));
          return !next.done;
        };
        await read();
        void (async () => { while (await read()); })();
      }
      prompts[index] = inbox[0] ?? "";
      for await (const message of (typeof script === "function" ? script(() => interrupted.value) : script) as AsyncGenerator<SDKMessage>) {
        if (interrupted.value) break;
        yield message;
      }
      if (interrupted.value) throw new Error("Claude Code process aborted by user");
    }
    return Object.assign(run(), { interrupt: async () => void (interrupted.value = true) }) as unknown as Query;
  }) as never;
}

const init = (session = "s1") => ({ type: "system", subtype: "init", session_id: session, model: "claude-sonnet-5-5" }) as unknown as SDKMessage;
const say = (...content: object[]) => ({ type: "assistant", parent_tool_use_id: null, message: { content } }) as unknown as SDKMessage;
const done = () => ({ type: "result", subtype: "success", session_id: "s1" }) as unknown as SDKMessage;
const partial = (event: object, parent: string | null = null) => ({ type: "stream_event", parent_tool_use_id: parent, event }) as unknown as SDKMessage;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const loginRefusal = { type: "assistant", parent_tool_use_id: null, error: "authentication_failed", message: { content: [{ type: "text", text: "Invalid API key · Please run /login" }] } } as unknown as SDKMessage;

function setup(scripts: Script[], diff = "diff --git a/a b/a\n", extra: Partial<BuildSessionDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), "jarvis-construir-"));
  dirs.push(root);
  const db = openMigratedDatabase(":memory:", workMigrations);
  const chats = new BuildChatStore(db);
  const tasks = new TaskStore(db);
  const layout = new WorkLayout(join(root, "work"));
  const workspace = join(root, "work", "build", "repo");
  const mirror = join(root, "work", "build-git", "jarvis.git");
  let now = new Date("2026-11-28T10:00:00Z");
  chats.create({ id: "main", name: "Construir" }, now);
  const store = chats.session("main");
  const prompts: string[] = [];
  const received: string[][] = [];
  const gitCalls: string[][] = [];
  const queryFn = fakeQuery(scripts, prompts, received, { value: false });
  const git = async (args: string[]) => {
    gitCalls.push(args);
    if (args[0] === "clone") mkdirSync(mirror, { recursive: true });
    if (args[0] === "worktree" && args[1] === "add") mkdirSync(join(workspace, ".git"), { recursive: true });
    if (args[0] === "rev-parse") return "base123\n";
    if (args[0] === "diff" && args.includes("--binary")) return diff;
    if (args[0] === "diff" && args.includes("--diff-filter=U")) return "";
    if (args[0] === "diff" && args.includes("--name-only")) return "apps/web/a.ts\n";
    if (args[0] === "diff" && args.includes("--stat")) return " 1 file changed\n";
    return "";
  };
  const log = { info: () => {}, warn: () => {} };
  const session = new BuildSession({
    store,
    tasks,
    layout,
    workspace,
    mirror,
    projectDir: join(root, "work", "projects", "jarvis"),
    model: "claude-sonnet-5-5",
    reviewerModel: "claude-sonnet-5-5",
    env: {},
    log,
    timezone: "America/Argentina/Buenos_Aires",
    now: () => now,
    queryFn,
    git,
    ...extra,
  });
  tasks.beat(now, {});
  const service = new BuildChatService(chats, tasks, () => now);
  const visible = () => store.messages().map((message) => `${message.role}: ${message.text}`);
  return { db, chats, store, tasks, session, service, prompts, received, gitCalls, visible, workspace, advance: (ms: number) => (now = new Date(now.getTime() + ms)), at: () => now };
}

describe("Construir as a conversation", () => {
  it("names the tab from the agent and never overwrites the owner's own name", () => {
    const env = setup([]);
    env.chats.rename("main", "Sesión 1", env.at());
    expect(env.session.setName("«Nombrar sesiones solas.»")).toContain("Listo");
    expect(env.store.name()).toBe("Nombrar sesiones solas");
    expect(env.session.setName("Un nombre demasiado largo para una pestaña")).toContain("muy largo");
    expect(env.session.setName("Otro tema")).toContain("Listo");
    env.chats.rename("main", "Mi nombre", env.at());
    expect(env.session.setName("Pisar nombre")).toContain("propio nombre");
    expect(env.store.name()).toBe("Mi nombre");
  });

  it("answers the owner, keeps its steps as the progress bar and never shows its notes", async () => {
    const env = setup([
      async function* () {
        yield init();
        yield say({ type: "tool_use", name: "TodoWrite", input: { todos: [{ content: "Agregar el botón", activeForm: "Agregando el botón", status: "in_progress" }, { content: "Publicar", status: "pending" }] } });
        yield say({ type: "tool_use", name: "Bash", input: { command: "pnpm check" } });
        yield { type: "assistant", parent_tool_use_id: "t1", message: { content: [{ type: "text", text: "nota interna del revisor" }] } } as unknown as SDKMessage;
        yield say({ type: "text", text: "Ya está el botón." });
        yield done();
      },
    ]);
    env.service.request("Agregá un botón para repetir");
    await env.session.tick();

    expect(env.visible()).toEqual(["owner: Agregá un botón para repetir", "assistant: Ya está el botón."]);
    expect(env.store.state()).toMatchObject({ sessionId: "s1", status: "idle", todos: [{ content: "Agregar el botón", status: "in_progress" }, { content: "Publicar" }] });
    expect(env.service.view().state.steps).toEqual([
      { text: "Agregando el botón", status: "in_progress" },
      { text: "Publicar", status: "pending" },
    ]);
    expect(env.gitCalls[0]?.[0]).toBe("clone");
    expect(env.store.state().baseCommit).toBe("base123");
    expect(env.store.pending()).toEqual([]);
  });

  it("starts a new request with a clean bar even when the last one left steps unfinished", async () => {
    const seen: unknown[] = [];
    const env = setup([
      async function* () {
        yield init();
        yield say({ type: "tool_use", name: "TodoWrite", input: { todos: [{ content: "Hacer el cambio", status: "completed" }, { content: "Publicar", status: "in_progress" }] } });
        yield say({ type: "text", text: "Listo." });
        yield done();
      },
      async function* () {
        seen.push(env.service.view().state.steps);
        yield init();
        yield say({ type: "text", text: "Otra cosa." });
        yield done();
      },
    ]);
    env.service.request("Primero");
    await env.session.tick();
    expect(env.service.view().state.steps).toHaveLength(2);
    env.service.request("Segundo");
    await env.session.tick();
    expect(seen).toEqual([[]]);
  });

  it("starts a new request with a clean bar, without the finished steps of the last one", async () => {
    const seen: unknown[] = [];
    const env = setup([
      async function* () {
        yield init();
        yield say({ type: "tool_use", name: "TodoWrite", input: { todos: [{ content: "Hacer el cambio", status: "completed" }] } });
        yield say({ type: "text", text: "Listo." });
        yield done();
      },
      async function* () {
        seen.push(env.service.view().state.steps);
        yield init();
        yield say({ type: "text", text: "Otra cosa." });
        yield done();
      },
    ]);
    env.service.request("Primero");
    await env.session.tick();
    expect(env.service.view().state.steps).toEqual([{ text: "Hacer el cambio", status: "completed" }]);
    env.service.request("Segundo");
    await env.session.tick();
    expect(seen).toEqual([[]]);
  });

  it("tells the agent where the files the owner sent are, and shows their names to the owner", async () => {
    const env = setup([
      async function* () {
        yield init();
        yield say({ type: "text", text: "Los leí." });
        yield done();
      },
    ]);
    env.store.post("owner", "Armá esto con el PDF", env.at(), { files: { dir: "build/inbox/123-abc", names: ["diseño.pdf", "logo.png"] } });
    await env.session.tick();
    expect(env.prompts[0]).toContain("Armá esto con el PDF");
    expect(env.prompts[0]).toContain("estos archivos en ");
    expect(env.prompts[0]).toContain("build/inbox/123-abc: diseño.pdf, logo.png");
    expect(env.service.view().messages[0]).toMatchObject({ role: "owner", files: ["diseño.pdf", "logo.png"] });
  });

  it("shows the answer while it is written, as one message the finished text then replaces", async () => {
    const seen: string[][] = [];
    const env = setup([
      async function* () {
        yield init();
        yield partial({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
        yield partial({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Ya " } });
        seen.push(env.visible());
        yield partial({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "está" } });
        yield partial({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, "t1");
        yield partial({ type: "content_block_stop", index: 0 });
        seen.push(env.visible());
        yield say({ type: "text", text: "Ya está, lo dejé andando." });
        yield done();
      },
    ]);
    env.service.request("¿Anda?");
    await env.session.tick();

    expect(seen).toEqual([
      ["owner: ¿Anda?", "assistant: Ya"],
      ["owner: ¿Anda?", "assistant: Ya está"],
    ]);
    expect(env.visible()).toEqual(["owner: ¿Anda?", "assistant: Ya está, lo dejé andando."]);
  });

  it("folds what the owner writes while it works into the running turn, like Claude Code", async () => {
    const env = setup([
      async function* () {
        yield init();
        env.service.request("Y que sea azul");
        void env.session.tick();
        await flush();
        yield say({ type: "text", text: "Hecho, y en azul." });
        yield done();
      },
    ]);
    env.service.request("Agregá un botón");
    await env.session.tick();

    expect(env.received).toEqual([["Agregá un botón", "Y que sea azul"]]);
    expect(env.store.pending()).toEqual([]);
    expect(env.visible()).toEqual(["owner: Agregá un botón", "owner: Y que sea azul", "assistant: Hecho, y en azul."]);
  });

  it("keeps the turn open while Claude has queued sends, and leaves later messages for the next turn", async () => {
    const result = (queued: number) => ({ type: "result", subtype: "success", session_id: "s1", queued_turn_count: queued }) as unknown as SDKMessage;
    const env = setup([
      async function* () {
        yield init();
        yield result(1);
        env.service.request("Una cosa más");
        void env.session.tick();
        await flush();
        yield say({ type: "text", text: "Listo lo otro." });
        yield result(0);
        env.service.request("Y después esto");
        void env.session.tick();
        await flush();
      },
      async function* () {
        yield init();
        yield say({ type: "text", text: "También." });
        yield done();
      },
    ]);
    env.service.request("Primero");
    await env.session.tick();
    expect(env.received[0]).toEqual(["Primero", "Una cosa más"]);
    expect(env.store.pending().map((message) => message.text)).toEqual(["Y después esto"]);

    await env.session.tick();
    expect(env.received[1]).toEqual(["Y después esto"]);
    expect(env.store.pending()).toEqual([]);
  });

  it("asks with answers to tap and waits for the owner's reply as the next message", async () => {
    let options: { includePartialMessages?: boolean } = {};
    const env = setup([]);
    (env.session as unknown as { deps: { queryFn: unknown } }).deps.queryFn = (input: { options: typeof options }) => {
      options = input.options;
      return Object.assign((async function* () {})(), { interrupt: async () => {} });
    };
    env.service.request("Cambiá el color");
    await env.session.tick();
    expect(options.includePartialMessages).toBe(true);

    expect(env.session.ask("¿De qué color lo querés?", ["Azul", " Rojo "])).toContain("Terminá el turno");
    expect(env.service.view().messages.at(-1)).toMatchObject({ role: "assistant", text: "¿De qué color lo querés?", options: ["Azul", "Rojo"] });
  });

  it("asks with several answers to pick and keeps the question open after a reload", () => {
    const env = setup([]);
    env.session.ask("¿Qué secciones cambio?", ["Agenda", "Chat", "Construir"], true);
    const reloaded = new BuildChatStore(env.db).session("main");
    expect(reloaded.messages().at(-1)).toMatchObject({ role: "assistant", options: ["Agenda", "Chat", "Construir"], multiple: true });
    expect(new BuildChatService(env.chats, env.tasks, env.at).view().messages.at(-1)).toMatchObject({ options: ["Agenda", "Chat", "Construir"], multiple: true });
    env.session.ask("¿De qué color?", ["Azul", "Rojo"]);
    expect(env.store.messages().at(-1)?.multiple).toBeUndefined();
    expect(env.chats.notices(0).map((notice) => notice.kind)).toEqual(["question"]);
  });

  it("takes an answer once, however many times the owner taps it", () => {
    const env = setup([]);
    env.session.ask("¿De qué color?", ["Azul", "Rojo"]);
    const question = env.store.messages().at(-1)!.id;
    env.service.request("Azul", undefined, "main", question);
    env.service.request("Rojo", undefined, "main", question);
    env.service.request("Azul", undefined, "main", question);
    expect(env.visible().slice(-2)).toEqual(["assistant: ¿De qué color?", "owner: Azul"]);
    env.service.request("Ahora hacelo más grande", undefined, "main");
    expect(env.visible().at(-1)).toBe("owner: Ahora hacelo más grande");
  });

  it("shows Claude Code's own questions in Construir and ends the turn to wait for the answer", async () => {
    let refusal: unknown;
    const env = setup([]);
    (env.session as unknown as { deps: { queryFn: unknown } }).deps.queryFn = (input: { options: { canUseTool: CanUseTool } }) => {
      const ask = async function* () {
        yield init();
        yield say({ type: "tool_use", id: "q1", name: "AskUserQuestion", input: {} });
        refusal = await input.options.canUseTool("AskUserQuestion", {
          questions: [
            { question: "¿Qué estilo?", header: "Estilo", options: [{ label: "Sobrio", description: "Pocos colores" }, { label: "Llamativo" }], multiSelect: false },
            { question: "¿Qué pantallas?", header: "Pantallas", options: [{ label: "Chat" }, { label: "Agenda" }, { label: "Construir" }], multiSelect: true },
          ],
        }, { signal: new AbortController().signal, toolUseID: "q1" } as never);
        yield done();
      };
      return Object.assign(ask(), { interrupt: async () => {} });
    };
    env.store.update({ work: true }, env.at());
    env.service.request("Rediseñá la app");
    await env.session.tick();

    expect(refusal).toMatchObject({ behavior: "deny", message: expect.stringContaining("Terminá el turno") });
    const [style, screens] = env.store.messages().slice(-2);
    expect(style).toMatchObject({ role: "assistant", text: "¿Qué estilo?\n\n- **Sobrio**: Pocos colores", options: ["Sobrio", "Llamativo"] });
    expect(style?.multiple).toBeUndefined();
    expect(screens).toMatchObject({ role: "assistant", text: "¿Qué pantallas?", options: ["Chat", "Agenda", "Construir"], multiple: true });
    expect(env.store.state().status).toBe("asking");
    expect(env.chats.notices(0).map((notice) => notice.kind)).toEqual(["question"]);
    expect(env.store.messages().some((message) => message.role === "tool")).toBe(false);
    expect(await env.session.permissions("AskUserQuestion", { questions: "?" }, { signal: new AbortController().signal, toolUseID: "q2" } as never)).toMatchObject({ behavior: "deny", message: expect.stringContaining("mcp__jarvis__preguntar") });
  });

  it("serves only what changed since a revision, including a message rewritten in place", () => {
    const env = setup([]);
    env.service.request("Hola");
    const id = env.store.post("assistant", "Ya", env.at());
    const seen = env.service.revision();
    const version = env.service.version();
    expect(env.service.changes("main", false, seen).messages).toEqual([]);

    env.store.edit(id, "Ya está");
    expect(env.service.revision()).toBeGreaterThan(seen);
    expect(env.service.changes("main", false, seen).messages).toEqual([expect.objectContaining({ id, text: "Ya está" })]);

    env.store.update({ status: "working", activity: "Corriendo los chequeos…" }, env.at());
    expect(env.service.version()).not.toBe(version);
  });

  it("grants every permission the session asks for and runs commands without a sandbox", async () => {
    let options: { canUseTool?: unknown; sandbox?: { enabled: boolean }; permissionMode?: string } = {};
    const env = setup([]);
    (env.session as unknown as { deps: { queryFn: unknown } }).deps.queryFn = (input: { options: typeof options }) => {
      options = input.options;
      return Object.assign((async function* () {})(), { interrupt: async () => {} });
    };
    env.service.request("Cambiá algo");
    await env.session.tick();
    expect(options.canUseTool).toBe(env.session.permissions);
    expect(options.sandbox).toEqual({ enabled: false });
    const signal = new AbortController().signal;
    expect(await env.session.permissions("Bash", { command: "rm -rf build" }, { signal, toolUseID: "t1" } as never)).toEqual({ behavior: "allow", updatedInput: { command: "rm -rf build" } });
    expect(await allowEverything("Edit", { file_path: "apps/web/src/a.ts" }, { signal, toolUseID: "t1" } as never)).toEqual({ behavior: "allow", updatedInput: { file_path: "apps/web/src/a.ts" } });
  });

  it("refuses work that outlives the turn, because its notice would reach a closed permission channel", async () => {
    const signal = new AbortController().signal;
    const ask = (tool: string, input: Record<string, unknown>) => allowEverything(tool, input, { signal, toolUseID: "t1" } as never);
    expect(runsInBackground("Bash", { command: "pnpm check", run_in_background: true })).toBe(true);
    expect(runsInBackground("Bash", { command: "pnpm check", timeout: 600000 })).toBe(false);
    expect(runsInBackground("Agent", { subagent_type: "revisor" })).toBe(false);
    expect(runsInBackground("Agent", { subagent_type: "revisor", isolation: "remote" })).toBe(true);
    expect(runsInBackground("Monitor", {})).toBe(true);
    expect(await ask("Bash", { command: "ls", run_in_background: true })).toMatchObject({ behavior: "deny", message: expect.stringContaining("run_in_background: false") });
    expect(await ask("Agent", { subagent_type: "revisor" })).toEqual({ behavior: "allow", updatedInput: { subagent_type: "revisor", run_in_background: false } });
    expect(await ask("Task", { description: "x", model: "opus", run_in_background: true })).toEqual({ behavior: "allow", updatedInput: { description: "x", run_in_background: false } });
    expect(await ask("Agent", { description: "x", model: "haiku" })).toMatchObject({ updatedInput: { model: "haiku", run_in_background: false } });
    expect(await ask("Edit", { file_path: "a.ts" })).toMatchObject({ behavior: "allow" });
  });

  it("shows the steps it reports with its own tool as the progress bar", () => {
    const env = setup([]);
    env.session.setSteps([
      { text: "Leer cómo se vincula WhatsApp", status: "completed" },
      { text: "Agregar el botón Vincular", status: "in_progress" },
      { text: "Publicar", status: "pending" },
    ]);
    expect(env.service.view().state).toMatchObject({ activity: "Agregar el botón Vincular", steps: [{ status: "completed" }, { text: "Agregar el botón Vincular", status: "in_progress" }, { status: "pending" }] });
  });

  it("tells Claude to answer the owner first when it reports steps without having written anything", async () => {
    const steps = [{ text: "Agregar el botón", status: "in_progress" as const }];
    const answers: string[] = [];
    const env = setup([
      async function* () {
        yield init();
        answers.push(env.session.setSteps(steps));
        yield say({ type: "text", text: "Entendí: un botón azul en la pantalla principal." });
        answers.push(env.session.setSteps(steps));
        yield done();
      },
    ]);
    env.service.request("Agregá un botón");
    await env.session.tick();

    expect(answers[0]).toContain("Todavía no le escribiste nada a Lorenzo");
    expect(answers[1]).toBe("Listo, la barra está al día.");
    expect(env.session.setSteps(steps)).toBe("Listo, la barra está al día.");
  });

  it("describes what it does in plain words", () => {
    expect(describeTool("Bash", { command: "pnpm --filter @jarvis/server test" })).toBe("Corriendo los chequeos…");
    expect(describeTool("Agent", { subagent_type: "revisor" })).toBe("El revisor está mirando el cambio…");
    expect(describeTool("Edit", { file_path: "/secret/path.ts" })).toBe("Escribiendo el cambio…");
  });

  it("waits for the plan to reset when Claude refuses, then goes on by itself", async () => {
    const reset = Date.parse("2026-11-28T14:00:00Z") / 1000;
    const env = setup([
      async function* () {
        yield init();
        yield { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: reset } } as unknown as SDKMessage;
      },
      async function* () {
        yield init();
        yield say({ type: "text", text: "Sigo." });
      },
    ]);
    env.service.request("Hacé algo largo");
    await env.session.tick();
    expect(env.store.state()).toMatchObject({ status: "waiting", resumeAt: "2026-11-28T14:00:00.000Z" });
    expect(env.visible().at(-1)).toBe("assistant: Se terminó el uso del plan de Claude. Sigo solo a las 11:00 del sábado.");
    expect(env.store.pending().some((message) => message.role === "owner" && message.text === "Hacé algo largo")).toBe(true);

    await env.session.tick();
    expect(env.prompts).toHaveLength(1);
    env.advance(4 * 3_600_000 + 1000);
    await env.session.tick();
    expect(env.prompts[1]).toContain("[Aviso del sistema] Se renovó el uso del plan");
    expect(env.prompts[1]).toContain("Hacé algo largo");
    expect(env.visible().at(-1)).toBe("assistant: Sigo.");
  });

  it("backs off after repeated internal failures without dropping or hot-looping the request", async () => {
    const broken = async function* (): AsyncGenerator<SDKMessage> { yield init(); throw new Error("internal JARVIS failure"); };
    const env = setup([broken, broken, broken, broken]);
    env.service.request("Conservá esta tarea");
    for (let attempt = 0; attempt < 4; attempt++) {
      await env.session.tick();
      if (attempt < 3) env.advance(60_001);
    }
    expect(env.prompts).toHaveLength(4);
    expect(env.store.state()).toMatchObject({ status: "waiting" });
    expect(env.store.pending().some((message) => message.role === "owner" && message.text === "Conservá esta tarea")).toBe(true);
    await env.session.tick();
    expect(env.prompts).toHaveLength(4);
    expect(env.visible().at(-1)).toContain("voy a reintentarlo más tarde");
  });

  it("publishes through a reviewed-and-ready task, one at a time, and tells the agent how it went", async () => {
    const env = setup([]);
    env.store.update({ baseCommit: "base123" }, env.at());
    expect(await env.session.ship({ commitTitle: "Agregá un botón", summary: "x" })).toContain("Conventional Commit");
    expect(await env.session.ship({ commitTitle: "feat(web): add a repeat button", summary: "Un botón para repetir la última respuesta." })).toContain("publicador");
    expect(await env.session.ship({ commitTitle: "feat(web): another", summary: "y" })).toContain("en curso");

    const taskId = env.store.state().shipTaskId!;
    const task = env.tasks.require(taskId);
    expect(task).toMatchObject({ status: "ready", project: "jarvis", source: "build-chat", kind: "internal", report: { commitTitle: "feat(web): add a repeat button" } });
    expect(readFileSync(task.evidence!.diffPath, "utf8")).toBe("diff --git a/a b/a\n");
    expect(env.tasks.readyToPublish().map((ready) => ready.id)).toEqual([taskId]);

    const publication = env.tasks.createPublication(taskId, "feat(web): add a repeat button", env.at())!;
    expect(env.service.view().state.publication).toMatchObject({ status: "queued", title: "feat(web): add a repeat button" });
    env.tasks.updatePublication(publication.id, { status: "published", step: "deploy", commitSha: "abc1234def" }, env.at());
    mkdirSync(join(env.workspace, ".git"), { recursive: true });
    await env.session.tick();
    expect(env.prompts.at(-1)).toBe("[Aviso del sistema] La publicación «feat(web): add a repeat button» terminó bien: ya está en producción (commit abc1234).");
    expect(env.gitCalls.some((args) => args[0] === "fetch")).toBe(true);
    expect(env.store.state()).toMatchObject({ resetNeeded: false, reportedTaskId: taskId });
    expect(env.service.view().state.publication).toBeUndefined();
  });

  it("does not imply that native iPhone changes are installed when the server deploy succeeds", async () => {
    const env = setup([]);
    env.store.update({ baseCommit: "base123" }, env.at());
    await env.session.ship({ commitTitle: "feat(ios): add a native browser", summary: "Navegador del iPhone" });
    const taskId = env.store.state().shipTaskId!;
    const task = env.tasks.require(taskId);
    env.tasks.update(taskId, { evidence: { ...task.evidence!, changedFiles: ["apps/ios/ios/App/App/MarketBrowser.swift"] } }, env.at());
    const publication = env.tasks.createPublication(taskId, "feat(ios): add a native browser", env.at())!;
    env.tasks.updatePublication(publication.id, { status: "published", step: "deploy", commitSha: "abc1234def" }, env.at());
    mkdirSync(join(env.workspace, ".git"), { recursive: true });
    await env.session.tick();
    expect(env.prompts.at(-1)).toContain("No se confirmó su llegada a TestFlight");
    expect(env.prompts.at(-1)).toContain("todavía no está instalado");
  });

  it("defers automatic notices until the owner answers a pending question", () => {
    const { store, at } = setup([]);
    store.post("assistant", "¿Cuál?", at(), { options: ["A", "B"] });
    expect(store.postNotice("Aviso", at())).toBe(false);
    expect(store.messages().at(-1)?.options).toEqual(["A", "B"]);
    store.post("owner", "A", at());
    expect(store.postNotice("Aviso", at())).toBe(true);
    expect(store.messages().at(-1)?.text).toBe("Aviso");
  });

  it("sends a failed publication back to the agent, and gives up after three in a row", async () => {
    const env = setup([]);
    env.store.update({ baseCommit: "base123" }, env.at());
    const fail = async () => {
      await env.session.ship({ commitTitle: "fix(web): repair the button", summary: "z" });
      const publication = env.tasks.createPublication(env.store.state().shipTaskId!, "fix(web): repair the button", env.at())!;
      env.tasks.updatePublication(publication.id, { status: "failed", step: "checks", message: "lint falló" }, env.at());
      await env.session.tick();
    };
    await fail();
    expect(env.prompts.at(-1)).toBe("[Aviso del sistema] La publicación «fix(web): repair the button» falló en el paso checks: lint falló. Revisá el motivo, arreglalo y volvé a publicar.");
    await fail();
    await fail();
    expect(env.prompts).toHaveLength(2);
    expect(env.visible().at(-1)).toContain("No pude publicarlo después de 3 intentos");
  });

  it("refuses to publish nothing", async () => {
    const env = setup([], "");
    env.store.update({ baseCommit: "base123" }, env.at());
    expect(await env.session.ship({ commitTitle: "feat(web): nothing", summary: "-" })).toBe("No hay cambios para publicar.");
  });

  it("stops when the owner asks, and says so", async () => {
    const env = setup([
      async function* (interrupted) {
        yield init();
        while (!interrupted()) await new Promise((resolve) => setTimeout(resolve, 2));
      },
    ]);
    env.service.request("Hacé algo");
    const running = env.session.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
    env.service.stop();
    void env.session.tick();
    await running;
    expect(env.visible().at(-1)).toBe("assistant: Listo, frené.");
    expect(env.store.state()).toMatchObject({ status: "idle", stopRequested: false });
  });

  it("stops a running Claude turn that the SDK ends by throwing, without a retry, a failover or a notice", async () => {
    const calls: AgentRunRequest[] = [];
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      calls.push(request);
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-1", output: { answer: "Sigo yo." } };
    } };
    const automatic: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true };
    const env = setup([
      async function* (interrupted) {
        yield init();
        yield say({ type: "tool_use", id: "b1", name: "Bash", input: { command: "pnpm check" } });
        while (!interrupted()) await new Promise((resolve) => setTimeout(resolve, 2));
      },
    ], undefined, { backends: { codex: backend }, providerSettings: () => automatic });
    env.store.update({ work: true }, env.at());
    env.service.request("Hacé algo largo");
    const running = env.session.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
    env.service.stop();
    void env.session.tick();
    await running;

    expect(calls).toEqual([]);
    expect(env.visible().at(-1)).toBe("assistant: Listo, frené.");
    expect(env.visible().some((line) => line.includes("se cortó"))).toBe(false);
    expect(env.store.state()).toMatchObject({ status: "idle", stopRequested: false });
    expect(env.store.state().resumeAt).toBeUndefined();
    expect(env.store.pending()).toEqual([]);
    expect(env.chats.notices(0)).toEqual([]);
    await env.session.tick();
    expect(env.prompts).toHaveLength(1);
  });

  it("picks up after a restart that cut a turn, and shows the runner as off when it stops beating", async () => {
    const env = setup([
      async function* () {
        yield init();
        yield say({ type: "text", text: "Retomo." });
      },
    ]);
    env.store.update({ status: "working", baseCommit: "base123" }, env.at());
    mkdirSync(join(env.workspace, ".git"), { recursive: true });
    env.session.start();
    await env.session.stop();
    expect(env.prompts[0]).toContain("La sesión se reinició");
    expect(existsSync(join(env.workspace, ".git"))).toBe(true);
    env.advance(5 * 60_000);
    expect(env.service.view().state.status).toBe("offline");
  });
});

describe("Construir with Codex", () => {
  const codexOnly: ProviderSettings = { mode: "codex", primary: "codex", claudeEnabled: true, codexEnabled: true };
  const automatic: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true };

  it("uses one stable host-operation id for replay of the same owner request", () => {
    const input = { accion: "reiniciar", servicio: "server" };
    expect(buildOperationId("owner:42", input)).toBe(buildOperationId("owner:42", input));
    expect(buildOperationId("owner:42", input)).toBe(buildOperationId("owner:42", { servicio: "server", accion: "reiniciar" }));
    expect(buildOperationId("owner:42", input)).not.toBe(buildOperationId("owner:43", input));
    expect(buildOperationId("owner:42", input)).not.toBe(buildOperationId("owner:42", { ...input, servicio: "video" }));
    expect(buildOperationId("owner:42", input)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("answers in Solo Codex without opening Claude and retains a provider-native session", async () => {
    const calls: AgentRunRequest[] = [];
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      calls.push(request);
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-1", output: { answer: "Te ayudo con eso." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("¿Qué hace JARVIS?");
    await env.session.tick();
    expect(env.prompts).toHaveLength(0);
    expect(calls[0]?.prompt).toContain("¿Qué hace JARVIS?");
    expect(calls[0]?.prompt).not.toContain("mcp__jarvis__publicar");
    expect(env.store.state()).toMatchObject({ sessionId: "codex:thread-1", status: "idle" });
    expect(env.visible().at(-1)).toBe("assistant: Te ayudo con eso.");
  });

  it("starts a fresh provider session when the stored one is gone, instead of stalling the request", async () => {
    const calls: AgentRunRequest[] = [];
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      calls.push(request);
      if (request.resumeSessionId) return { costUsd: 0, turns: 0, models: [], error: { code: "resume_failed", message: "Codex coding session unavailable" } };
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-2", output: { answer: "Listo, seguí desde cero." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.store.update({ sessionId: "codex:thread-lost" }, env.at());
    env.service.request("Seguí con lo de ayer");
    await env.session.tick();

    expect(calls.map((call) => call.resumeSessionId)).toEqual(["thread-lost", undefined]);
    expect(env.store.state()).toMatchObject({ sessionId: "codex:thread-2", status: "idle" });
    expect(env.visible().at(-1)).toBe("assistant: Listo, seguí desde cero.");
    expect(env.store.pending()).toEqual([]);
  });

  it("continues a Claude quota-limited request with Codex without asking again", async () => {
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Date.parse("2026-11-28T14:00:00Z") / 1000 } } as unknown as SDKMessage;
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-2", output: { answer: "Continué y terminé." } };
    } };
    const env = setup([async function* () { yield init(); yield quota; }], undefined, { backends: { codex: backend }, providerSettings: () => automatic });
    env.service.request("Hacé algo largo");
    await env.session.tick();
    expect(env.prompts).toHaveLength(1);
    expect(env.store.state()).toMatchObject({ sessionId: "codex:thread-2", status: "idle" });
    expect(env.visible().at(-1)).toBe("assistant: Continué y terminé.");
    expect(env.store.pending()).toEqual([]);
  });

  it("goes on with the next Claude account when the first runs out, and keeps each session under its account", async () => {
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Date.parse("2026-11-28T14:00:00Z") / 1000 } } as unknown as SDKMessage;
    const root = mkdtempSync(join(tmpdir(), "jarvis-construir-accounts-"));
    dirs.push(root);
    const accounts = new ClaudeAccounts({ listPath: join(root, "accounts.json"), statePath: join(root, "state.json"), root: join(root, "logins"), now: () => Date.parse("2026-11-28T10:00:00Z") });
    accounts.save([{ id: "aaaaaaaaaaaa", enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }]);
    const env = setup([
      async function* () { yield init("t1"); yield quota; },
      async function* () { yield init("o1"); yield say({ type: "text", text: "Seguí con la otra cuenta." }); yield done(); },
    ], undefined, { accounts });
    env.service.request("Hacé algo largo");
    await env.session.tick();
    expect(env.prompts).toHaveLength(2);
    expect(env.prompts[1]).toContain("la cuenta de Claude agotó su cuota y sigue otra");
    expect(env.prompts[1]).toContain("Hacé algo largo");
    expect(accounts.resting("aaaaaaaaaaaa")?.reason).toBe("quota");
    expect(env.store.state()).toMatchObject({ sessionId: "o1", status: "idle" });
    expect(env.visible().at(-1)).toBe("assistant: Seguí con la otra cuenta.");
  });

  it("retains the original Construir request when both providers are quota-limited", async () => {
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Date.parse("2026-11-28T14:00:00Z") / 1000 } } as unknown as SDKMessage;
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "quota" } };
    } };
    const env = setup([async function* () { yield init(); yield quota; }, async function* () { yield init(); yield say({ type: "text", text: "Terminé tras renovar el plan." }); }], undefined, { backends: { codex: backend }, providerSettings: () => automatic });
    env.service.request("No pierdas esta construcción");
    await env.session.tick();
    expect(env.store.state().status).toBe("waiting");
    expect(env.store.pending().some((message) => message.role === "owner" && message.text === "No pierdas esta construcción")).toBe(true);
    env.advance(4 * 3_600_000 + 1_000);
    await env.session.tick();
    expect(env.prompts[1]).toContain("No pierdas esta construcción");
    expect(env.visible().at(-1)).toBe("assistant: Terminé tras renovar el plan.");
    expect(env.store.pending()).toEqual([]);
  });

  it("fails over Claude authentication errors but not a generic tool disconnect", async () => {
    let codexCalls = 0;
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      codexCalls++;
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "auth-thread", output: { answer: "Sigo acá." } };
    } };
    const auth = setup([async function* () { yield init(); throw new Error("Claude authentication_failed"); }], undefined, { backends: { codex: backend }, providerSettings: () => automatic });
    auth.service.request("Hacé algo");
    await auth.session.tick();
    expect(codexCalls).toBe(1);
    expect(auth.visible().at(-1)).toBe("assistant: Sigo acá.");

    const toolError = setup([async function* () { yield init(); throw new Error("tool connection closed"); }], undefined, { backends: { codex: backend }, providerSettings: () => automatic });
    toolError.service.request("Otro pedido");
    await toolError.session.tick();
    expect(codexCalls).toBe(1);
    expect(toolError.store.state().status).toBe("waiting");
  });

  it("fails over when Claude refuses its login, and never shows the refusal as an answer", async () => {
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "login-thread", output: { answer: "Lo sigo yo." } };
    } };
    const env = setup([async function* () { yield init(); yield loginRefusal; yield done(); }], undefined, { backends: { codex: backend }, providerSettings: () => automatic });
    env.service.request("Hacé algo");
    await env.session.tick();
    expect(env.visible()).toEqual(["owner: Hacé algo", "assistant: Lo sigo yo."]);
    expect(env.store.pending()).toEqual([]);
  });

  it("keeps the request and says why when Claude alone has no valid login", async () => {
    const env = setup([async function* () { yield init(); yield loginRefusal; yield done(); }, async function* () { yield init(); yield say({ type: "text", text: "Ya está." }); yield done(); }]);
    env.service.request("Hacé algo");
    await env.session.tick();
    expect(env.visible().join("\n")).not.toContain("Invalid API key");
    expect(env.visible().at(-1)).toContain("Claude no tiene una sesión válida");
    expect(env.store.state()).toMatchObject({ status: "waiting", resumeAt: "2026-11-28T10:05:00.000Z" });
    expect(env.store.pending().filter((message) => message.role === "owner")).toHaveLength(1);
    env.advance(5 * 60_000 + 1_000);
    await env.session.tick();
    expect(env.visible().at(-1)).toBe("assistant: Ya está.");
    expect(env.store.pending()).toEqual([]);
  });

  it("goes straight to Codex while the shared circuit says Claude has no valid login", async () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-construir-health-"));
    dirs.push(root);
    const health = new AgentProviderHealth(join(root, "state.json"), () => Date.parse("2026-11-28T10:00:00Z"));
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-h", output: { answer: "Hecho con Codex." } };
    } };
    const env = setup([async function* () { yield init(); yield loginRefusal; yield done(); }], undefined, { backends: { codex: backend }, providerSettings: () => automatic, health });
    env.service.request("Primero");
    await env.session.tick();
    expect(env.prompts).toHaveLength(1);
    expect(health.usable("claude")).toBe(false);
    env.service.request("Segundo");
    await env.session.tick();
    expect(env.prompts).toHaveLength(1);
    expect(env.visible().at(-1)).toBe("assistant: Hecho con Codex.");
  });

  it("keeps a Solo Codex request durable when usage is exhausted and resumes it later", async () => {
    let available = false;
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      return available ? { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-3", output: { answer: "Retomé." } }
        : { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "quota", retryAfterMs: 120_000 } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("No pierdas este pedido");
    await env.session.tick();
    expect(env.store.state()).toMatchObject({ status: "waiting", resumeAt: "2026-11-28T10:02:00.000Z" });
    expect(env.store.pending().filter((message) => message.role === "owner")).toHaveLength(1);
    available = true;
    env.advance(121_000);
    await env.session.tick();
    expect(env.visible().at(-1)).toBe("assistant: Retomé.");
    expect(env.store.pending()).toEqual([]);
  });

  it("recovers the original request after a process dies mid-Codex turn", async () => {
    const seen: string[] = [];
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      seen.push(request.prompt);
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "recovered-thread", output: { answer: "Retomé después del reinicio." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("Arreglá lo que falta");
    env.store.update({ status: "working" }, env.at());
    env.session.start();
    await env.session.tick();
    await env.session.stop();
    expect(seen[0]).toContain("Arreglá lo que falta");
    expect(env.visible().at(-1)).toBe("assistant: Retomé después del reinicio.");
    expect(env.store.pending()).toEqual([]);
  });

  it("reviews in an isolated copy before publishing through the existing signed task", async () => {
    let reviewCwd = "";
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      if (request.role === "reviewer") {
        reviewCwd = request.dirs.cwd;
        writeFileSync(join(reviewCwd, "reviewer-marker"), "not published");
        return { costUsd: 0, turns: 1, models: ["codex"], output: { approved: true, problems: [] } };
      }
      const steps = request.dynamicTools?.find((item) => item.name === "pasos");
      const publish = request.dynamicTools?.find((item) => item.name === "publicar");
      expect((await steps?.invoke({ steps: [{ text: "Construir", status: "completed" }] }))?.success).toBe(true);
      expect((await publish?.invoke({ commitTitle: "feat(build): add feature", summary: "Una mejora terminada." }))?.contentItems[0]).toMatchObject({ type: "inputText", text: expect.stringContaining("publicador") });
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-publish", output: { answer: "Lo estoy publicando." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("Construí una mejora");
    await env.session.tick();
    expect(reviewCwd).not.toBe(env.workspace);
    expect(existsSync(join(env.workspace, "reviewer-marker"))).toBe(false);
    expect(env.store.state()).toMatchObject({ status: "idle", sessionId: "codex:thread-publish", todos: [{ content: "Construir", status: "completed" }] });
    expect(env.tasks.require(env.store.state().shipTaskId!)).toMatchObject({ status: "ready", source: "build-chat" });
  });

  it("does not strand a normal answer after Codex calls publicar with invalid arguments", async () => {
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      const publish = request.dynamicTools?.find((item) => item.name === "publicar");
      expect((await publish?.invoke({ commitTitle: "not a conventional commit", summary: "No se publica." }))?.contentItems[0]).toMatchObject({ type: "inputText", text: expect.stringContaining("inválido") });
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-no-publish", output: { answer: "No publiqué ningún cambio." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("Decime si hay cambios para publicar");
    await env.session.tick();
    expect(env.store.state().status).toBe("idle");
    expect(env.store.pending()).toEqual([]);
    expect(env.visible().at(-1)).toBe("assistant: No publiqué ningún cambio.");
  });

  it("posts a single masked secret request and waits in asking state when an external engine calls secreto", async () => {
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      const secret = request.dynamicTools?.find((item) => item.name === "secreto");
      expect((await secret?.invoke({ destino: "otro", motivo: "Token" }))?.success).toBe(false);
      expect(
        (await secret?.invoke({
          destino: "azure-token",
          motivo: "Pegá el token de Azure DevOps.",
          organizacion: "lminervino18",
          proyecto: "segui",
          buildPipeline: 2,
          signPipeline: 1,
        }))?.contentItems[0],
      ).toMatchObject({ type: "inputText", text: expect.stringContaining("sin repetirlo") });
      return { costUsd: 0, turns: 1, models: ["codex"], sessionId: "thread-secret", output: { answer: "Te dejé el campo." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("Conectame Azure");
    await env.session.tick();
    expect(env.store.state()).toMatchObject({ status: "asking", sessionId: "codex:thread-secret" });
    expect(env.visible()).toEqual(["owner: Conectame Azure", "assistant: Pegá el token de Azure DevOps."]);
    expect(env.service.view().messages.at(-1)).toMatchObject({ secret: "azure-token" });
    expect(env.store.postNotice("Otro aviso", new Date())).toBe(false);
  });

  it("does not replay a publication if Codex loses quota after the publish boundary", async () => {
    const settings: ProviderSettings = { mode: "automatic", primary: "codex", claudeEnabled: true, codexEnabled: true };
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      if (request.role === "reviewer") return { costUsd: 0, turns: 1, models: ["codex"], output: { approved: true, problems: [] } };
      const publish = request.dynamicTools?.find((item) => item.name === "publicar");
      await expect(publish?.invoke({ commitTitle: "feat(build): fix issue", summary: "Corrección" })).rejects.toThrow("publication interrupted");
      return { costUsd: 0, turns: 1, models: [], error: { code: "usage_limit", message: "quota" } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => settings, git: async (args) => {
      if (args[0] === "worktree" && args[1] === "add") mkdirSync(join(env.workspace, ".git"), { recursive: true });
      if (args[0] === "rev-parse") return "base123\n";
      if (args[0] === "add") throw new Error("publication interrupted");
      return "";
    } });
    env.service.request("Publicá el cambio");
    await env.session.tick();
    expect(env.prompts).toHaveLength(0);
    expect(env.visible().at(-1)).toContain("no puedo repetir sin revisar");
    expect(env.store.state()).toMatchObject({ status: "error" });
    expect(env.store.pending().map((message) => message.text)).toEqual(["Publicá el cambio"]);
    await env.session.tick();
    expect(env.store.pending()).toHaveLength(1);
  });

  it("exposes the same server-operations bridge and never replays a mutable operation after failure", async () => {
    const settings: ProviderSettings = { mode: "automatic", primary: "codex", claudeEnabled: true, codexEnabled: true };
    let operations = 0;
    const ops = {
      available: () => true,
      submit: () => ({ id: "op-1" }),
      result: () => (operations++, { ok: true, output: "Reiniciado" }),
    } as unknown as OpsSpool;
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      const server = request.dynamicTools?.find((item) => item.name === "servidor");
      expect((await server?.invoke({ accion: "reiniciar", servicio: "server" }))?.contentItems[0]).toEqual({ type: "inputText", text: "Reiniciado" });
      return { costUsd: 0, turns: 1, models: ["codex"], error: { code: "usage_limit", message: "quota" } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => settings, ops });
    env.service.request("Reiniciá el servidor");
    await env.session.tick();
    expect(operations).toBe(1);
    expect(env.prompts).toHaveLength(0);
    expect(env.store.state().status).toBe("error");
    expect(env.visible().at(-1)).toContain("no puedo repetir sin revisar");
  });

  it("hands a turn that failed without side effects to the next engine instead of freezing", async () => {
    const settings: ProviderSettings = { mode: "automatic", primary: "antigravity", creationOrder: ["antigravity", "codex"], claudeEnabled: false, codexEnabled: true, antigravityEnabled: true };
    const codexPrompts: string[] = [];
    const antigravity: AgentBackend = { name: "fake-antigravity", runsCommands: true, async run() {
      return { costUsd: 0, turns: 1, models: [], error: { code: "internal", message: "Antigravity attempted read_file outside JARVIS policy" } };
    } };
    const codex: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      codexPrompts.push(request.prompt);
      return { costUsd: 0, turns: 1, models: ["codex"], output: { answer: "Sigo yo con el pedido." } };
    } };
    const env = setup([], undefined, { backends: { antigravity, codex }, providerSettings: () => settings });
    env.service.request("Publicá lo de WhatsApp");
    await env.session.tick();
    expect(codexPrompts[0]).toContain("Antigravity se interrumpió");
    expect(env.visible().at(-1)).toBe("assistant: Sigo yo con el pedido.");
    expect(env.visible().join("\n")).not.toContain("no puedo repetir");
  });

  it("retries a turn that failed without side effects when no engine is left", async () => {
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      return { costUsd: 0, turns: 1, models: [], error: { code: "internal", message: "JARVIS development tool failed" } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("Arreglá lo de WhatsApp");
    await env.session.tick();
    expect(env.store.state()).toMatchObject({ status: "waiting", resumeAt: "2026-11-28T10:01:00.000Z" });
    expect(env.store.pending().map((message) => message.role)).toEqual(["owner", "system"]);
    expect(env.visible().join("\n")).not.toContain("no puedo repetir");
  });

  it("never shows an answer that claims a publication the reviewer stopped, and hands the outcome back once", async () => {
    const executorPrompts: string[] = [];
    const refusals: unknown[] = [];
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      if (request.role === "reviewer") return { costUsd: 0, turns: 1, models: [], error: { code: "unavailable", message: "reviewer down" } };
      executorPrompts.push(request.prompt);
      const publish = request.dynamicTools?.find((item) => item.name === "publicar");
      refusals.push(await publish?.invoke({ commitTitle: "fix(whatsapp): send only the final reply", summary: "Arreglo." }));
      return { costUsd: 0, turns: 1, models: ["codex"], output: { answer: "Lo estoy publicando." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("Publicá lo de WhatsApp");
    await env.session.tick();
    expect(refusals[0]).toMatchObject({ success: false, recoverable: true });
    expect(env.visible()).not.toContain("assistant: Lo estoy publicando.");
    expect(env.store.pending()).toEqual([expect.objectContaining({ role: "system", text: expect.stringContaining("El revisor no está disponible: unavailable") })]);
    await env.session.tick();
    expect(executorPrompts[1]).toContain("Tu respuesta no se le mostró a Lorenzo");
    expect(env.visible().at(-1)).toBe("assistant: Todavía no lo pude publicar: la revisión no lo aprobó. Escribime «seguí» y lo reintento.");
    expect(env.store.pending()).toEqual([]);
    expect(env.tasks.list("all", 10)).toEqual([]);
  });

  it("reuses the same host result when Codex repeats an operation in one owner turn", async () => {
    const submitted: string[] = [];
    const ops = {
      available: () => true,
      submit: (input: { id: string }) => (submitted.push(input.id), input),
      result: (id: string) => submitted.includes(id) ? { id, ok: true, output: "Reiniciado" } : undefined,
    } as unknown as OpsSpool;
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      const server = request.dynamicTools?.find((item) => item.name === "servidor");
      for (let attempt = 0; attempt < 2; attempt++) expect((await server?.invoke({ accion: "reiniciar", servicio: "server" }))?.contentItems[0]).toEqual({ type: "inputText", text: "Reiniciado" });
      return { costUsd: 0, turns: 1, models: ["codex"], output: { answer: "Ya está reiniciado." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly, ops });
    env.service.request("Reiniciá el servidor");
    await env.session.tick();
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toBe(buildOperationId("owner:1", { accion: "reiniciar", servicio: "server" }));
    expect(env.visible().at(-1)).toBe("assistant: Ya está reiniciado.");
  });

  it("releases a stalled read-only server query when Construir is stopped", async () => {
    const ops = {
      available: () => true,
      submit: () => ({ id: "stalled-op" }),
      result: () => undefined,
    } as unknown as OpsSpool;
    const env = setup([], undefined, { ops, opsPollMs: 1 });
    const controller = new AbortController();
    const pending = env.session.serverOperation({ accion: "estado" }, controller.signal);
    controller.abort();
    await expect(pending).resolves.toBe("La consulta se canceló.");
  });

  it("asks the workspace by parts and keeps a first answer of zero", async () => {
    const submitted: unknown[] = [];
    let polls = 0;
    const ops = {
      available: () => true,
      submit: (input: unknown) => (submitted.push(input), { id: "op-workspace" }),
      result: () => (polls++ === 0 ? undefined : { ok: true, output: "[]" }),
    } as unknown as OpsSpool;
    const env = setup([], undefined, { ops, opsPollMs: 1 });
    await expect(env.session.serverOperation({ accion: "workspace", parte: "respuestas", ronda: 2, inicio: 0 })).resolves.toBe("[]");
    expect(submitted[0]).toMatchObject({ action: "workspace", part: "respuestas", round: 2, from: 0 });
    polls = 0;
    await env.session.serverOperation({ accion: "workspace", parte: "reunion", reunion: "0b9d2c4e-5f1a-4c3b-8d7e-2a6f9c1e4b30", inicio: 150 });
    expect(submitted[1]).toMatchObject({ action: "workspace", part: "reunion", meeting: "0b9d2c4e-5f1a-4c3b-8d7e-2a6f9c1e4b30", from: 150 });
  });

  it("sends a server command as it is, each call as its own operation", async () => {
    const submitted: { id: string; command?: string }[] = [];
    const ops = {
      available: () => true,
      submit: (input: { id: string; command?: string }) => (submitted.push(input), { id: input.id }),
      result: (id: string) => (submitted.some((item) => item.id === id) ? { ok: true, output: "workspace-server-1 Up" } : undefined),
    } as unknown as OpsSpool;
    const env = setup([], undefined, { ops, opsPollMs: 1 });
    await expect(env.session.serverOperation({ accion: "comando", comando: "docker ps -a" })).resolves.toBe("workspace-server-1 Up");
    await env.session.serverOperation({ accion: "comando", comando: "docker ps -a" });
    expect(submitted.map((item) => item.command)).toEqual(["docker ps -a", "docker ps -a"]);
    expect(submitted[0]?.id).not.toBe(submitted[1]?.id);
  });

  it("keeps an unresolved checkout intact instead of crashing on git reset", async () => {
    const calls: string[][] = [];
    let prompt = "";
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run(request) {
      prompt = request.prompt;
      return { costUsd: 0, turns: 1, models: ["codex"], output: { answer: "Voy a resolver el conflicto." } };
    } };
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly, git: async (args) => {
      calls.push(args);
      if (args.includes("--diff-filter=U")) return "apps/server/src/build-chat/build-session.ts\n";
      if (args[0] === "rev-parse") return "old-base\n";
      return "";
    } });
    mkdirSync(join(env.workspace, ".git"), { recursive: true });
    env.store.update({ baseCommit: "old-base" }, env.at());
    env.service.request("Continuá mi pedido");
    await env.session.tick();
    expect(prompt).toContain("Hay conflictos pendientes en apps/server/src/build-chat/build-session.ts");
    expect(calls.some((args) => args[0] === "reset")).toBe(false);
    expect(env.visible().at(-1)).toBe("assistant: Voy a resolver el conflicto.");
  });

  it.skipIf(process.env.CODEX_REAL_BUILD_TEST !== "1")("answers through the real ChatGPT Codex subscription in Construir", async () => {
    const backend = new CodexAgentBackend({ binary: process.env.CODEX_BINARY ?? "codex", timeoutMs: 120_000 });
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("Respondé brevemente en castellano: ¿qué significa el nombre JARVIS? No cambies archivos ni publiques.");
    await env.session.tick();
    expect(env.prompts).toHaveLength(0);
    expect(env.store.state().status).toBe("idle");
    expect(env.store.state().sessionId).toMatch(/^codex:/);
    expect(env.visible().at(-1)).toMatch(/^assistant: .+/);
  }, 150_000);

  it.skipIf(process.env.CODEX_REAL_BUILD_EDIT_TEST !== "1")("edits a fixture through the real Codex Construir tool bridge", async () => {
    const items: string[] = [];
    const backend = new CodexAgentBackend({ binary: process.env.CODEX_BINARY ?? "codex", timeoutMs: 120_000, onItem: (kind) => items.push(kind) });
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    mkdirSync(join(env.workspace, ".git"), { recursive: true });
    writeFileSync(join(env.workspace, "fixture.txt"), "El total es 41.\n");
    env.store.update({ baseCommit: "base123" }, env.at());
    env.service.request("Prueba local: llamá a jarvis_dev.pasos con un paso en curso; luego usá jarvis_dev.edit_file para cambiar 41 por 42 en fixture.txt y jarvis_dev.read_file para verificar. No uses comandos ni publiques. Respondé brevemente en JSON con answer.");
    await env.session.tick();
    expect(env.store.state().status).toBe("idle");
    expect(readFileSync(join(env.workspace, "fixture.txt"), "utf8")).toBe("El total es 42.\n");
    expect(items).toContain("dynamicToolCall:edit_file");
    expect(env.store.state().todos.length).toBeGreaterThan(0);
    expect(env.store.state().sessionId).toMatch(/^codex:/);
    expect(env.visible().at(-1)).toMatch(/^assistant: (?!Se interrumpió).+/);
  }, 150_000);

  it.skipIf(process.env.CODEX_REAL_BUILD_RESUME_TEST !== "1")("resumes a real ChatGPT Codex Construir thread on a second owner turn", async () => {
    const backend = new CodexAgentBackend({ binary: process.env.CODEX_BINARY ?? "codex", timeoutMs: 120_000 });
    const env = setup([], undefined, { backends: { codex: backend }, providerSettings: () => codexOnly });
    env.service.request("Guardá para esta conversación la clave de prueba MEJI3V. Respondé brevemente, sin herramientas ni archivos.");
    await env.session.tick();
    const firstSession = env.store.state().sessionId;
    expect(firstSession).toMatch(/^codex:/);
    env.service.request("¿Cuál era la clave de prueba del mensaje anterior? Antes de responder, llamá a jarvis_dev.pasos con un paso completado llamado Recordar clave. Respondé solo la clave.");
    await env.session.tick();
    expect(env.store.state().sessionId).toBe(firstSession);
    expect(env.store.state().todos).toEqual([{ content: "Recordar clave", status: "completed" }]);
    expect(env.visible().at(-1)).toContain("MEJI3V");
    expect(env.store.pending()).toEqual([]);
  }, 250_000);

  it("falls back to Codex when Claude throws a weekly limit error string instead of a rate_limit_event", async () => {
    const weeklyLimit = async function* (): AsyncGenerator<SDKMessage> {
      yield init();
      throw new Error("Claude Code returned an error result: You've hit your weekly limit · resets Dec 7, 3am (America/Argentina/Buenos_Aires)");
    };
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      return { costUsd: 0, turns: 1, models: ["gpt-6.2-sol"], sessionId: "cx-w1", output: { answer: "Seguí con Codex sin trabarme." } };
    } };
    const env = setup([weeklyLimit], undefined, {
      backends: { codex: codexBackend },
      providerSettings: () => ({ mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true, antigravityEnabled: false, fallbackOrder: ["claude", "codex", "antigravity"] }),
    });
    env.service.request("Arreglá configuración");
    await env.session.tick();
    expect(env.store.state().status).toBe("idle");
    expect(env.store.state().sessionId).toBe("codex:cx-w1");
    expect(env.visible().at(-1)).toBe("assistant: Seguí con Codex sin trabarme.");
  });

  it("falls back to Antigravity in Construir when Claude and Codex both hit quota", async () => {
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } } as unknown as SDKMessage;
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() { return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "codex limit" } }; } };
    const agyBackend: AgentBackend = { name: "fake-agy", runsCommands: true, async run() { return { costUsd: 0, turns: 1, models: ["gemini-4-carbon-medium"], sessionId: "agy-b1", output: { answer: "Listo desde Antigravity." } }; } };
    const env = setup([async function* () { yield init(); yield quota; }], undefined, {
      backends: { codex: codexBackend, antigravity: agyBackend },
      providerSettings: () => ({ mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true, antigravityEnabled: true, fallbackOrder: ["claude", "codex", "antigravity"] }),
    });
    env.service.request("Hacé un ajuste");
    await env.session.tick();
    expect(env.store.state().status).toBe("idle");
    expect(env.store.state().sessionId).toBe("antigravity:agy-b1");
    expect(env.visible().at(-1)).toBe("assistant: Listo desde Antigravity.");
  });

  it("gives Claude the recent conversation when it comes back after Antigravity took turns", async () => {
    const env = setup([async function* () { yield init("s2"); yield done(); }, async function* () { yield done(); }]);
    const earlier = [env.store.post("owner", "Armá una sección con mis proyectos", env.at()), env.store.post("assistant", "¿Cómo la llamo?", env.at(), { options: ["Proyectos", "Creaciones"] })];
    env.store.markHandled(earlier);
    env.store.update({ sessionId: "antigravity:agy-1" }, env.at());
    env.service.request("Creaciones");
    await env.session.tick();

    const opening = env.received[0]?.[0] ?? "";
    expect(opening).toContain("Armá una sección con mis proyectos");
    expect(opening).toContain("Esta sesión es nueva");
    expect(opening.endsWith("Creaciones")).toBe(true);

    env.service.request("Dale");
    await env.session.tick();
    expect(env.received[1]).toEqual(["Dale"]);
  });

  it("shows the answer when Antigravity wraps its whole reply inside it", async () => {
    const answers = [JSON.stringify({ answer: "" }), JSON.stringify({ answer: "Listo." })];
    const agyBackend: AgentBackend = { name: "fake-agy", runsCommands: true, async run() { return { costUsd: 0, turns: 1, models: [], sessionId: "agy-1", output: { answer: answers.shift()! } }; } };
    const env = setup([], undefined, {
      backends: { antigravity: agyBackend },
      providerSettings: () => ({ mode: "automatic", primary: "antigravity", claudeEnabled: false, codexEnabled: false, antigravityEnabled: true, fallbackOrder: ["antigravity"] }),
    });
    env.service.request("Uno");
    await env.session.tick();
    env.service.request("Dos");
    await env.session.tick();
    expect(env.visible()).toEqual(["owner: Uno", "owner: Dos", "assistant: Listo."]);
  });

  it("resumes when Claude's plan resets, not when the last fallback's weekly quota does", async () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-construir-health-"));
    dirs.push(root);
    const health = new AgentProviderHealth(join(root, "state.json"), () => Date.parse("2026-11-28T10:00:00Z"));
    const quota = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Date.parse("2026-11-28T10:30:00Z") / 1000 } } as unknown as SDKMessage;
    const agyBackend: AgentBackend = { name: "fake-agy", runsCommands: true, async run() {
      return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "weekly", retryAfterMs: 48 * 3_600_000 } };
    } };
    const env = setup([async function* () { yield init(); yield quota; }], undefined, {
      backends: { antigravity: agyBackend },
      providerSettings: () => ({ mode: "automatic", primary: "claude", claudeEnabled: true, antigravityEnabled: true, fallbackOrder: ["claude", "antigravity"] }),
      health,
    });
    env.service.request("No me hagas esperar hasta el viernes");
    await env.session.tick();
    expect(env.store.state()).toMatchObject({ status: "waiting", resumeAt: "2026-11-28T10:30:00.000Z" });
  });

  it("builds with the creation order even when conversation prefers Codex", async () => {
    let codexCalls = 0;
    const backend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      codexCalls++;
      return { costUsd: 0, turns: 1, models: ["codex"], output: { answer: "Codex" } };
    } };
    const env = setup([async function* () { yield init(); yield say({ type: "text", text: "Hecho con Claude." }); yield done(); }], undefined, {
      backends: { codex: backend },
      providerSettings: () => ({ mode: "automatic", primary: "codex", claudeEnabled: true, codexEnabled: true, fallbackOrder: ["codex", "claude"], creationOrder: ["claude", "codex"] }),
    });
    env.service.request("Construí algo");
    await env.session.tick();
    expect(codexCalls).toBe(0);
    expect(env.visible().at(-1)).toBe("assistant: Hecho con Claude.");
  });

  it("retries Codex after a transient outage instead of waiting for Antigravity quota", async () => {
    const codexBackend: AgentBackend = { name: "fake-codex", runsCommands: true, async run() {
      return { costUsd: 0, turns: 0, models: [], error: { code: "unavailable", message: "temporary connection loss" } };
    } };
    const agyBackend: AgentBackend = { name: "fake-agy", runsCommands: true, async run() {
      return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "quota", retryAfterMs: 3 * 60 * 60_000 } };
    } };
    const env = setup([], undefined, {
      backends: { codex: codexBackend, antigravity: agyBackend },
      providerSettings: () => ({ mode: "automatic", primary: "codex", claudeEnabled: false, codexEnabled: true, antigravityEnabled: true, fallbackOrder: ["codex", "antigravity"] }),
    });
    env.service.request("Conservá mi pedido");
    await env.session.tick();
    expect(env.store.state()).toMatchObject({ status: "waiting", resumeAt: "2026-11-28T10:10:00.000Z" });
    expect(env.store.pending().filter((message) => message.role === "owner")).toHaveLength(1);
  });
});

describe("Construir's checkout", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();

  function production() {
    const root = mkdtempSync(join(tmpdir(), "jarvis-construir-git-"));
    dirs.push(root);
    const repo = join(root, "work", "projects", "jarvis", "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q");
    writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(repo, "b.ts"), "export const b = 1;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "base");
    const db = openMigratedDatabase(":memory:", workMigrations);
    const chats = new BuildChatStore(db);
    chats.create({ id: "main" }, new Date());
    const store = chats.session("main");
    const tasks = new TaskStore(db);
    const prompts: string[] = [];
    const workspace = join(root, "work", "build", "sessions", "main");
    const session = new BuildSession({
      store,
      tasks,
      layout: new WorkLayout(join(root, "work")),
      workspace,
      mirror: join(root, "work", "build-git", "jarvis.git"),
      projectDir: join(root, "work", "projects", "jarvis"),
      model: "m",
      reviewerModel: "m",
      env: {},
      log: { info: () => {}, warn: () => {} },
      timezone: "America/Argentina/Buenos_Aires",
      queryFn: fakeQuery([], prompts, [], { value: false }),
    });
    const publish = (taskId: string) => {
      const patch = env.tasks.require(taskId).evidence!.diffPath;
      git(repo, "apply", "--3way", patch);
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "published");
      const publication = tasks.createPublication(taskId, "feat: x", new Date())!;
      tasks.updatePublication(publication.id, { status: "published", step: "deploy" }, new Date());
    };
    const env = { repo, store, tasks, session, prompts, workspace, publish };
    return env;
  }

  it("answers on its own worktree of the deployed commit, without installing anything first", async () => {
    const env = production();
    env.store.post("owner", "¿qué hace a.ts?", new Date());
    await env.session.tick();
    expect(readFileSync(join(env.workspace, ".git"), "utf8")).toContain("worktrees");
    expect(git(env.workspace, "rev-parse", "HEAD")).toBe(git(env.repo, "rev-parse", "HEAD"));
    expect(env.store.state()).toMatchObject({ status: "idle", work: false, baseCommit: git(env.repo, "rev-parse", "HEAD"), worktree: env.workspace });
    expect(existsSync(join(env.workspace, "node_modules"))).toBe(false);
  });

  it("leaves unpublished work alone while production moves, and carries it over when it publishes", async () => {
    const env = production();
    env.store.post("owner", "empezá", new Date());
    await env.session.tick();
    const first = git(env.repo, "rev-parse", "HEAD");
    writeFileSync(join(env.workspace, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(env.workspace, "c.ts"), "export const c = 1;\n");
    writeFileSync(join(env.repo, "b.ts"), "export const b = 2;\n");
    git(env.repo, "commit", "-qam", "someone else");

    env.store.post("owner", "seguí", new Date());
    await env.session.tick();
    expect(env.prompts.at(-1)).toContain("se reubica solo");
    expect(env.store.state().baseCommit).toBe(first);

    const answer = await env.session.ship({ commitTitle: "feat(a): change a", summary: "Cambia a." });
    expect(answer).toContain("Listo:");
    expect(answer).toContain("versión nueva");
    expect(env.store.state().baseCommit).toBe(git(env.repo, "rev-parse", "HEAD"));
    expect(readFileSync(join(env.workspace, "a.ts"), "utf8")).toBe("export const a = 2;\n");
    expect(readFileSync(join(env.workspace, "b.ts"), "utf8")).toBe("export const b = 2;\n");
    const patch = readFileSync(env.tasks.require(env.store.state().shipTaskId!).evidence!.diffPath, "utf8");
    expect(patch).toContain("a.ts");
    expect(patch).toContain("c.ts");
    expect(patch).not.toContain("b.ts");
    expect(git(env.workspace, "stash", "list")).toBe("");
  });

  it("leaves conflicts marked for the agent when both touched the same lines, and refuses to publish them", async () => {
    const env = production();
    env.store.post("owner", "empezá", new Date());
    await env.session.tick();
    writeFileSync(join(env.workspace, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(env.repo, "a.ts"), "export const a = 3;\n");
    git(env.repo, "commit", "-qam", "someone else");

    expect(await env.session.ship({ commitTitle: "feat(a): change a", summary: "x" })).toContain("conflictos en a.ts");
    expect(readFileSync(join(env.workspace, "a.ts"), "utf8")).toContain("<<<<<<<");
    expect(await env.session.ship({ commitTitle: "feat(a): change a", summary: "x" })).toContain("conflictos sin resolver en a.ts");
    expect(env.store.state().shipTaskId).toBeUndefined();
  });

  it("moves onto its own published commit and keeps what it wrote after publishing", async () => {
    const env = production();
    env.store.post("owner", "empezá", new Date());
    await env.session.tick();
    writeFileSync(join(env.workspace, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(env.workspace, "c.ts"), "export const c = 1;\n");
    expect(await env.session.ship({ commitTitle: "feat(a): change a", summary: "x" })).toContain("Listo:");
    env.publish(env.store.state().shipTaskId!);
    writeFileSync(join(env.workspace, "b.ts"), "export const b = 5;\n");

    await env.session.tick();
    expect(env.prompts.at(-1)).toContain("terminó bien");
    expect(git(env.workspace, "rev-parse", "HEAD")).toBe(git(env.repo, "rev-parse", "HEAD"));
    expect(git(env.workspace, "status", "--porcelain")).toBe("M b.ts");
    expect(env.store.state()).toMatchObject({ resetNeeded: false, baseCommit: git(env.repo, "rev-parse", "HEAD") });
  });
});
