import type { Project, ProjectState } from "@jarvis/contracts";
import { projectKinds, projectStates } from "../activity/registry.js";
import { formatDay, formatTime } from "../format.js";

const ACTIVE: ReadonlySet<ProjectState> = new Set(["pending", "running", "waiting", "paused"]);
const ACTIVE_ORDER: Record<string, number> = { waiting: 0, running: 1, paused: 2, pending: 3 };

export function isActive(project: Project): boolean {
  return ACTIVE.has(project.state);
}

/** Whether anything may change soon, so the screen looks again while it is open. */
export function anyMoving(projects: readonly Project[]): boolean {
  return projects.some((project) => project.state === "pending" || project.state === "running");
}

export interface ProjectGroups {
  active: Project[];
  finished: Project[];
  unfinished: Project[];
}

/**
 * What is still going on (what needs him first), what came out right and what did not: a failed or
 * cancelled project never sits among the finished ones.
 */
export function groupProjects(projects: readonly Project[]): ProjectGroups {
  const active = projects.filter(isActive).sort((a, b) => ACTIVE_ORDER[a.state]! - ACTIVE_ORDER[b.state]!);
  return {
    active,
    finished: projects.filter((project) => project.state === "completed"),
    unfinished: projects.filter((project) => project.state === "failed" || project.state === "cancelled"),
  };
}

function at(iso: string, now: Date): string {
  return `${formatDay(iso, now).toLowerCase()} a las ${formatTime(iso)}`;
}

function day(iso: string, now: Date): string {
  return `${formatDay(iso, now).toLowerCase()} ${formatTime(iso)}`;
}

/** The small line under a project's name: what it is and when it was asked for or ended. */
export function metaLine(project: Project, now: Date): string {
  const kind = projectKinds[project.kind].label;
  if (isActive(project)) return `${kind} · pedido ${day(project.createdAt, now)}`;
  if (project.state === "completed") return `${kind} · terminado ${day(project.finishedAt ?? project.updatedAt, now)}`;
  return `${kind} · ${day(project.updatedAt, now)}`;
}

/** When a project that waits on the plan or on a retry goes on by itself, if that is still ahead. */
export function retryLine(project: Project, now: Date): string | undefined {
  if (!project.retryAt || Date.parse(project.retryAt) <= now.getTime()) return undefined;
  return `Sigue sola ${at(project.retryAt, now)}.`;
}

/** What a screen reader hears when projects change state between two looks. */
export function stateChanges(before: readonly Project[], after: readonly Project[]): string {
  const previous = new Map(before.map((project) => [project.id, project.state]));
  return after
    .filter((project) => previous.has(project.id) && previous.get(project.id) !== project.state)
    .map((project) => `${project.title}: ${projectStates[project.state].label}`)
    .join(". ");
}
