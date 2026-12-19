import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { FIRST_SESSION, type BuildChatStore, type BuildSessionInfo } from "./build-chat-store.js";
import { BuildSession, cleanBuildReviews, type BuildSessionDeps } from "./build-session.js";

const exec = promisify(execFile);
const TICK_MS = 1_000;

/** The branch a session's pull requests come from, one per session so each publication updates the same pull request. */
export const sessionBranch = (id: string) => `jarvis/construir-${id.slice(0, 8).toLowerCase()}`;

export interface BuildSessionsDeps extends Omit<BuildSessionDeps, "store" | "workspace" | "mirror" | "projectDir" | "repo" | "lock" | "otherPublishing" | "openedPlace"> {
  chats: BuildChatStore;
  /** How many sessions may run a turn at once; the rest wait in line. */
  maxRunning?: number;
}

/** Paths Construir keeps under the work directory. */
export function buildPaths(root: string) {
  return {
    /** The checkout Construir had before sessions, kept for the session the migration made from it. */
    legacy: join(root, "build", "repo"),
    session: (id: string) => join(root, "build", "sessions", id),
    /** The bare clone a session's worktree comes from: one for JARVIS, one per repository as `owner__name`. */
    mirror: (info: Pick<BuildSessionInfo, "project" | "repo">) => join(root, "build-git", `${info.repo ? info.repo.repo.replace("/", "__") : info.project}.git`),
    /** The copies of other repositories a session opened with `repositorio`, one folder per repository. */
    openedRoot: (id: string) => join(root, "build", "session-repos", id),
    archive: (id: string) => join(root, "build-archive", `${id}.patch`),
    openedArchive: (id: string, repo: string) => join(root, "build-archive", `${id}--${repo.replace("/", "__")}.patch`),
    project: (project: string) => join(root, "projects", project),
  };
}

/**
 * Runs every open Construir session in the agent runner: one `BuildSession` each, at most
 * `maxRunning` turns at once (the rest show «en cola», first come first served), one publication
 * preparation at a time per project, and ended sessions stopped and archived. Closing the app or
 * switching screens never reaches here: sessions keep running until they end.
 */
export class BuildSessions {
  private readonly sessions = new Map<string, BuildSession>();
  private readonly ending = new Set<string>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private timer: NodeJS.Timeout | undefined;
  private readonly paths;

  constructor(private readonly deps: BuildSessionsDeps) {
    this.paths = buildPaths(deps.layout.root);
  }

  start(): void {
    cleanBuildReviews(this.deps.layout.root, this.deps.log);
    for (const info of this.deps.chats.active()) this.instance(info).recover();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all([...this.sessions.values()].map((session) => session.stop()));
  }

  /** One round: archives ended sessions, then gives free slots to the sessions waiting longest. */
  async tick(): Promise<void> {
    const { chats } = this.deps;
    const ended = chats.archivable().filter((info) => !this.ending.has(info.id));
    const endings = ended.map((info) => this.end(info));
    const active = chats.active();
    const waiting = chats.waiting();
    const order = [...active].sort((left, right) => (waiting.get(left.id) ?? Infinity) - (waiting.get(right.id) ?? Infinity));
    let free = (this.deps.maxRunning ?? 2) - order.filter((info) => this.sessions.get(info.id)?.busy).length;
    const turns: Promise<void>[] = [];
    for (const info of order) {
      const session = this.instance(info);
      const was = session.busy;
      const turn = session.tick(was || free > 0);
      if (!was && session.busy) free -= 1;
      if (turn && !was) turns.push(turn);
    }
    await Promise.all([...endings, ...turns]);
  }

  private instance(info: BuildSessionInfo): BuildSession {
    const known = this.sessions.get(info.id);
    if (known) return known;
    const { chats, maxRunning: _maxRunning, ...shared } = this.deps;
    const store = chats.session(info.id);
    const workspace = this.workspace(info);
    if (!info.worktree && workspace === this.paths.legacy) store.update({ worktree: workspace }, this.now());
    const session = new BuildSession({
      ...shared,
      store,
      workspace,
      mirror: this.paths.mirror(info),
      projectDir: this.paths.project(info.project),
      ...(info.repo ? { repo: { ...info.repo, project: info.project, branch: sessionBranch(info.id) } } : {}),
      lock: (key, run) => this.serialize(key, run),
      otherPublishing: (project) => this.otherPublishing(info.id, project),
      openedPlace: (repo, project) => ({
        workspace: join(this.paths.openedRoot(info.id), repo.replace("/", "__")),
        mirror: this.paths.mirror({ project, repo: { repo, base: "" } }),
        projectDir: this.paths.project(project),
        branch: sessionBranch(info.id),
      }),
    });
    this.sessions.set(info.id, session);
    return session;
  }

  /** The session's copy: the one it already has, the old single checkout for the first session, or a new worktree. */
  private workspace(info: BuildSessionInfo): string {
    if (info.worktree) return info.worktree;
    if (info.id === FIRST_SESSION && existsSync(join(this.paths.legacy, ".git"))) return this.paths.legacy;
    return this.paths.session(info.id);
  }

  /**
   * Runs one job of a kind at a time per project: preparing a publication, so two sessions never ship
   * against the same base, or making a session's copy, since they share the project's bare clone.
   */
  private serialize<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.then(run, run);
    this.locks.set(key, next.catch(() => undefined));
    return next;
  }

  /** The name of another session whose publication to `project` has not ended. */
  private otherPublishing(self: string, project: string): string | undefined {
    const publishingTo = (info: BuildSessionInfo) => (info.shipTaskId && info.reportedTaskId !== info.shipTaskId ? (this.deps.tasks.get(info.shipTaskId)?.project ?? info.project) : undefined);
    return this.deps.chats.active().find((info) => info.id !== self && publishingTo(info) === project)?.name;
  }

  /** Stops an ended session, keeps what it had not published as a patch, and removes its copy. */
  private async end(info: BuildSessionInfo): Promise<void> {
    this.ending.add(info.id);
    try {
      const session = this.sessions.get(info.id);
      this.sessions.delete(info.id);
      await session?.stop();
      const workspace = info.worktree;
      const base = this.deps.chats.session(info.id).state().baseCommit;
      if (workspace && existsSync(join(workspace, ".git"))) await this.archive(workspace, base, this.paths.archive(info.id));
      if (workspace) rmSync(workspace, { recursive: true, force: true });
      await this.prune(this.paths.mirror(info));
      await this.endOpened(info.id);
      this.deps.chats.session(info.id).update({ worktree: null, status: "idle", activity: null, stopRequested: false }, this.now());
      this.deps.log.info({ session: info.id }, "build session archived");
    } catch (error) {
      this.deps.log.warn({ session: info.id, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "build session could not be archived");
    } finally {
      this.ending.delete(info.id);
    }
  }

  /** The copies of other repositories an ended session opened: what they had not published is kept as a patch, and they are removed. */
  private async endOpened(id: string): Promise<void> {
    const store = this.deps.chats.session(id);
    for (const opened of store.openedRepos()) {
      if (!opened.worktree || !opened.ready) continue;
      if (existsSync(join(opened.worktree, ".git"))) await this.archive(opened.worktree, opened.baseCommit, this.paths.openedArchive(id, opened.ready.repo));
      rmSync(opened.worktree, { recursive: true, force: true });
      await this.prune(this.paths.mirror({ project: opened.ready.project, repo: opened.ready }));
      store.placeRepo(opened.key, { worktree: null, baseCommit: null }, this.now());
    }
    rmSync(this.paths.openedRoot(id), { recursive: true, force: true });
  }

  private async archive(workspace: string, base: string | undefined, target: string): Promise<void> {
    if (!base) return;
    await this.git(["add", "-A"], workspace);
    const patch = await this.git(["diff", "--cached", "--binary", base], workspace);
    if (!patch.trim()) return;
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, patch);
  }

  private async prune(mirror: string): Promise<void> {
    if (existsSync(mirror)) await this.git(["worktree", "prune"], mirror).catch(() => "");
  }

  private git(args: string[], cwd: string): Promise<string> {
    if (this.deps.git) return this.deps.git(args, cwd);
    return exec("git", ["-c", "safe.directory=*", ...args], { cwd, maxBuffer: 64 * 1024 * 1024 }).then((result) => result.stdout);
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }
}
