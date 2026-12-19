import type { Project, ProjectAction, ProjectResult, ProjectState, TaskPhase } from "@jarvis/contracts";
import { BUILD_PROJECT } from "../publisher/spool.js";
import { sentence, stepsAt } from "../deliverables/project-text.js";
import { RESUMABLE_BLOCKERS } from "./task-service.js";
import type { Publication, Task } from "./task-store.js";

type Stage = TaskPhase | "publish";

const STEPS: Record<Stage, string> = {
  plan: "Planear el trabajo",
  execute: "Hacer el trabajo",
  review: "Revisar el resultado",
  publish: "Publicar el resultado",
};

const WORKING: Record<Stage, string> = {
  plan: "Está planeando cómo hacerlo.",
  execute: "Está haciendo el trabajo.",
  review: "Un revisor independiente está comprobando el resultado.",
  publish: "Está publicando el resultado.",
};

const WAITING: Record<string, string> = {
  question: "Necesita que le contestes una pregunta.",
  approval: "Antes de seguir quiere tu respuesta, como pediste.",
  review_limit: "No pasó la revisión después de varias correcciones.",
  usage_limit: "Se agotó el uso del plan de Claude.",
  budget: "Se quedó sin presupuesto.",
};

const FAILURES: Record<string, string> = {
  unavailable: "Claude no estuvo disponible en ninguno de los intentos.",
  timeout: "Se pasó del tiempo en cada intento.",
  internal: "El ejecutor falló en cada intento.",
  resume_failed: "No pudo retomar el trabajo.",
  invalid_output: "El agente no devolvió un informe válido.",
};

/** Whether the result leaves on its own once reviewed: changes to JARVIS and work for a repository or a new project. */
function willPublish(task: Task): boolean {
  return task.project === BUILD_PROJECT || task.target !== undefined;
}

function stagesOf(task: Task): Stage[] {
  return willPublish(task) ? ["plan", "execute", "review", "publish"] : ["plan", "execute", "review"];
}

/** What the owner can do with a deliverable from Proyectos; the route refuses anything else. A question is answered with its own box. */
export function projectActions(task: Task): ProjectAction[] {
  if (task.status === "queued" || task.status === "running") return task.paused ? ["resume", "cancel"] : ["stop"];
  if (task.status === "failed") return ["retry"];
  if (task.status !== "awaiting_owner") return [];
  return task.blocker && RESUMABLE_BLOCKERS.has(task.blocker.kind) ? ["retry", "cancel"] : ["cancel"];
}

/** The question a task waits on that the owner answers from Proyectos, if it waits on one. */
export function openQuestion(task: Task): string | undefined {
  if (task.status !== "awaiting_owner" || !task.blocker) return undefined;
  if (task.blocker.kind === "question") return task.blocker.message.slice(0, 2000);
  if (task.blocker.kind === "approval") return `¿Sigo con esto? ${task.blocker.message}`.slice(0, 2000);
  return undefined;
}

function stateOf(task: Task, publication: Publication | undefined): ProjectState {
  switch (task.status) {
    case "queued":
      return task.paused ? "paused" : "pending";
    case "running":
      return task.paused ? "paused" : "running";
    case "awaiting_owner":
      return "waiting";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      if (!willPublish(task) || publication?.status === "published") return "completed";
      if (publication?.status === "failed") return "failed";
      if (publication) return "running";
      return task.status === "ready" ? "pending" : "completed";
  }
}

/** The stage the task is on, or the number of stages once every one is done. */
function stageIndex(task: Task, stages: Stage[], publication: Publication | undefined): number {
  if (task.phase) return stages.indexOf(task.phase);
  const publish = stages.indexOf("publish");
  return publish === -1 || publication?.status === "published" || (task.status === "accepted" && !publication) ? stages.length : publish;
}

function failure(message: string): string {
  const code = /^([a-z_]+): /.exec(message)?.[1];
  return (code ? FAILURES[code] : undefined) ?? sentence(message);
}

function activityOf(task: Task, state: ProjectState, stage: Stage | undefined, publication: Publication | undefined, lastError: string | undefined): string {
  switch (state) {
    case "paused":
      return task.status === "running" ? "Se está deteniendo." : "La detuviste; sigue desde donde quedó cuando la reanudes.";
    case "pending":
      if (task.notBefore) return lastError === "usage_limit" ? "Se agotó el uso del plan de Claude por ahora." : "Falló un intento; lo vuelve a intentar.";
      return task.status === "ready" ? "Lista; se publica sola en un momento." : "En cola.";
    case "running":
      if (stage === "execute" && task.review && task.review.verdict !== "approve") return "Está corrigiendo lo que marcó la revisión.";
      return stage ? WORKING[stage] : WORKING.execute;
    case "waiting":
      return task.blocker?.kind === "error" ? failure(task.blocker.message) : (WAITING[task.blocker?.kind ?? ""] ?? "Espera por vos.");
    case "completed":
      return task.report?.summary ? sentence(task.report.summary) : "Terminado.";
    case "failed":
      if (publication?.status === "failed") return publication.message ? `No se pudo publicar: ${sentence(publication.message)}` : "No se pudo publicar.";
      return task.blocker ? failure(task.blocker.message) : "Falló.";
    case "cancelled":
      return "La cancelaste.";
  }
}

function resultsOf(task: Task, publication: Publication | undefined): ProjectResult[] {
  if (publication?.status === "published" && publication.url) {
    const github = /^https:\/\/github\.com\//.test(publication.url);
    return [{ label: github ? "Ver en GitHub" : "Abrir el sitio", url: publication.url }];
  }
  const delivered = task.report?.deliverables[0];
  if ((task.status === "ready" || task.status === "accepted") && delivered) return [{ label: "Ver resultado", url: `/api/tasks/${task.ref}/files?path=${encodeURIComponent(delivered.path)}` }];
  return [];
}

/**
 * A deliverable task as a project: the runner's stages in the owner's words, the one it is on, what
 * it does or waits for, and what came out. `lastError` is the error code of its last run, which tells
 * a usage-limit wait from a backoff after a failed attempt.
 */
export function taskProject(task: Task, publication: Publication | undefined, lastError?: string): Project {
  const stages = stagesOf(task);
  const state = stateOf(task, publication);
  const index = stageIndex(task, stages, publication);
  const question = openQuestion(task);
  const updatedAt = [task.updatedAt, publication?.updatedAt].filter((at): at is string => Boolean(at)).sort().at(-1)!;
  const finishedAt = publication?.status === "published" ? publication.updatedAt : state === "completed" || state === "failed" || state === "cancelled" ? task.finishedAt : undefined;
  return {
    id: `task:${task.id}`,
    kind: "task",
    title: task.title.slice(0, 200),
    state,
    activity: activityOf(task, state, stages[index], publication, lastError),
    steps: stepsAt(
      stages.map((stage) => STEPS[stage]),
      index,
      state,
    ),
    ...(question ? { question } : {}),
    results: resultsOf(task, publication),
    actions: projectActions(task),
    ...(task.status === "queued" && task.notBefore ? { retryAt: task.notBefore } : {}),
    createdAt: task.createdAt,
    updatedAt,
    ...(finishedAt ? { finishedAt } : {}),
  };
}
