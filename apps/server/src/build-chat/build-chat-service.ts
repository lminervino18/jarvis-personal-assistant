import type { BuildChatMessage, BuildChatState } from "@jarvis/contracts";
import type { TaskStore } from "../tasks/task-store.js";
import type { BuildChatStore, BuildMessage } from "./build-chat-store.js";

const RUNNER_STALE_MS = 2 * 60_000;

const toWire = (message: BuildMessage): BuildChatMessage => ({
  id: message.id,
  role: message.role === "owner" ? "owner" : "assistant",
  text: message.text,
  at: message.createdAt,
  ...(message.files ? { files: message.files.names } : {}),
  ...(message.options ? { options: message.options } : {}),
});

/**
 * The server's side of Construir: it stores what the owner writes and shows the conversation
 * with the agent's progress. The agent itself runs in the agent runner (`BuildSession`).
 */
export class BuildChatService {
  constructor(
    private readonly store: BuildChatStore,
    private readonly tasks: TaskStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  view(): { messages: BuildChatMessage[]; state: BuildChatState } {
    return { messages: this.store.messages().map(toWire), state: this.state() };
  }

  /** Where the conversation is: it moves with every message written or rewritten and with anything the owner sees in the state. */
  version(): { rev: number; state: string } {
    return { rev: this.store.revision(), state: JSON.stringify(this.state()) };
  }

  /** The messages written or rewritten after `rev`, with the current state. */
  changes(rev: number): { messages: BuildChatMessage[]; state: BuildChatState } {
    return { messages: this.store.changedSince(rev).map(toWire), state: this.state() };
  }

  request(text: string, files?: BuildMessage["files"]): void {
    this.store.post("owner", text, this.now(), files ? { files } : {});
  }

  stop(): void {
    if (this.store.state().status === "working") this.store.update({ stopRequested: true }, this.now());
  }

  /** What the owner sees of Construir right now: also what its Live Activity shows on the iPhone. */
  state(): BuildChatState {
    const state = this.store.state();
    const beat = this.tasks.lastBeat();
    const alive = beat !== undefined && this.now().getTime() - Date.parse(beat) < RUNNER_STALE_MS;
    const publication = state.shipTaskId ? this.tasks.publication(state.shipTaskId) : undefined;
    const showPublication = publication && (publication.status === "queued" || publication.status === "running" || state.reportedTaskId !== state.shipTaskId);
    return {
      status: alive ? state.status : "offline",
      ...(state.activity ? { activity: state.activity } : {}),
      steps: state.todos.map((todo) => ({ text: todo.status === "in_progress" ? (todo.activeForm ?? todo.content) : todo.content, status: todo.status })),
      ...(state.resumeAt ? { resumeAt: state.resumeAt } : {}),
      ...(showPublication && publication
        ? { publication: { status: publication.status, ...(publication.step ? { step: publication.step } : {}), title: publication.commitTitle.slice(0, 100) } }
        : {}),
    };
  }
}
