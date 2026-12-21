import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { GitHubError, type GitHubClient } from "../integrations/github/github-client.js";
import type { ServiceAccountStore } from "../integrations/service-accounts.js";
import type { VercelClient } from "../integrations/vercel/vercel-client.js";
import { ProjectShipper } from "../projects/project-shipper.js";
import { ProjectError, RepoProjects } from "../projects/repo-projects.js";
import type { PublicationSpool } from "../publisher/spool.js";
import { TaskService } from "../tasks/task-service.js";
import { TaskStore } from "../tasks/task-store.js";
import { WorkLayout } from "../tasks/workspace.js";
import { BuildChatService } from "./build-chat-service.js";
import { BuildChatStore } from "./build-chat-store.js";
import { buildRepoSource, type BuildRepoSource } from "./build-repos.js";
import type { BuildSession } from "./build-session.js";
import { BuildSessions, buildPaths, sessionBranch } from "./build-sessions.js";

const TOKEN = "ghp_construirSecretToken123";
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = () => new Promise((resolve) => setImmediate(resolve));

type Script = (interrupted: () => boolean) => AsyncGenerator<SDKMessage>;
interface Turn {
  prompt: string;
  options: Options;
}

/** A fake `query` that keeps each turn's first message and options, and runs the script named by its words. */
function capturingQuery(scripts: Record<string, Script>, turns: Turn[]) {
  return ((input: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    let interrupted = false;
    async function* run() {
      const first = await input.prompt[Symbol.asyncIterator]().next();
      const prompt = first.done ? "" : String(first.value.message.content);
      turns.push({ prompt, options: input.options });
      const key = Object.keys(scripts).find((word) => prompt.includes(word));
      if (key) yield* scripts[key]!(() => interrupted);
    }
    return Object.assign(run(), { interrupt: async () => void (interrupted = true) });
  }) as never;
}

const init = () => ({ type: "system", subtype: "init", session_id: "s1" }) as unknown as SDKMessage;
const say = (text: string) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } }) as unknown as SDKMessage;
const done = () => ({ type: "result", subtype: "success", session_id: "s1" }) as unknown as SDKMessage;
const answer: Script = async function* () {
  yield init();
  yield say("El README tiene el nombre del proyecto.");
  yield done();
};

/** A "GitHub" of bare repositories with one commit on main, the owner's connection, and the server and runner sides of Construir. */
function world(scripts: Record<string, Script> = {}) {
  const root = mkdtempSync(join(tmpdir(), "jarvis-construir-repos-"));
  dirs.push(root);
  const origins: Record<string, string> = {};
  const origin = (repo: string) => {
    const bare = join(root, "github", `${repo.replace("/", "__")}.git`);
    mkdirSync(bare, { recursive: true });
    git(bare, "init", "--quiet", "--bare");
    const seed = mkdtempSync(join(root, "seed-"));
    git(seed, "init", "--quiet");
    writeFileSync(join(seed, "README.md"), `# ${repo}\n`);
    git(seed, "add", "-A");
    git(seed, "commit", "--quiet", "-m", "init");
    git(seed, "push", "--quiet", bare, "HEAD:main");
    origins[repo] = bare;
    return bare;
  };
  const pulls: { repo: string; head: string; base: string }[] = [];
  const guarded = new Set<string>();
  const github = {
    requiresPullRequest: async (_token: string, fullName: string) => guarded.has(fullName),
    repo: async (_token: string, fullName: string) => {
      if (!origins[fullName]) throw new GitHubError("not_found", 404);
      return { full_name: fullName, html_url: `https://github.com/${fullName}`, default_branch: "main", private: true, owner: { login: fullName.split("/")[0] }, name: fullName.split("/")[1] };
    },
    repos: async () => Object.keys(origins).map((fullName) => ({ full_name: fullName, private: true })),
    profile: async () => ({ login: "owner", id: 7 }),
    openPull: async () => undefined,
    mergePull: async () => {},
    createPull: async (_token: string, repo: string, input: { head: string; base: string }) => {
      if (pulls.some((pull) => pull.repo === repo && pull.head === input.head)) throw new GitHubError("conflict", 422);
      pulls.push({ repo, head: input.head, base: input.base });
      return { url: `https://github.com/${repo}/pull/${pulls.length}`, number: pulls.length };
    },
  } as unknown as GitHubClient;
  const accounts = { token: (provider: string) => (provider === "github" ? TOKEN : undefined), get: () => ({ account: "owner" }) } as unknown as ServiceAccountStore;
  const workRoot = join(root, "work");
  const layout = new WorkLayout(workRoot);
  const remote = (repo: string) => origins[repo]!;
  const repoProjects = new RepoProjects({ github, accounts, projectsDir: layout.projectsDir, remote });
  const db = openMigratedDatabase(":memory:", workMigrations);
  const chats = new BuildChatStore(db);
  const tasks = new TaskStore(db);
  const now = new Date("2026-12-18T10:00:00Z");
  tasks.beat(now, {});
  const service = new BuildChatService(chats, tasks, () => now, buildRepoSource(repoProjects));
  const spool = { available: () => true, submit: vi.fn(), result: () => undefined } as unknown as PublicationSpool;
  const shipper = new ProjectShipper({ github, vercel: {} as VercelClient, accounts, layout, remote, projects: repoProjects });
  const taskService = new TaskService(tasks, layout, { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 }, spool, shipper);
  const turns: Turn[] = [];
  const logs: string[] = [];
  const log = { info: (data: object, message?: string) => logs.push(JSON.stringify([data, message])), warn: (data: object, message?: string) => logs.push(JSON.stringify([data, message])) };
  const manager = new BuildSessions({
    chats,
    tasks,
    layout,
    model: "claude-sonnet-5-5",
    reviewerModel: "claude-sonnet-5-5",
    env: { PATH: process.env.PATH ?? "" },
    log,
    timezone: "America/Argentina/Buenos_Aires",
    now: () => now,
    queryFn: capturingQuery({ README: answer, ...scripts }, turns),
    maxRunning: 2,
    repoWait: { pollMs: 5, maxMs: 10_000 },
  });
  const session = (id: string) => (manager as unknown as { sessions: Map<string, BuildSession> }).sessions.get(id)!;
  const open = async (repo: string) => {
    const created = await service.session({ action: "create", repo });
    if (!created.sessionId) throw new Error(created.error);
    return created.sessionId;
  };
  const jarvis = async () => {
    const checkout = join(layout.projectsDir, "jarvis", "repo");
    mkdirSync(checkout, { recursive: true });
    git(checkout, "init", "--quiet");
    writeFileSync(join(checkout, "README.md"), "# JARVIS\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "init");
    const created = await service.session({ action: "create" });
    const id = created.sessionId!;
    service.request("¿Qué hay en el README?", undefined, id);
    await manager.tick();
    return id;
  };
  const openRepo = async (id: string, repo: string) => {
    const opening = (manager as unknown as { sessions: Map<string, BuildSession> }).sessions.get(id)!.openRepo(repo);
    await vi.waitFor(() => expect(chats.session(id).openedRepos().some((opened) => opened.status === "requested")).toBe(true));
    await service.prepareRepos();
    return opening;
  };
  const publish = async (id: string) => {
    const taskId = chats.session(id).state().shipTaskId!;
    taskService.autoPublish(now);
    await vi.waitFor(() => expect(tasks.publication(taskId)?.status).toMatch(/published|failed/));
    return tasks.publication(taskId)!;
  };
  return { root, workRoot, origin, guarded, pulls, chats, tasks, service, spool, manager, turns, logs, session, open, jarvis, openRepo, publish, paths: buildPaths(workRoot), checkout: (project: string) => join(layout.projectsDir, project, "repo") };
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "objects" ? [] : filesUnder(path);
    return statSync(path).size < 1_000_000 ? [path] : [];
  });
}

describe("Construir sessions on the owner's repositories", () => {
  it("opens a session on a picked repository, in its own worktree of that repository, and answers a question without publishing", async () => {
    const env = world();
    env.origin("owner/app");
    expect(await env.service.repos()).toEqual({ repos: [{ repo: "owner/app", private: true }] });

    const id = await env.open("owner/app");
    expect(env.chats.get(id)).toMatchObject({ project: "gh-owner-app", repo: { repo: "owner/app", base: "main" } });
    expect(env.service.sessions()).toEqual([expect.objectContaining({ id, project: "gh-owner-app", projectName: "owner/app" })]);
    expect(env.service.view(id).sessions?.[0]?.projectName).toBe("owner/app");

    env.service.request("¿Qué hay en el README?", undefined, id);
    await env.manager.tick();
    const worktree = env.chats.get(id)!.worktree!;
    expect(worktree).toBe(env.paths.session(id));
    expect(existsSync(join(env.workRoot, "build-git", "owner__app.git"))).toBe(true);
    expect(git(worktree, "rev-parse", "--git-common-dir")).toBe(join(env.workRoot, "build-git", "owner__app.git"));
    expect(readFileSync(join(worktree, "README.md"), "utf8")).toBe("# owner/app\n");
    expect(git(worktree, "rev-parse", "HEAD")).toBe(git(env.checkout("gh-owner-app"), "rev-parse", "HEAD"));

    const prompt = String((env.turns[0]!.options.systemPrompt as { append: string }).append);
    expect(prompt).toContain("repositorio de GitHub owner/app");
    expect(prompt).toContain("Ser de Lorenzo no decide a qué rama va");
    expect(prompt).toContain(`en la rama ${sessionBranch(id)} y abre un pull request contra main de owner/app`);
    expect(prompt).not.toContain("El servidor y el chat de JARVIS");
    expect(env.chats.session(id).messages().at(-1)?.text).toBe("El README tiene el nombre del proyecto.");
    expect(env.chats.session(id).state()).toMatchObject({ status: "idle", work: false });
    expect(env.chats.session(id).state().shipTaskId).toBeUndefined();
    expect(env.tasks.list("all", 10)).toEqual([]);
  });

  it("never lets the GitHub token reach the session, its copies of the code or the logs", async () => {
    const env = world();
    env.origin("owner/app");
    const id = await env.open("owner/app");
    env.service.request("¿Qué hay en el README?", undefined, id);
    await env.manager.tick();

    const header = Buffer.from(`${TOKEN}:x-oauth-basic`).toString("base64");
    const leaks = (text: string) => text.includes(TOKEN) || text.includes(header);
    const turn = env.turns[0]!;
    expect(leaks(JSON.stringify(turn.options.env))).toBe(false);
    expect(Object.keys(turn.options.env ?? {}).some((key) => key.startsWith("GIT_CONFIG"))).toBe(false);
    expect(leaks(turn.prompt)).toBe(false);
    expect(leaks(String((turn.options.systemPrompt as { append: string }).append))).toBe(false);
    expect(env.logs.some(leaks)).toBe(false);
    const files = filesUnder(env.workRoot);
    expect(files.some((file) => file.endsWith(join("build-git", "owner__app.git", "config")))).toBe(true);
    expect(files.filter((file) => leaks(readFileSync(file, "latin1")))).toEqual([]);
  });

  it("publishes onto the base branch when the repository's instructions ask for it, through the task shipper, never the JARVIS publisher, and moves onto what it shipped", async () => {
    const env = world();
    const origin = env.origin("owner/app");
    const id = await env.open("owner/app");
    env.service.request("¿Qué hay en el README?", undefined, id);
    await env.manager.tick();
    const worktree = env.chats.get(id)!.worktree!;
    writeFileSync(join(worktree, "feature.ts"), "export const answer = 42;\n");

    const reason = "CLAUDE.md: «los cambios van directo a main»";
    expect(await env.session(id).ship({ commitTitle: "feat: add the answer", summary: "Agrega la respuesta.", destination: "base", reason })).toContain("Listo: lo mandé a publicar en owner/app");
    const task = env.tasks.require(env.chats.session(id).state().shipTaskId!);
    expect(task).toMatchObject({ status: "ready", project: "gh-owner-app", source: "build-chat", target: { kind: "github", repo: "owner/app", base: "main", branch: sessionBranch(id) } });
    expect(task.report?.destination).toEqual({ to: "base", reason });

    const publication = await env.publish(id);
    expect(publication).toMatchObject({ kind: "main", status: "published" });
    expect(env.spool.submit).not.toHaveBeenCalled();
    expect(git(origin, "log", "-1", "--format=%an|%s", "main")).toBe("owner|feat: add the answer");
    expect(git(origin, "show", "main:feature.ts")).toBe("export const answer = 42;");
    expect(git(env.checkout("gh-owner-app"), "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "main"));

    await env.manager.tick();
    expect(env.turns.at(-1)?.prompt).toContain("terminó bien: ya está en la rama main de owner/app (commit");
    expect(git(worktree, "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "main"));
    expect(git(worktree, "status", "--porcelain")).toBe("");
  });

  it("publishes as one pull request per session when the repository says nothing, even on the owner's own, and every publication adds to it without rewriting it", async () => {
    const env = world();
    const origin = env.origin("owner/app");
    const id = await env.open("owner/app");
    expect(env.chats.get(id)?.repo).toEqual({ repo: "owner/app", base: "main" });
    env.service.request("¿Qué hay en el README?", undefined, id);
    await env.manager.tick();
    const prompt = String((env.turns[0]!.options.systemPrompt as { append: string }).append);
    expect(prompt).toContain(`rama ${sessionBranch(id)} y abre un pull request contra main de owner/app`);
    const worktree = env.chats.get(id)!.worktree!;

    writeFileSync(join(worktree, "one.ts"), "export const one = 1;\n");
    await env.session(id).ship({ commitTitle: "feat: add one", summary: "Uno." });
    expect(env.tasks.require(env.chats.session(id).state().shipTaskId!).report?.destination).toEqual({ to: "pull_request", reason: expect.stringContaining("no dicen") });
    const first = await env.publish(id);
    expect(first).toMatchObject({ kind: "pr", status: "published", url: "https://github.com/owner/app/pull/1" });
    expect(env.pulls).toEqual([{ repo: "owner/app", head: sessionBranch(id), base: "main" }]);
    expect(git(origin, "log", "-1", "--format=%s", "main")).toBe("init");
    await env.manager.tick();
    expect(env.turns.at(-1)?.prompt).toContain("el pull request contra main de owner/app está al día (https://github.com/owner/app/pull/1)");

    writeFileSync(join(worktree, "two.ts"), "export const two = 2;\n");
    expect(await env.session(id).ship({ commitTitle: "feat: add two", summary: "Dos." })).toContain("Listo:");
    expect(await env.publish(id)).toMatchObject({ kind: "pr", status: "published" });
    expect(env.pulls).toHaveLength(1);
    expect(git(origin, "ls-tree", "--name-only", sessionBranch(id)).split("\n").sort()).toEqual(["README.md", "one.ts", "two.ts"]);
    expect(git(origin, "rev-list", "--count", `${first.commitSha}..${sessionBranch(id)}`)).toBe("1");
    expect(git(origin, "log", "-1", "--format=%s", "main")).toBe("init");
    expect(env.spool.submit).not.toHaveBeenCalled();
  });

  it("leaves the empty files Claude Code's sandbox puts in its worktree out of the summary and of what it publishes", async () => {
    let worktree = "";
    const work: Script = async function* () {
      yield init();
      yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "one.ts" } }] } } as unknown as SDKMessage;
      for (const stub of [".env", ".npmrc", "yarn.lock", "package-lock.json", "bunfig.toml"]) writeFileSync(join(worktree, stub), "");
      writeFileSync(join(worktree, "one.ts"), "export const one = 1;\n");
      writeFileSync(join(worktree, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      yield { type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } } as unknown as SDKMessage;
      yield say("Listo.");
      yield done();
    };
    const env = world({ Agregá: work });
    const origin = env.origin("owner/app");
    const id = await env.open("owner/app");
    worktree = env.paths.session(id);
    env.service.request("Agregá one", undefined, id);
    await env.manager.tick();

    const summary = env.chats.session(id).timeline().find((message) => message.tool?.name === "cambios");
    expect(summary?.text).toBe("2 archivos cambiados en esta sesión");
    expect(summary?.tool?.files?.sort()).toEqual(["one.ts", "pnpm-lock.yaml"]);
    await env.session(id).ship({ commitTitle: "feat: add one", summary: "Uno." });
    expect(await env.publish(id)).toMatchObject({ kind: "pr", status: "published" });
    expect(git(origin, "ls-tree", "--name-only", sessionBranch(id)).split("\n").sort()).toEqual(["README.md", "one.ts", "pnpm-lock.yaml"]);
  });

  it("puts its work on top when the base branch moved, keeps conflicts marked and refuses to publish them", async () => {
    const env = world();
    const origin = env.origin("owner/app");
    const id = await env.open("owner/app");
    env.service.request("¿Qué hay en el README?", undefined, id);
    await env.manager.tick();
    const worktree = env.chats.get(id)!.worktree!;
    writeFileSync(join(worktree, "README.md"), "# owner/app\n\nmine\n");
    const elsewhere = mkdtempSync(join(env.root, "laptop-"));
    git(elsewhere, "clone", "--quiet", origin, ".");
    writeFileSync(join(elsewhere, "README.md"), "# owner/app\n\ntheirs\n");
    git(elsewhere, "commit", "--quiet", "-am", "theirs");
    git(elsewhere, "push", "--quiet", "origin", "HEAD:main");

    await env.session(id).ship({ commitTitle: "docs: say whose it is", summary: "x", destination: "base", reason: "CONTRIBUTING.md pide push a main" });
    expect(await env.publish(id)).toMatchObject({ status: "failed", step: "apply" });
    expect(git(env.checkout("gh-owner-app"), "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "main"));
    await env.manager.tick();
    expect(env.turns.at(-1)?.prompt).toContain("falló en el paso apply");

    expect(await env.session(id).ship({ commitTitle: "docs: say whose it is", summary: "x" })).toContain("otra versión de la rama main. Puse tu trabajo encima y quedaron conflictos en README.md");
    expect(readFileSync(join(worktree, "README.md"), "utf8")).toContain("<<<<<<<");
    expect(await env.session(id).ship({ commitTitle: "docs: say whose it is", summary: "x" })).toContain("conflictos sin resolver en README.md");
    expect(git(origin, "log", "-1", "--format=%s", "main")).toBe("theirs");
  });

  it("opens a pull request when GitHub protects the base branch, even if the instructions ask for a direct push", async () => {
    const env = world();
    const origin = env.origin("owner/app");
    env.guarded.add("owner/app");
    const id = await env.open("owner/app");
    env.service.request("¿Qué hay en el README?", undefined, id);
    await env.manager.tick();
    writeFileSync(join(env.chats.get(id)!.worktree!, "feature.ts"), "export const answer = 42;\n");
    await env.session(id).ship({ commitTitle: "feat: add the answer", summary: "x", destination: "base", reason: "README: push a main" });

    expect(await env.publish(id)).toMatchObject({ kind: "pr", status: "published", message: expect.stringContaining("protegida") });
    expect(git(origin, "log", "-1", "--format=%s", "main")).toBe("init");
    expect(git(origin, "show", `${sessionBranch(id)}:feature.ts`)).toBe("export const answer = 42;");
    await env.manager.tick();
    expect(env.turns.at(-1)?.prompt).toContain("el pull request contra main de owner/app está al día");
    expect(env.turns.at(-1)?.prompt).toContain("protegida");
  });

  it("keeps two sessions on the same repository apart: each sees only its own unpublished work", async () => {
    const env = world();
    env.origin("owner/app");
    const one = await env.open("owner/app");
    const two = await env.open("owner/app");
    env.service.request("¿Qué hay en el README?", undefined, one);
    env.service.request("¿Qué hay en el README?", undefined, two);
    await env.manager.tick();
    const [first, second] = [one, two].map((id) => env.chats.get(id)!.worktree!);
    expect(first).not.toBe(second);
    writeFileSync(join(first!, "mine.ts"), "export const mine = 1;\n");
    writeFileSync(join(first!, "README.md"), "# cambiado en la primera\n");

    expect(existsSync(join(second!, "mine.ts"))).toBe(false);
    expect(readFileSync(join(second!, "README.md"), "utf8")).toBe("# owner/app\n");
    expect(git(second!, "status", "--porcelain")).toBe("");
    expect(git(first!, "status", "--porcelain")).toContain("README.md");
    expect(git(first!, "status", "--porcelain")).toContain("?? mine.ts");
    expect([one, two].map((id) => env.chats.session(id).state().status)).toEqual(["idle", "idle"]);
    expect(env.logs.filter((line) => line.includes("build session failed"))).toEqual([]);
  });

  it("integrates two sessions publishing to the same repository: the second goes on top of the first, nothing is overwritten", async () => {
    const env = world();
    const origin = env.origin("owner/app");
    const [one, two] = [await env.open("owner/app"), await env.open("owner/app")];
    for (const id of [one, two]) env.service.request("¿Qué hay en el README?", undefined, id);
    await env.manager.tick();
    const direct = { destination: "base" as const, reason: "CLAUDE.md: push a main" };
    writeFileSync(join(env.chats.get(one)!.worktree!, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(env.chats.get(two)!.worktree!, "b.ts"), "export const b = 1;\n");

    const [first, second] = await Promise.all([env.session(one).ship({ commitTitle: "feat: add a", summary: "a", ...direct }), env.session(two).ship({ commitTitle: "feat: add b", summary: "b", ...direct })]);
    expect(first).toMatch(/^Listo:/);
    expect(second).toContain("está publicando ahora");
    expect(await env.publish(one)).toMatchObject({ status: "published" });
    await env.manager.tick();
    expect(env.chats.session(two).state().publishWaiting).toBe(false);

    expect(await env.session(two).ship({ commitTitle: "feat: add b", summary: "b", ...direct })).toContain("puse tu trabajo encima de la versión nueva de la rama main, sin conflictos");
    expect(await env.publish(two)).toMatchObject({ status: "published" });
    expect(git(origin, "log", "--format=%s", "main").split("\n")).toEqual(["feat: add b", "feat: add a", "init"]);
    expect(git(origin, "ls-tree", "--name-only", "main").split("\n").sort()).toEqual(["README.md", "a.ts", "b.ts"]);
  });

  it("leaves a real conflict between two sessions marked in the second one's copy, with both sides, and publishes nothing over the first", async () => {
    const env = world();
    const origin = env.origin("owner/app");
    const [one, two] = [await env.open("owner/app"), await env.open("owner/app")];
    for (const id of [one, two]) env.service.request("¿Qué hay en el README?", undefined, id);
    await env.manager.tick();
    const direct = { destination: "base" as const, reason: "CLAUDE.md: push a main" };
    writeFileSync(join(env.chats.get(one)!.worktree!, "README.md"), "# owner/app\n\nde la primera\n");
    const second = env.chats.get(two)!.worktree!;
    writeFileSync(join(second, "README.md"), "# owner/app\n\nde la segunda\n");
    await env.session(one).ship({ commitTitle: "docs: first", summary: "a", ...direct });
    expect(await env.publish(one)).toMatchObject({ status: "published" });
    await env.manager.tick();

    expect(await env.session(two).ship({ commitTitle: "docs: second", summary: "b", ...direct })).toContain("quedaron conflictos en README.md");
    const readme = readFileSync(join(second, "README.md"), "utf8");
    expect(readme).toContain("de la primera");
    expect(readme).toContain("de la segunda");
    expect(env.chats.session(two).state().shipTaskId).toBeUndefined();
    expect(git(origin, "log", "--format=%s", "main").split("\n")).toEqual(["docs: first", "init"]);
  });

  it("runs sessions on two repositories at once, each from its own clone, and lets both publish", async () => {
    const gate = { open: false };
    const blocking: Script = async function* () {
      yield init();
      while (!gate.open) await wait(2);
      yield say("Hecho.");
      yield done();
    };
    const env = world({ uno: blocking, dos: blocking });
    env.origin("owner/app");
    env.origin("owner/web");
    const app = await env.open("owner/app");
    const web = await env.open("owner/web");
    env.service.request("uno", undefined, app);
    env.service.request("dos", undefined, web);
    const ticking = env.manager.tick();
    await vi.waitFor(() => expect(env.turns).toHaveLength(2));
    await flush();
    expect([app, web].map((id) => env.chats.session(id).state().status)).toEqual(["thinking", "thinking"]);
    expect(readFileSync(join(env.paths.session(app), "README.md"), "utf8")).toBe("# owner/app\n");
    expect(readFileSync(join(env.paths.session(web), "README.md"), "utf8")).toBe("# owner/web\n");
    gate.open = true;
    await ticking;

    writeFileSync(join(env.paths.session(app), "a.ts"), "export const a = 1;\n");
    writeFileSync(join(env.paths.session(web), "w.ts"), "export const w = 1;\n");
    const answers = await Promise.all([env.session(app).ship({ commitTitle: "feat(app): add the a constant", summary: "a" }), env.session(web).ship({ commitTitle: "feat(web): add the w constant", summary: "w" })]);
    expect(answers).toEqual([expect.stringMatching(/^Listo:/), expect.stringMatching(/^Listo:/)]);
    expect(env.tasks.readyToPublish().map((task) => task.project).sort()).toEqual(["gh-owner-app", "gh-owner-web"]);
  });
});

describe("Construir opening another repository from a JARVIS session", () => {
  it("starts every new session on JARVIS and opens another repository in its own worktree, without the token", async () => {
    const env = world();
    env.origin("owner/app");
    const id = await env.jarvis();
    expect(env.chats.get(id)).toMatchObject({ project: "jarvis" });
    expect(env.chats.get(id)?.repo).toBeUndefined();
    const prompt = String((env.turns[0]!.options.systemPrompt as { append: string }).append);
    expect(prompt).toContain("mcp__jarvis__repositorio");
    expect(prompt).not.toContain("+ Nueva");

    const answer = await env.openRepo(id, "https://github.com/owner/app");
    const place = join(env.workRoot, "build", "session-repos", id, "owner__app");
    expect(answer).toContain(`Listo: owner/app (rama main) está en ${place}`);
    expect(env.chats.session(id).openedRepo("owner/app")).toMatchObject({ status: "ready", worktree: place, ready: { repo: "owner/app", base: "main", project: "gh-owner-app" } });
    expect(readFileSync(join(place, "README.md"), "utf8")).toBe("# owner/app\n");
    expect(git(place, "rev-parse", "--git-common-dir")).toBe(join(env.workRoot, "build-git", "owner__app.git"));
    expect(git(env.chats.get(id)!.worktree!, "rev-parse", "--git-common-dir")).toBe(join(env.workRoot, "build-git", "jarvis.git"));
    expect(await env.openRepo(id, "owner/app")).toContain("Listo: owner/app");

    const header = Buffer.from(`${TOKEN}:x-oauth-basic`).toString("base64");
    const leaks = (text: string) => text.includes(TOKEN) || text.includes(header);
    expect(leaks(answer)).toBe(false);
    expect(leaks(JSON.stringify(env.turns.map((turn) => turn.options.env)))).toBe(false);
    expect(env.logs.some(leaks)).toBe(false);
    expect(filesUnder(env.workRoot).filter((file) => leaks(readFileSync(file, "latin1")))).toEqual([]);
  });

  it("publishes the opened repository through the task shipper as a pull request, or onto its base when its instructions say so, and never through the JARVIS publisher", async () => {
    const env = world();
    const origin = env.origin("owner/app");
    const id = await env.jarvis();
    await env.openRepo(id, "owner/app");
    const place = env.chats.session(id).openedRepo("owner/app")!.worktree!;
    writeFileSync(join(place, "one.ts"), "export const one = 1;\n");

    expect(await env.session(id).ship({ commitTitle: "feat: add one", summary: "Uno.", repositorio: "owner/app" })).toContain("Listo: lo mandé a publicar en owner/app");
    const task = env.tasks.require(env.chats.session(id).state().shipTaskId!);
    expect(task).toMatchObject({ status: "ready", project: "gh-owner-app", kind: "internal", target: { kind: "github", repo: "owner/app", base: "main", branch: sessionBranch(id) } });
    expect(task.report?.destination).toEqual({ to: "pull_request", reason: expect.stringContaining("no dicen") });
    expect(await env.publish(id)).toMatchObject({ kind: "pr", status: "published" });
    expect(env.pulls).toEqual([{ repo: "owner/app", head: sessionBranch(id), base: "main" }]);
    expect(git(origin, "log", "-1", "--format=%s", "main")).toBe("init");
    await env.manager.tick();
    expect(env.turns.at(-1)?.prompt).toContain("el pull request contra main de owner/app está al día");
    expect(env.chats.session(id).state().resetNeeded).toBe(false);

    writeFileSync(join(place, "two.ts"), "export const two = 2;\n");
    const reason = "CLAUDE.md: «los cambios van directo a main»";
    await env.session(id).ship({ commitTitle: "feat: add two", summary: "Dos.", repositorio: "owner/app", destination: "base", reason });
    expect(await env.publish(id)).toMatchObject({ kind: "main", status: "published" });
    expect(git(origin, "log", "-1", "--format=%an|%s", "main")).toBe("owner|feat: add two");
    expect(git(origin, "show", "main:two.ts")).toBe("export const two = 2;");
    expect(env.spool.submit).not.toHaveBeenCalled();
  });

  it("opens a pull request on an opened repository whose base branch GitHub protects", async () => {
    const env = world();
    const origin = env.origin("owner/app");
    env.guarded.add("owner/app");
    const id = await env.jarvis();
    await env.openRepo(id, "owner/app");
    writeFileSync(join(env.chats.session(id).openedRepo("owner/app")!.worktree!, "a.ts"), "export const a = 1;\n");
    await env.session(id).ship({ commitTitle: "feat: add a", summary: "a", repositorio: "owner/app", destination: "base", reason: "README: push a main" });
    expect(await env.publish(id)).toMatchObject({ kind: "pr", status: "published", message: expect.stringContaining("protegida") });
    expect(git(origin, "log", "-1", "--format=%s", "main")).toBe("init");
  });

  it("says why a repository cannot be opened, and never opens or ships JARVIS as another repository", async () => {
    const env = world();
    const id = await env.jarvis();
    expect(await env.openRepo(id, "owner/nada")).toContain("No pude abrir owner/nada: No encontré owner/nada");
    expect(await env.session(id).openRepo("no es un repo")).toContain("No reconozco ese repositorio");
    expect(await env.session(id).openRepo("lminervino18/jarvis-personal-assistant")).toContain("Esta sesión ya es JARVIS");
    expect(await env.session(id).ship({ commitTitle: "feat: add a", summary: "a", repositorio: "owner/otro" })).toContain("Primero abrí owner/otro con repositorio");

    env.origin("owner/app");
    const app = await env.open("owner/app");
    env.service.request("¿Qué hay en el README?", undefined, app);
    await env.manager.tick();
    expect(await env.session(app).openRepo("lminervino18/jarvis-personal-assistant")).toContain("sus cambios salen solo desde una sesión de JARVIS");
    expect(await env.session(app).ship({ commitTitle: "feat: add a", summary: "a", repositorio: "lminervino18/jarvis-personal-assistant" })).toContain("sus cambios salen solo desde una sesión de JARVIS");
  });

  it("keeps what an opened repository had not published when the session is deleted, and removes its copy", async () => {
    const env = world();
    env.origin("owner/app");
    const id = await env.jarvis();
    await env.openRepo(id, "owner/app");
    const place = env.chats.session(id).openedRepo("owner/app")!.worktree!;
    writeFileSync(join(place, "draft.ts"), "export const draft = 1;\n");

    await env.service.session({ action: "end", sessionId: id });
    await env.manager.tick();
    expect(existsSync(place)).toBe(false);
    expect(readFileSync(join(env.workRoot, "build-archive", `${id}--owner__app.patch`), "utf8")).toContain("draft.ts");
    expect(env.chats.session(id).openedRepo("owner/app")?.worktree).toBeUndefined();
  });
});

describe("Construir's repository choices on the server", () => {
  const source = (prepare: BuildRepoSource["prepare"]): BuildRepoSource => ({ list: async () => [{ repo: "owner/app", private: false }], prepare });

  function service(repos?: BuildRepoSource) {
    const db = openMigratedDatabase(":memory:", workMigrations);
    return new BuildChatService(new BuildChatStore(db), new TaskStore(db), () => new Date("2026-12-18T10:00:00Z"), repos);
  }

  it("keeps JARVIS as the default and says why a repository cannot be opened", async () => {
    const none = service();
    expect(await none.repos()).toEqual({ repos: [], error: expect.stringContaining("GitHub no está conectado") });
    expect(await none.session({ action: "create", repo: "owner/app" })).toEqual({ error: expect.stringContaining("GitHub no está conectado") });
    const jarvis = await none.session({ action: "create" });
    expect(none.sessions()).toEqual([expect.objectContaining({ id: jarvis.sessionId, project: "jarvis", projectName: "JARVIS" })]);
    expect(await none.session({ action: "create", project: "otro" })).toEqual({ error: expect.stringContaining("no existe") });

    const missing = service(source(async () => { throw new ProjectError("not_found", "No encontré owner/nada, o la cuenta de GitHub conectada no tiene acceso."); }));
    expect(await missing.session({ action: "create", repo: "owner/nada" })).toEqual({ error: "No encontré owner/nada, o la cuenta de GitHub conectada no tiene acceso." });
    const broken = service(source(async () => { throw new Error(`fatal: could not read ${TOKEN}`); }));
    const failed = await broken.session({ action: "create", repo: "owner/app" });
    expect(failed.error).toBe("No pude preparar el repositorio; probá de nuevo en un rato.");
    expect(await missing.repos()).toEqual({ repos: [{ repo: "owner/app", private: false }] });
  });

  it("keeps clients from before sessions, and JARVIS's own notices, on JARVIS even when a repository session is newer", async () => {
    let at = new Date("2026-12-18T10:00:00Z");
    const db = openMigratedDatabase(":memory:", workMigrations);
    const chats = new BuildChatStore(db);
    const repos = source(async () => ({ project: "gh-owner-app", repo: { repo: "owner/app", base: "main" } }));
    const service = new BuildChatService(chats, new TaskStore(db), () => at, repos);
    const jarvis = (await service.session({ action: "create" })).sessionId!;
    at = new Date("2026-12-18T10:05:00Z");
    const repo = (await service.session({ action: "create", repo: "owner/app" })).sessionId!;

    expect(service.view(undefined).sessionId).toBe(repo);
    expect(service.view(undefined, true).sessionId).toBe(jarvis);
    expect(service.request("Agregá un botón")).toBe(jarvis);
    expect(service.postNotice("La build de iPhone falló.")).toBe(true);
    expect(chats.session(jarvis).messages().map((message) => message.text)).toEqual(["Agregá un botón", "La build de iPhone falló."]);
    expect(chats.session(repo).messages()).toEqual([]);
  });
});
