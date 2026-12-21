import type { BuildChatMessage, BuildChatState, BuildProject, BuildRepo, BuildSessionStatus, BuildSessionSummary } from "@jarvis/contracts";
import { ProjectError } from "../projects/repo-projects.js";
import type { TaskStore } from "../tasks/task-store.js";
import type { BuildChatStore, BuildMessage, BuildSessionInfo, BuildSessionStore } from "./build-chat-store.js";
import type { BuildRepoSource } from "./build-repos.js";
import type { PendingSecret } from "./secret-routes.js";
import { SecretMeta } from "./secret-slots.js";

const RUNNER_STALE_MS = 2 * 60_000;
const MAX_OPEN_SESSIONS = 12;
const RUNNING = new Set<BuildSessionStatus>(["thinking", "working"]);
const STOPPABLE = new Set<BuildSessionStatus>(["thinking", "working", "queued"]);
const RETRY_NOTE = "Lorenzo pidió retomar después de un corte. Antes de repetir nada, revisá el código, las publicaciones y las operaciones del servidor: no repitas efectos que ya ocurrieron.";
const NOT_CONNECTED = "GitHub no está conectado: conectalo desde Configuración › GitHub.";
const REPO_FAILED = "No pude preparar el repositorio; probá de nuevo en un rato.";

/** The projects a session can work on besides the owner's GitHub repositories, which come from `BuildRepoSource`. */
export const BUILD_PROJECTS: BuildProject[] = [{ id: "jarvis", name: "JARVIS" }];

/** What clients from before sessions understand of a status. */
const LEGACY_STATUS: Record<BuildSessionStatus, "idle" | "working" | "waiting" | "offline"> = {
  idle: "idle",
  queued: "working",
  thinking: "working",
  working: "working",
  asking: "idle",
  waiting: "waiting",
  error: "idle",
  offline: "offline",
};

/** One session as a client sees it: the conversation, its state, and for clients that know sessions, the tabs and projects. */
export interface BuildView {
  sessionId?: string;
  sessions?: BuildSessionSummary[];
  projects?: BuildProject[];
  messages: BuildChatMessage[];
  state: BuildChatState;
}

/** A session action from the owner, already validated by the protocol. */
export interface BuildSessionAction {
  action: "create" | "rename" | "end" | "retry";
  sessionId?: string;
  name?: string;
  project?: string;
  /** One of the owner's GitHub repositories, for a session that works on it instead of JARVIS. */
  repo?: string;
}

const toWire = (message: BuildMessage): BuildChatMessage => ({
  id: message.id,
  role: message.role === "owner" ? "owner" : message.role === "tool" ? "tool" : "assistant",
  text: message.text,
  at: message.createdAt,
  ...(message.files ? { files: message.files.names } : {}),
  ...(message.options ? { options: message.options } : {}),
  ...(message.multiple ? { multiple: true } : {}),
  ...(message.secret ? { secret: message.secret } : {}),
  ...(message.tool ? { tool: message.tool } : {}),
});

const legacyState = (state: BuildChatState): BuildChatState => {
  const { error: _error, work: _work, ...rest } = state;
  return { ...rest, status: LEGACY_STATUS[state.status] };
};

/**
 * The server's side of Construir: it stores what the owner writes, manages sessions and shows each
 * session with its progress. The agents themselves run in the agent runner (`BuildSessions`).
 */
export class BuildChatService {
  private readonly preparing = new Set<string>();

  constructor(
    private readonly chats: BuildChatStore,
    private readonly tasks: TaskStore,
    private readonly now: () => Date = () => new Date(),
    private readonly repoSource?: BuildRepoSource,
  ) {}

  /** The open sessions, oldest first, as their tabs show them. */
  sessions(): BuildSessionSummary[] {
    const alive = this.alive();
    return this.chats.active().map((info) => this.summary(info, alive));
  }

  /** A whole session, or the latest one; `legacy` gives the shape clients from before sessions know, always of JARVIS. */
  view(sessionId?: string, legacy = false): BuildView {
    const target = this.target(sessionId, legacy);
    if (!target) return { messages: [], state: this.emptyState(legacy), ...(legacy ? {} : { sessions: [], projects: BUILD_PROJECTS }) };
    const store = this.chats.session(target);
    if (legacy) return { sessionId: target, messages: store.messages().map(toWire), state: legacyState(this.stateOf(store)) };
    return { sessionId: target, sessions: this.sessions(), projects: BUILD_PROJECTS, messages: store.timeline().map(toWire), state: this.stateOf(store) };
  }

  /** What changed in a session after `rev`, with its state and, for clients that know sessions, the tabs. */
  changes(sessionId: string | undefined, legacy: boolean, rev: number): BuildView {
    const target = this.target(sessionId, legacy);
    if (!target) return { messages: [], state: this.emptyState(legacy), ...(legacy ? {} : { sessions: [] }) };
    const store = this.chats.session(target);
    const messages = store.changedSince(rev).filter((message) => !legacy || message.role !== "tool").map(toWire);
    if (legacy) return { sessionId: target, messages, state: legacyState(this.stateOf(store)) };
    return { sessionId: target, sessions: this.sessions(), messages, state: this.stateOf(store) };
  }

  /** The latest write to any session. */
  revision(): number {
    return this.chats.revision();
  }

  /** Moves with every write to a session, every publication step and the runner going on or off line. */
  version(): string {
    return `${this.chats.version()}:${this.alive()}`;
  }

  /**
   * Stores what the owner wrote in a session, the latest one on JARVIS when none is given; answers the
   * session it went to. The same text again while the agent has not read the first one (a double tap
   * on an answer) is kept once, and an answer to a question the owner already answered is dropped.
   */
  request(text: string, files?: BuildMessage["files"], sessionId?: string, answerTo?: number): string {
    const now = this.now();
    const target = this.target(sessionId, true) ?? this.chats.create({}, now);
    const store = this.chats.session(target);
    if (answerTo !== undefined && store.answered(answerTo)) return target;
    if (store.state().status === "error") this.resume(store);
    const unread = store.pending().findLast((message) => message.role === "owner");
    if (!files && unread && !unread.files && unread.text === text) return target;
    store.post("owner", text, now, files ? { files } : {});
    return target;
  }

  /** The slot (and non-secret target metadata) a secret request in this session still waits for; nothing once answered or when the message asks for none. */
  secretRequest(sessionId: string, messageId: number): PendingSecret | undefined {
    if (!this.chats.active().some((info) => info.id === sessionId)) return undefined;
    const store = this.chats.session(sessionId);
    const message = store.messages().find((item) => item.id === messageId);
    if (!message?.secret || store.answered(messageId)) return undefined;
    const meta = message.secretMeta ? SecretMeta.safeParse(message.secretMeta) : undefined;
    return { slot: message.secret, ...(meta?.success ? { meta: meta.data } : {}) };
  }

  /** Interrupts a session's turn, or every session's when none is given; a request still in line is dropped. */
  stop(sessionId?: string): void {
    const targets = sessionId ? this.chats.active().filter((info) => info.id === sessionId) : this.chats.active();
    for (const info of targets) {
      if (STOPPABLE.has(info.status)) this.chats.session(info.id).update({ stopRequested: true }, this.now());
    }
  }

  /** The owner's GitHub repositories a new session can work on, or why there are none. */
  async repos(): Promise<{ repos: BuildRepo[]; error?: string }> {
    if (!this.repoSource) return { repos: [], error: NOT_CONNECTED };
    try {
      return { repos: await this.repoSource.list() };
    } catch (error) {
      return { repos: [], error: error instanceof ProjectError ? error.message : REPO_FAILED };
    }
  }

  /** Creates, renames, ends or retries a session; answers the session it touched, or why it could not. */
  async session(input: BuildSessionAction): Promise<{ sessionId?: string; error?: string }> {
    if (input.action === "create") return this.create(input);
    const now = this.now();
    const info = input.sessionId ? this.chats.get(input.sessionId) : undefined;
    if (!info || info.archivedAt) return { error: "Esa sesión ya no está." };
    if (input.action === "rename") {
      if (!input.name) return { error: "Falta el nombre." };
      this.chats.rename(info.id, input.name, now);
    } else if (input.action === "end") {
      this.chats.end(info.id, now);
    } else {
      const store = this.chats.session(info.id);
      if (store.state().status === "error") this.resume(store);
    }
    return { sessionId: info.id };
  }

  /** A new session on JARVIS, or on one of the owner's repositories once the server has its copy up to date. */
  private async create(input: BuildSessionAction): Promise<{ sessionId?: string; error?: string }> {
    const full = () => this.chats.active().length >= MAX_OPEN_SESSIONS;
    const tooMany = { error: `Ya hay ${MAX_OPEN_SESSIONS} sesiones abiertas: terminá alguna antes de abrir otra.` };
    if (full()) return tooMany;
    const name = input.name ? { name: input.name } : {};
    if (!input.repo) {
      const project = input.project ?? BUILD_PROJECTS[0]!.id;
      if (!BUILD_PROJECTS.some((item) => item.id === project)) return { error: "Ese proyecto no existe: elegí JARVIS o uno de tus repositorios." };
      return { sessionId: this.chats.create({ ...name, project }, this.now()) };
    }
    if (!this.repoSource) return { error: NOT_CONNECTED };
    try {
      const prepared = await this.repoSource.prepare(input.repo);
      if (full()) return tooMany;
      return { sessionId: this.chats.create({ ...name, project: prepared.project, repo: prepared.repo }, this.now()) };
    } catch (error) {
      return { error: error instanceof ProjectError ? error.message : REPO_FAILED };
    }
  }

  /**
   * Brings up to date, with the owner's GitHub connection, the repositories sessions asked to open with
   * their `repositorio` tool, and answers each session; the runner, which never sees the token, then
   * makes the session's worktree from that copy.
   */
  async prepareRepos(): Promise<void> {
    const requests = this.chats.requestedRepos().filter((request) => !this.preparing.has(`${request.sessionId}:${request.key}`));
    await Promise.all(requests.map((request) => this.prepareRepo(request.sessionId, request.key)));
  }

  private async prepareRepo(sessionId: string, key: string): Promise<void> {
    const id = `${sessionId}:${key}`;
    this.preparing.add(id);
    try {
      const result = this.repoSource
        ? await this.repoSource.prepare(key).then(
            (prepared) => ({ ...prepared.repo, project: prepared.project }),
            (error: unknown) => ({ error: error instanceof ProjectError ? error.message : REPO_FAILED }),
          )
        : { error: NOT_CONNECTED };
      this.chats.resolveRepo(sessionId, key, result, this.now());
    } finally {
      this.preparing.delete(id);
    }
  }

  /** The owner has a session on screen, so its notifications stay quiet; `null` clears the one they had. */
  viewed(sessionId: string | null, previous?: string): void {
    if (sessionId) this.chats.viewed(sessionId, this.now());
    else if (previous) this.chats.viewed(previous, null);
  }

  /**
   * What the Live Activity and the widgets follow: the session doing real work (or publishing), in the
   * statuses the iPhone knows, and whether it waits in line. Questions never show there.
   */
  glance(): { state: BuildChatState; queued: boolean } {
    const alive = this.alive();
    const infos = this.chats.active();
    const focus = infos.find((info) => info.work && (RUNNING.has(info.status) || info.status === "queued" || info.status === "waiting")) ?? infos.find((info) => publishing(info));
    if (!focus) return { state: { status: alive ? "idle" : "offline", steps: [] }, queued: false };
    const state = legacyState(this.stateOf(this.chats.session(focus.id), alive));
    if (focus.status !== "queued") return { state, queued: false };
    return { state: { ...state, status: alive ? "idle" : "offline" }, queued: true };
  }

  /** Whether any session is answering or working right now. */
  busy(): boolean {
    return this.chats.active().some((info) => RUNNING.has(info.status));
  }

  /** A notice from JARVIS itself in the latest session on JARVIS, unless it waits for the owner's answer. */
  postNotice(text: string): boolean {
    const id = this.target(undefined, true) ?? this.chats.create({}, this.now());
    return this.chats.session(id).postNotice(text, this.now());
  }

  private resume(store: BuildSessionStore): void {
    store.update({ status: "idle", error: null }, this.now());
    store.post("system", RETRY_NOTE, this.now());
  }

  /** The session asked for, or the latest one: on JARVIS for `jarvisOnly`, since clients from before sessions only know JARVIS. */
  private target(sessionId: string | undefined, jarvisOnly = false): string | undefined {
    const asked = sessionId ? this.chats.get(sessionId) : undefined;
    if (asked && !asked.archivedAt) return asked.id;
    return this.chats.latest(jarvisOnly ? BUILD_PROJECTS[0]!.id : undefined)?.id;
  }

  private alive(): boolean {
    const beat = this.tasks.lastBeat();
    return beat !== undefined && this.now().getTime() - Date.parse(beat) < RUNNER_STALE_MS;
  }

  private emptyState(legacy: boolean): BuildChatState {
    const status = this.alive() ? "idle" : "offline";
    return legacy ? { status, steps: [] } : { status, steps: [], work: false };
  }

  private summary(info: BuildSessionInfo, alive: boolean): BuildSessionSummary {
    return {
      id: info.id,
      name: info.name.slice(0, 60),
      project: info.project,
      projectName: (info.repo?.repo ?? BUILD_PROJECTS.find((project) => project.id === info.project)?.name ?? info.project).slice(0, 160),
      status: alive ? info.status : "offline",
      work: info.work,
      createdAt: info.createdAt,
      updatedAt: info.updatedAt,
      ...(info.activity ? { activity: info.activity.slice(0, 200) } : {}),
      ...(publishing(info) ? { publishing: true } : {}),
    };
  }

  /** What the owner sees of one session right now. */
  private stateOf(store: BuildSessionStore, alive = this.alive()): BuildChatState {
    const state = store.state();
    const publication = state.shipTaskId ? this.tasks.publication(state.shipTaskId) : undefined;
    const showPublication = publication && (publication.status === "queued" || publication.status === "running" || state.reportedTaskId !== state.shipTaskId);
    return {
      status: alive ? state.status : "offline",
      steps: state.todos.map((todo) => ({ text: todo.status === "in_progress" ? (todo.activeForm ?? todo.content) : todo.content, status: todo.status })),
      work: state.work,
      ...(state.activity ? { activity: state.activity.slice(0, 200) } : {}),
      ...(state.resumeAt ? { resumeAt: state.resumeAt } : {}),
      ...(state.error ? { error: state.error.slice(0, 300) } : {}),
      ...(showPublication && publication
        ? { publication: { status: publication.status, ...(publication.step ? { step: publication.step } : {}), title: publication.commitTitle.slice(0, 100) } }
        : {}),
    };
  }
}

function publishing(info: BuildSessionInfo): boolean {
  return info.shipTaskId !== undefined && info.reportedTaskId !== info.shipTaskId;
}
