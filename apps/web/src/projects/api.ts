import type { Project, ProjectAction, ProjectsView } from "@jarvis/contracts";

/** The projects as the server has them now; null when it could not be reached. Unchanged lists come back from the browser cache after a 304. */
export async function fetchProjects(): Promise<ProjectsView | null> {
  const response = await fetch("/api/projects", { credentials: "same-origin", cache: "no-cache" }).catch(() => null);
  return response?.ok ? ((await response.json()) as ProjectsView) : null;
}

export type ActionOutcome = { ok: boolean; message: string };

const UNREACHABLE = "No pude hablar con el servidor. Probá de nuevo en un rato.";

/** Asks the server to stop, resume or retry a task; it checks again that the action is allowed. */
export async function sendProjectAction(project: Project, action: ProjectAction): Promise<ActionOutcome> {
  const taskId = project.id.replace(/^task:/, "");
  const response = await fetch(`/api/projects/tasks/${encodeURIComponent(taskId)}/${action}`, { method: "POST", credentials: "same-origin" }).catch(() => null);
  if (!response) return { ok: false, message: UNREACHABLE };
  const body = (await response.json().catch(() => ({}))) as { message?: string };
  return { ok: response.ok, message: body.message ?? (response.ok ? "Listo." : UNREACHABLE) };
}
