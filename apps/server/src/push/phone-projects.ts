import type { Project, ProjectKind, ProjectState, ProjectsView } from "@jarvis/contracts";

/** One project as the iPhone's «Proyectos» widget draws it; the app uses exactly these fields. */
export interface PhoneProject {
  id: string;
  kind: ProjectKind;
  title: string;
  state: ProjectState;
  activity: string;
  done?: number;
  total?: number;
}

export interface PhoneProjects {
  items: PhoneProject[];
  /** Projects still going on, waiting for the owner included. */
  active: number;
  /** Projects that need an answer or a retry only the owner can give. */
  needsYou: number;
  /** Projects that failed in the last two days. */
  failed: number;
  runnerOnline: boolean;
}

const ACTIVE: ReadonlySet<ProjectState> = new Set(["pending", "running", "waiting", "paused"]);
const ORDER: Record<ProjectState, number> = { waiting: 0, running: 1, paused: 2, pending: 3, failed: 4, completed: 5, cancelled: 6 };
const MAX_ITEMS = 4;
const RECENT_MS = 2 * 24 * 3_600_000;

/** What is going on first, what needs the owner before anything else, then the latest that ended. */
export function phoneProjects(view: ProjectsView, now: Date): PhoneProjects {
  const recent = (project: Project) => now.getTime() - Date.parse(project.finishedAt ?? project.updatedAt) < RECENT_MS;
  const active = view.projects.filter((project) => ACTIVE.has(project.state));
  const ended = view.projects.filter((project) => !ACTIVE.has(project.state) && recent(project));
  const items = [...active.sort((a, b) => ORDER[a.state] - ORDER[b.state]), ...ended.sort((a, b) => ORDER[a.state] - ORDER[b.state])].slice(0, MAX_ITEMS);
  return {
    items: items.map(summary),
    active: active.length,
    needsYou: active.filter((project) => project.state === "waiting").length,
    failed: ended.filter((project) => project.state === "failed").length,
    runnerOnline: view.runnerOnline,
  };
}

function summary(project: Project): PhoneProject {
  const done = project.steps.filter((step) => step.state === "done").length;
  return {
    id: project.id,
    kind: project.kind,
    title: project.title,
    state: project.state,
    activity: project.activity,
    ...(project.steps.length > 0 && ACTIVE.has(project.state) ? { done, total: project.steps.length } : {}),
  };
}
