import type { BuildChatMessage, BuildChatState, BuildProject, BuildSessionStatus, BuildSessionSummary } from "@jarvis/contracts";
import type { TaskStore } from "../tasks/task-store.js";
import type { BuildChatStore, BuildMessage, BuildSessionInfo, BuildSessionStore } from "./build-chat-store.js";

const RUNNER_STALE_MS = 2 * 60_000;
const MAX_OPEN_SESSIONS = 12;
const RUNNING = new Set<BuildSessionStatus>(["thinking", "working"]);
const STOPPABLE = new Set<BuildSessionStatus>(["thinking", "working", "queued"]);
const RETRY_NOTE = "Lorenzo pidió retomar después de un corte. Antes de repetir nada, revisá el código, las publicaciones y las operaciones del servidor: no repitas efectos que ya ocurrieron.";

/** The projects a session can work on. Only JARVIS: other repositories go through the chat as tasks. */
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
}

const toWire = (message: BuildMessage): BuildChatMessage => ({
  id: message.id,
  role: message.role === "owner" ? "owner" : message.role === "tool" ? "tool" : "assistant",
  text: message.text,
  at: message.createdAt,
  ...(message.files ? { files: message.files.names } : {}),
  ...(message.options ? { options: message.options } : {}),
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
  constructor(
    private readonly chats: BuildChatStore,
    private readonly tasks: TaskStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The open sessions, oldest first, as their tabs show them. */
  sessions(): BuildSessionSummary[] {
    const alive = this.alive();
    return this.chats.active().map((info) => this.summary(info, alive));
  }

  /** A whole session, or the latest one; `legacy` gives the shape clients from before sessions know. */
  view(sessionId?: string, legacy = false): BuildView {
    const target = this.target(sessionId);
    if (!target) return { messages: [], state: this.emptyState(legacy), ...(legacy ? {} : { sessions: [], projects: BUILD_PROJECTS }) };
    const store = this.chats.session(target);
    if (legacy) return { sessionId: target, messages: store.messages().map(toWire), state: legacyState(this.stateOf(store)) };
    return { sessionId: target, sessions: this.sessions(), projects: BUILD_PROJECTS, messages: store.timeline().map(toWire), state: this.stateOf(store) };
  }

  /** What changed in a session after `rev`, with its state and, for clients that know sessions, the tabs. */
  changes(sessionId: string | undefined, legacy: boolean, rev: number): BuildView {
    const target = this.target(sessionId);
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

  /** Stores what the owner wrote in a session, the latest one when none is given; answers the session it went to. */
  request(text: string, files?: BuildMessage["files"], sessionId?: string): string {
    const now = this.now();
    const target = this.target(sessionId) ?? this.chats.create({}, now);
    const store = this.chats.session(target);
    if (store.state().status === "error") this.resume(store);
    store.post("owner", text, now, files ? { files } : {});
    return target;
  }

  /** Interrupts a session's turn, or every session's when none is given; a request still in line is dropped. */
  stop(sessionId?: string): void {
    const targets = sessionId ? this.chats.active().filter((info) => info.id === sessionId) : this.chats.active();
    for (const info of targets) {
      if (STOPPABLE.has(info.status)) this.chats.session(info.id).update({ stopRequested: true }, this.now());
    }
  }

  /** Creates, renames, ends or retries a session; answers the session it touched, or why it could not. */
  session(input: BuildSessionAction): { sessionId?: string; error?: string } {
    const now = this.now();
    if (input.action === "create") {
      if (this.chats.active().length >= MAX_OPEN_SESSIONS) return { error: `Ya hay ${MAX_OPEN_SESSIONS} sesiones abiertas: terminá alguna antes de abrir otra.` };
      const project = input.project ?? BUILD_PROJECTS[0]!.id;
      if (!BUILD_PROJECTS.some((item) => item.id === project)) return { error: "Por ahora Construir trabaja solo sobre JARVIS." };
      return { sessionId: this.chats.create({ ...(input.name ? { name: input.name } : {}), project }, now) };
    }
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

  /** A notice from JARVIS itself in the latest session, unless it waits for the owner's answer. */
  postNotice(text: string): boolean {
    const latest = this.chats.latest();
    const id = latest?.id ?? this.chats.create({}, this.now());
    return this.chats.session(id).postNotice(text, this.now());
  }

  private resume(store: BuildSessionStore): void {
    store.update({ status: "idle", error: null }, this.now());
    store.post("system", RETRY_NOTE, this.now());
  }

  private target(sessionId: string | undefined): string | undefined {
    const asked = sessionId ? this.chats.get(sessionId) : undefined;
    if (asked && !asked.archivedAt) return asked.id;
    return this.chats.latest()?.id;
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
