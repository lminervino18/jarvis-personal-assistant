import type { Project, ProjectAttempt, ProjectState, ProjectStep } from "@jarvis/contracts";
import { blockerLabels, projectStates, projectSteps, publishChannels, runErrorLabel } from "../activity/registry.js";
import { formatDay, formatTime } from "../format.js";

const ACTIVE: ReadonlySet<ProjectState> = new Set(["pending", "running", "blocked"]);
const SETTLED: ReadonlySet<ProjectState> = new Set(["completed", "failed", "cancelled"]);

export function isActive(project: Project): boolean {
  return ACTIVE.has(project.state);
}

/** Whether anything may change soon, so the screen looks again sooner. */
export function anyMoving(projects: readonly Project[]): boolean {
  return projects.some((project) => project.state === "pending" || project.state === "running");
}

/** Steps done out of the steps known so far: counted from the steps, never estimated. */
export function progressOf(project: Project): { done: number; total: number } {
  return { done: project.steps.filter((step) => step.state === "completed").length, total: project.steps.length };
}

export function currentStep(project: Project): ProjectStep | undefined {
  return project.steps.find((step) => step.current);
}

/** «Revisar · vuelta 2», or the builder's own words for an app step. */
export function stepTitle(step: ProjectStep): string {
  if (step.title) return step.title;
  const label = projectSteps[step.kind].label;
  return step.round > 1 ? `${label} · vuelta ${step.round}` : label;
}

/** Who did the step: the agent and its models, or where the result was published. */
export function toolOf(step: ProjectStep): string {
  if (step.kind === "publish") return step.channel ? publishChannels[step.channel] : projectSteps.publish.agent;
  const agent = projectSteps[step.kind].agent;
  return step.models.length > 0 ? `${agent} · ${step.models.join(", ")}` : agent;
}

export function when(iso: string, now: Date): string {
  return `${formatDay(iso, now)} ${formatTime(iso)}`;
}

function at(iso: string, now: Date): string {
  return `${formatDay(iso, now).toLowerCase()} a las ${formatTime(iso)}`;
}

function waitLine(project: Project, step: ProjectStep | undefined, now: Date): string {
  const reason = step?.attempts.at(-1)?.errorCode === "usage_limit" ? "Sin cuota del plan" : "Falló un intento";
  return project.retryAt && Date.parse(project.retryAt) > now.getTime() ? `${reason}; sigue sola ${at(project.retryAt, now)}` : `${reason}; vuelve a intentarlo enseguida`;
}

/** The line under a project's name: what it is doing or what it waits for, in words. */
export function statusLine(project: Project, now: Date): string {
  const step = currentStep(project);
  switch (project.state) {
    case "running":
      if (project.paused) return "Deteniéndose…";
      return step ? `Trabajando: ${stepTitle(step)}` : "Trabajando";
    case "pending":
      if (project.retryAt) return waitLine(project, step, now);
      return step ? `En cola: ${stepTitle(step)}` : "En cola";
    case "blocked":
      return project.blocker ? blockerLabels[project.blocker.kind] : "Espera por vos";
    case "completed":
      return `Terminado ${at(project.finishedAt ?? project.updatedAt, now)}`;
    case "failed":
      return step ? `Falló en ${stepTitle(step)}` : "Falló";
    case "cancelled":
      return "Cancelado";
  }
}

/** What the owner can do about a blocker that only he can clear. */
export function blockerHint(project: Project): string | undefined {
  switch (project.blocker?.kind) {
    case "question":
      return "Contestale a JARVIS en el chat y sigue sola.";
    case "approval":
      return "Aprobalo o rechazalo desde acá o desde la tarjeta de la tarea en el chat.";
    case "paused":
      return "Tocá Reanudar para que siga desde donde quedó.";
    default:
      return undefined;
  }
}

function failures(step: ProjectStep): ProjectAttempt[] {
  return step.attempts.filter((attempt) => attempt.state === "failed" || attempt.state === "cancelled");
}

/** The step's last error, in words, if it had one. */
export function stepError(step: ProjectStep): string | undefined {
  const failed = failures(step).at(-1);
  if (!failed) return undefined;
  const label = runErrorLabel(failed.errorCode);
  return failed.error && failed.error !== label ? `${label}: ${failed.error}` : label;
}

/** What happened after a step's error, or what happens next, from the recorded attempts and the project's state. */
export function recoveryOf(step: ProjectStep, project: Project, now: Date): string | undefined {
  const failed = failures(step).length;
  if (step.state === "completed" && failed > 0) return failed === 1 ? "Se recuperó sola después de un intento fallido." : `Se recuperó sola después de ${failed} intentos fallidos.`;
  if (!step.current) return undefined;
  if (project.state === "running" && failed > 0) return `Lo está intentando de nuevo (intento ${step.attempts.length}).`;
  if (project.state === "pending" && project.retryAt) return `${waitLine(project, step, now)}.`;
  if (project.state === "blocked") return blockerHint(project) ?? (project.actions.includes("retry") ? "Podés reintentarla desde acá: sigue desde este paso." : undefined);
  if (project.state === "failed") return project.actions.includes("retry") ? "No se reintenta sola: podés reintentarla desde acá y sigue desde este paso." : undefined;
  return undefined;
}

export function attemptLine(attempt: ProjectAttempt, now: Date): string {
  const parts = [projectStates[attempt.state].label, when(attempt.startedAt, now)];
  if (attempt.state === "failed" || attempt.state === "cancelled") parts.push(attempt.error ? `${runErrorLabel(attempt.errorCode)}: ${attempt.error}` : runErrorLabel(attempt.errorCode));
  return parts.join(" · ");
}

/** The time a step took, or since when it runs. */
export function stepTime(step: ProjectStep, now: Date): string | undefined {
  if (!step.startedAt) return undefined;
  if (step.endedAt && SETTLED.has(step.state)) return `${when(step.startedAt, now)} – ${formatTime(step.endedAt)}`;
  return step.state === "running" ? `Desde ${at(step.startedAt, now)}` : when(step.startedAt, now);
}

/** What a screen reader hears when projects change state between two looks. */
export function stateChanges(before: readonly Project[], after: readonly Project[]): string {
  const previous = new Map(before.map((project) => [project.id, project.state]));
  return after
    .filter((project) => previous.has(project.id) && previous.get(project.id) !== project.state)
    .map((project) => `${project.title}: ${projectStates[project.state].label}`)
    .join(". ");
}
