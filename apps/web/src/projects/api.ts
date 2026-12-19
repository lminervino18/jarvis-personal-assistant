import type { Project, ProjectAction, ProjectsView } from "@jarvis/contracts";

/** The projects as the server has them now; null when it could not be reached. Unchanged lists come back from the browser cache after a 304. */
export async function fetchProjects(): Promise<ProjectsView | null> {
  const response = await fetch("/api/projects", { credentials: "same-origin", cache: "no-cache" }).catch(() => null);
  return response?.ok ? ((await response.json()) as ProjectsView) : null;
}

export type ActionOutcome = { ok: boolean; message: string };

const UNREACHABLE = "No pude hablar con el servidor. Probá de nuevo en un rato.";

function taskPath(project: Project, path: string): string {
  return `/api/projects/tasks/${encodeURIComponent(project.id.replace(/^task:/, ""))}/${path}`;
}

async function post(url: string, payload?: object): Promise<ActionOutcome> {
  const body = payload ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : {};
  const response = await fetch(url, { method: "POST", credentials: "same-origin", ...body }).catch(() => null);
  if (!response) return { ok: false, message: UNREACHABLE };
  const reply = (await response.json().catch(() => ({}))) as { message?: string };
  return { ok: response.ok, message: reply.message ?? (response.ok ? "Listo." : UNREACHABLE) };
}

/** Asks the server to stop, resume, retry or cancel a task; the server checks again that the action applies now. */
export function sendProjectAction(project: Project, action: ProjectAction): Promise<ActionOutcome> {
  return post(taskPath(project, action));
}

/** Sends the owner's answer to the question a task waits on; it goes on with his words. */
export function sendProjectAnswer(project: Project, text: string): Promise<ActionOutcome> {
  return post(taskPath(project, "answer"), { text });
}
