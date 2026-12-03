import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { TaskStore } from "../tasks/task-store.js";
import { WorkLayout } from "../tasks/workspace.js";
import { BuildChatService } from "./build-chat-service.js";
import { BuildChatStore } from "./build-chat-store.js";
import { allowEverything, BuildSession, describeTool, runsInBackground } from "./build-session.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Script = (interrupted: () => boolean) => AsyncGenerator<SDKMessage>;

const init = (session = "s1") => ({ type: "system", subtype: "init", session_id: session, model: "claude-sonnet-5-5" }) as unknown as SDKMessage;
const say = (...content: object[]) => ({ type: "assistant", parent_tool_use_id: null, message: { content } }) as unknown as SDKMessage;
const done = () => ({ type: "result", subtype: "success", session_id: "s1" }) as unknown as SDKMessage;

function setup(scripts: Script[], diff = "diff --git a/a b/a\n") {
  const root = mkdtempSync(join(tmpdir(), "jarvis-construir-"));
  dirs.push(root);
  const db = openMigratedDatabase(":memory:", workMigrations);
  const store = new BuildChatStore(db);
  const tasks = new TaskStore(db);
  const layout = new WorkLayout(join(root, "work"));
  const workspace = join(root, "work", "build", "repo");
  let now = new Date("2026-11-28T10:00:00Z");
  const prompts: string[] = [];
  const gitCalls: string[][] = [];
  let interrupted = false;
  const queryFn = ((input: { prompt: string }) => {
    prompts.push(input.prompt);
    const script = scripts[prompts.length - 1] ?? (async function* () {})();
    const stream = (typeof script === "function" ? script(() => interrupted) : script) as AsyncGenerator<SDKMessage>;
    return Object.assign(stream, { interrupt: async () => void (interrupted = true) }) as unknown as Query;
  }) as never;
  const git = async (args: string[]) => {
    gitCalls.push(args);
    if (args[0] === "clone") mkdirSync(join(workspace, ".git"), { recursive: true });
    if (args[0] === "rev-parse") return "base123\n";
    if (args[0] === "diff" && args.includes("--binary")) return diff;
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
    projectDir: join(root, "work", "projects", "jarvis"),
    model: "claude-sonnet-5-5",
    reviewerModel: "claude-sonnet-5-5",
    env: {},
    log,
    timezone: "America/Argentina/Buenos_Aires",
    now: () => now,
    queryFn,
    git,
    setup: async () => {},
  });
  tasks.beat(now, {});
  const service = new BuildChatService(store, tasks, () => now);
  const visible = () => store.messages().map((message) => `${message.role}: ${message.text}`);
  return { store, tasks, session, service, prompts, gitCalls, visible, workspace, advance: (ms: number) => (now = new Date(now.getTime() + ms)), at: () => now };
}

describe("Construir as a conversation", () => {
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
    env.store.post("owner", "Armá esto con el PDF", env.at(), { dir: "build/inbox/123-abc", names: ["diseño.pdf", "logo.png"] });
    await env.session.tick();
    expect(env.prompts[0]).toContain("Armá esto con el PDF");
    expect(env.prompts[0]).toContain("estos archivos en ");
    expect(env.prompts[0]).toContain("build/inbox/123-abc: diseño.pdf, logo.png");
    expect(env.service.view().messages[0]).toMatchObject({ role: "owner", files: ["diseño.pdf", "logo.png"] });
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
    expect(options.canUseTool).toBe(allowEverything);
    expect(options.sandbox).toEqual({ enabled: false });
    const signal = new AbortController().signal;
    expect(await allowEverything("Edit", { file_path: "apps/web/src/a.ts" }, { signal, toolUseID: "t1" } as never)).toEqual({ behavior: "allow", updatedInput: { file_path: "apps/web/src/a.ts" } });
  });

  it("refuses work that outlives the turn, because its notice would reach a closed permission channel", async () => {
    const signal = new AbortController().signal;
    const ask = (tool: string, input: Record<string, unknown>) => allowEverything(tool, input, { signal, toolUseID: "t1" } as never);
    expect(runsInBackground("Bash", { command: "pnpm check", run_in_background: true })).toBe(true);
    expect(runsInBackground("Bash", { command: "pnpm check", timeout: 600000 })).toBe(false);
    expect(runsInBackground("Agent", { subagent_type: "revisor" })).toBe(true);
    expect(runsInBackground("Agent", { subagent_type: "revisor", run_in_background: false })).toBe(false);
    expect(runsInBackground("Monitor", {})).toBe(true);
    expect(await ask("Bash", { command: "ls", run_in_background: true })).toMatchObject({ behavior: "deny", message: expect.stringContaining("run_in_background: false") });
    expect(await ask("Agent", { subagent_type: "revisor", run_in_background: false })).toMatchObject({ behavior: "allow" });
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

    await env.session.tick();
    expect(env.prompts).toHaveLength(1);
    env.advance(4 * 3_600_000 + 1000);
    await env.session.tick();
    expect(env.prompts[1]).toContain("[Aviso del sistema] Se renovó el uso del plan");
    expect(env.visible().at(-1)).toBe("assistant: Sigo.");
  });

  it("publishes through a reviewed-and-ready task, one at a time, and tells the agent how it went", async () => {
    const env = setup([]);
    env.store.update({ baseCommit: "base123" }, env.at());
    expect(await env.session.ship({ commitTitle: "Agregá un botón", summary: "x" })).toContain("Conventional Commit");
    expect(await env.session.ship({ commitTitle: "feat(web): add a repeat button", summary: "Un botón para repetir la última respuesta." })).toContain("publicador");
    expect(await env.session.ship({ commitTitle: "feat(web): another", summary: "y" })).toContain("en curso");

    const taskId = env.store.state().shipTaskId!;
    const task = env.tasks.require(taskId);
    expect(task).toMatchObject({ status: "ready", project: "jarvis", source: "build-chat", report: { commitTitle: "feat(web): add a repeat button" } });
    expect(readFileSync(task.evidence!.diffPath, "utf8")).toBe("diff --git a/a b/a\n");
    expect(env.tasks.readyToPublish().map((ready) => ready.id)).toEqual([taskId]);

    const publication = env.tasks.createPublication(taskId, "feat(web): add a repeat button", env.at())!;
    expect(env.service.view().state.publication).toMatchObject({ status: "queued", title: "feat(web): add a repeat button" });
    env.tasks.updatePublication(publication.id, { status: "published", step: "deploy", commitSha: "abc1234def" }, env.at());
    mkdirSync(join(env.workspace, ".git"), { recursive: true });
    await env.session.tick();
    expect(env.prompts.at(-1)).toBe("[Aviso del sistema] La publicación «feat(web): add a repeat button» terminó bien: ya está en producción (commit abc1234).");
    expect(env.gitCalls.some((args) => args[0] === "reset")).toBe(true);
    expect(env.store.state()).toMatchObject({ resetNeeded: false, reportedTaskId: taskId });
    expect(env.service.view().state.publication).toBeUndefined();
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
    const store = new BuildChatStore(db);
    const prompts: string[] = [];
    const session = new BuildSession({
      store,
      tasks: new TaskStore(db),
      layout: new WorkLayout(join(root, "work")),
      workspace: join(root, "work", "build", "repo"),
      projectDir: join(root, "work", "projects", "jarvis"),
      model: "m",
      reviewerModel: "m",
      env: {},
      log: { info: () => {}, warn: () => {} },
      timezone: "America/Argentina/Buenos_Aires",
      queryFn: ((input: { prompt: string }) => (prompts.push(input.prompt), Object.assign((async function* () {})(), { interrupt: async () => {} }))) as never,
      setup: async () => {},
    });
    return { repo, store, session, prompts, workspace: join(root, "work", "build", "repo") };
  }

  it("carries unpublished work onto a commit someone else published meanwhile", async () => {
    const env = production();
    env.store.post("owner", "empezá", new Date());
    await env.session.tick();
    writeFileSync(join(env.workspace, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(env.repo, "b.ts"), "export const b = 2;\n");
    git(env.repo, "commit", "-qam", "someone else");

    env.store.post("owner", "seguí", new Date());
    await env.session.tick();
    expect(env.store.state().baseCommit).toBe(git(env.repo, "rev-parse", "HEAD"));
    expect(readFileSync(join(env.workspace, "a.ts"), "utf8")).toBe("export const a = 2;\n");
    expect(readFileSync(join(env.workspace, "b.ts"), "utf8")).toBe("export const b = 2;\n");
    expect(env.prompts.at(-1)).toContain("puse tu trabajo sin publicar encima de la versión nueva");
  });

  it("leaves conflicts marked for the agent when both touched the same lines", async () => {
    const env = production();
    env.store.post("owner", "empezá", new Date());
    await env.session.tick();
    writeFileSync(join(env.workspace, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(env.repo, "a.ts"), "export const a = 3;\n");
    git(env.repo, "commit", "-qam", "someone else");

    env.store.post("owner", "seguí", new Date());
    await env.session.tick();
    expect(readFileSync(join(env.workspace, "a.ts"), "utf8")).toContain("<<<<<<<");
    expect(env.prompts.at(-1)).toContain("Hay conflictos en a.ts");
  });
});
