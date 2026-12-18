import type { BuildChatMessage, BuildChatState, BuildProject, BuildRepo, BuildSessionSummary, ServerMessage } from "@jarvis/contracts";

/** The Construir session on screen, with the list of sessions its tabs show. */
export interface BuildChat {
  sessionId?: string;
  sessions: BuildSessionSummary[];
  projects: BuildProject[];
  messages: BuildChatMessage[];
  state: BuildChatState;
}

/** The owner's GitHub repositories a new session can work on, or why there are none. */
export interface BuildRepos {
  repos: BuildRepo[];
  error?: string;
}

type BuildChatMessageFromServer = Extract<ServerMessage, { type: "build.chat" }>;
type BuildUpdateMessage = Extract<ServerMessage, { type: "build.update" }>;

/** The conversation with what changed applied: a known message is replaced, a new one goes in order. */
export function mergeBuildMessages(current: BuildChatMessage[], changed: BuildChatMessage[]): BuildChatMessage[] {
  if (changed.length === 0) return current;
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of changed) byId.set(message.id, message);
  return [...byId.values()].sort((left, right) => left.id - right.id);
}

/** A whole session as the server sent it. */
export function openBuildChat(message: BuildChatMessageFromServer, previous: BuildChat | null): BuildChat {
  return {
    ...(message.sessionId ? { sessionId: message.sessionId } : {}),
    sessions: message.sessions ?? previous?.sessions ?? [],
    projects: message.projects ?? previous?.projects ?? [],
    messages: message.messages,
    state: message.state,
  };
}

/** What changed, applied to the session on screen; an update for another session only refreshes the tabs. */
export function updateBuildChat(current: BuildChat | null, message: BuildUpdateMessage): BuildChat | null {
  if (!current) return null;
  const sessions = message.sessions ?? current.sessions;
  if (message.sessionId && current.sessionId && message.sessionId !== current.sessionId) return { ...current, sessions };
  return {
    ...current,
    ...(message.sessionId ? { sessionId: message.sessionId } : {}),
    sessions,
    messages: mergeBuildMessages(current.messages, message.messages),
    state: message.state,
  };
}

/**
 * The sessions that just started real work, so the iPhone shows a Live Activity for them and not for
 * questions. `seen` holds the sessions already announced and is updated in place.
 */
export function newlyWorking(seen: Set<string>, sessions: BuildSessionSummary[]): BuildSessionSummary[] {
  const started: BuildSessionSummary[] = [];
  for (const session of sessions) {
    const working = session.work && (session.status === "working" || session.status === "queued" || session.publishing === true);
    if (working && !seen.has(session.id)) started.push(session);
    if (working) seen.add(session.id);
    else if (!session.work || session.status === "idle" || session.status === "error") seen.delete(session.id);
  }
  return started;
}
