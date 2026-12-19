import type { BuildRepo, ClientMessage, OutgoingServerMessage } from "@jarvis/contracts";
import type { BuildSessionAction, BuildView } from "../build-chat/build-chat-service.js";

/** Construir, as a set of sessions with agents that change JARVIS. */
export interface BuildHandlers {
  view(sessionId: string | undefined, legacy: boolean): BuildView;
  changes(sessionId: string | undefined, legacy: boolean, rev: number): BuildView;
  revision(): number;
  /** Calls `listener` whenever anything in Construir changes; answers how to stop. */
  watch(listener: () => void): () => void;
  /** Stores what the owner wrote, once for the question it answers; answers the session it went to. */
  request(text: string, attachmentIds: string[] | undefined, sessionId: string | undefined, answerTo?: number): string;
  stop(sessionId?: string): void;
  /** Creating a session on a repository waits for the server to bring its copy up to date. */
  session(action: BuildSessionAction): Promise<{ sessionId?: string; error?: string }>;
  /** The owner's GitHub repositories a new session can work on, or why there are none. */
  repos(): Promise<{ repos: BuildRepo[]; error?: string }>;
  viewed(sessionId: string | null, previous?: string): void;
}

export type BuildClientMessage = Extract<ClientMessage, { type: "build.list" | "build.request" | "build.stop" | "build.session" | "build.repos" | "build.view" }>;

/** How long Construir stays watched after the client last said it is open. */
const WATCH_TTL_MS = 45_000;

const shownOf = (view: BuildView) => JSON.stringify([view.sessionId, view.state, view.sessions]);

/**
 * One connection's view of Construir: it sends a session whole when the client opens it, then pushes
 * only what changed while the client keeps saying it is open. Clients that do not send `sessions` get
 * the shape they knew, for the latest session.
 */
export class BuildChannel {
  private watching?: { sessionId?: string; legacy: boolean; rev: number; shown: string; until: number };
  private unwatch?: () => void;
  private viewing?: string;

  constructor(
    private readonly handlers: BuildHandlers,
    private readonly send: (message: OutgoingServerMessage) => void,
  ) {}

  handle(message: BuildClientMessage): void {
    switch (message.type) {
      case "build.list":
        return this.open(message.sessionId, !message.sessions);
      case "build.request": {
        const legacy = message.sessionId ? false : (this.watching?.legacy ?? true);
        const target = this.handlers.request(message.text, message.attachmentIds, message.sessionId, message.answerTo);
        return this.open(target, legacy);
      }
      case "build.stop":
        this.handlers.stop(message.sessionId);
        if (this.watching?.legacy) this.open(this.watching.sessionId, true);
        return;
      case "build.session":
        void this.handlers.session(message).then((result) => {
          if (result.error) this.send({ type: "notice", level: "warning", code: "build_session", message: result.error });
          else if (message.action === "create" && result.sessionId) this.open(result.sessionId, false);
        });
        return;
      case "build.repos":
        void this.handlers.repos().then((answer) => this.send({ type: "build.repos", ...answer }));
        return;
      case "build.view":
        if (message.sessionId && !this.watching) return this.open(message.sessionId, false);
        if (message.sessionId && this.watching) this.watching.until = Date.now() + WATCH_TTL_MS;
        this.see(message.sessionId);
        return;
    }
  }

  /** The connection closed: nothing is watched and nobody is looking any more. */
  close(): void {
    this.unwatch?.();
    this.unwatch = undefined;
    this.watching = undefined;
    this.see(null);
  }

  private open(sessionId: string | undefined, legacy: boolean): void {
    const rev = this.handlers.revision();
    const view = this.handlers.view(sessionId, legacy);
    this.send({ type: "build.chat", ...view });
    this.watching = { ...(view.sessionId ? { sessionId: view.sessionId } : {}), legacy, rev, shown: shownOf(view), until: Date.now() + WATCH_TTL_MS };
    this.unwatch ??= this.handlers.watch(() => this.push());
    if (!legacy && view.sessionId) this.see(view.sessionId);
  }

  private push(): void {
    const watching = this.watching;
    if (!watching) return;
    if (Date.now() > watching.until) {
      this.close();
      return;
    }
    const rev = this.handlers.revision();
    const view = this.handlers.changes(watching.sessionId, watching.legacy, watching.rev);
    const shown = shownOf(view);
    watching.rev = rev;
    if (view.sessionId) watching.sessionId = view.sessionId;
    if (view.messages.length === 0 && shown === watching.shown) return;
    watching.shown = shown;
    this.send({ type: "build.update", ...view });
  }

  private see(sessionId: string | null): void {
    if (this.viewing && this.viewing !== sessionId) this.handlers.viewed(null, this.viewing);
    if (sessionId) this.handlers.viewed(sessionId);
    this.viewing = sessionId ?? undefined;
  }
}
