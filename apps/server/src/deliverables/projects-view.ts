import type { EditStatus, Project, ProjectResult, ProjectState, ProjectsView, StudioStatus, VideoStatus } from "@jarvis/contracts";
import type { AppCardData } from "../apps/app-service.js";
import type { App } from "../apps/app-store.js";
import { EDIT_STAGE_STARTS, type EditVersion, type VideoEdit } from "../edits/edit-store.js";
import type { Page } from "../pages/page-store.js";
import { taskProject } from "../tasks/task-project.js";
import type { Task, TaskStore } from "../tasks/task-store.js";
import { formatDuration } from "../videos/video-paths.js";
import { STUDIO_STAGE_STARTS, type Studio, type StudioVersion } from "../studio/studio-store.js";
import { VIDEO_STAGE_STARTS, type Video, type VideoVersion } from "../videos/video-store.js";
import { failedAt, sentence, stepsAt } from "./project-text.js";

/** Where the deliverables come from; a server without one of them lists none of that kind. */
export interface ProjectSources {
  tasks?: Pick<TaskStore, "listDeliverables" | "publication" | "runs">;
  videos?: { list(limit: number): Video[]; version(videoId: string): VideoVersion | undefined; latestReady(videoId: string): VideoVersion | undefined };
  studio?: { list(limit: number): Studio[]; version(studioId: string): StudioVersion | undefined; latestReady(studioId: string): StudioVersion | undefined };
  edits?: { list(limit: number): VideoEdit[]; version(editId: string): EditVersion | undefined; latestReady(editId: string): EditVersion | undefined };
  pages?: { list(limit: number): (Page & { responses: number })[]; url(page: Pick<Page, "slug">): string };
  apps?: { list(limit: number): App[]; card(app: App): AppCardData };
}

const SCAN = 20;
const TASK_SCAN = 30;
const MAX_PROJECTS = 60;
const ACTIVE: ReadonlySet<ProjectState> = new Set(["pending", "running", "waiting", "paused"]);

const STATES: Record<VideoStatus | EditStatus | StudioStatus, ProjectState> = {
  queued: "pending",
  planning: "running",
  draft: "waiting",
  mix: "running",
  voice: "running",
  analyze: "running",
  plan: "running",
  prepare: "running",
  render: "running",
  verify: "running",
  ready: "completed",
  failed: "failed",
  cancelled: "cancelled",
};

const VIDEO_STEPS = ["Preparar el guion", "Grabar la voz", "Armar el video", "Revisar el video"];
const VIDEO_WORK: Record<keyof typeof VIDEO_STAGE_STARTS, string> = {
  voice: "Está grabando la narración.",
  render: "Está armando las escenas.",
  verify: "Está revisando el video terminado.",
};

const STUDIO_STEPS = ["Escribir el guion", "Grabar la voz", "Animar las escenas", "Mezclar el sonido", "Revisar el video"];
const STUDIO_WORK: Record<keyof typeof STUDIO_STAGE_STARTS, string> = {
  planning: "Está escribiendo el guion y la línea de tiempo.",
  voice: "Está grabando la narración.",
  render: "Está animando las escenas.",
  mix: "Está mezclando voz, música y efectos.",
  verify: "Está revisando el video terminado.",
};

const EDIT_STEPS = ["Mirar el material", "Planear la edición", "Preparar las tomas", "Editar el video", "Revisar el video"];
const EDIT_WORK: Record<keyof typeof EDIT_STAGE_STARTS, string> = {
  analyze: "Está mirando y escuchando el material.",
  plan: "Está planeando la edición.",
  prepare: "Está preparando las tomas.",
  render: "Está editando el video.",
  verify: "Está revisando el video terminado.",
};

/**
 * The deliverables the owner follows in Proyectos, built only from what each source stored:
 * narrated videos, edits of his footage, pages, apps not taken down and deliverable tasks. What is
 * in progress always makes the list; finished ones fill it up to its size, newest first.
 */
export function projectsView(sources: ProjectSources, runnerOnline: boolean): ProjectsView {
  const projects = [...taskProjects(sources), ...videoProjects(sources), ...studioProjects(sources), ...editProjects(sources), ...pageProjects(sources), ...appProjects(sources)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const active = projects.filter((project) => ACTIVE.has(project.state));
  return { runnerOnline, projects: [...active, ...projects.filter((project) => !ACTIVE.has(project.state))].slice(0, MAX_PROJECTS) };
}

function taskProjects({ tasks }: ProjectSources): Project[] {
  if (!tasks) return [];
  const lastError = (task: Task) => (task.notBefore ? tasks.runs(task.id).at(-1)?.errorCode : undefined);
  return tasks.listDeliverables(TASK_SCAN).map((task) => taskProject(task, tasks.publication(task.id), lastError(task)));
}

/** The stage a working version is on, or the one a failed version had reached by its progress. */
function stageAt<Stage extends string>(starts: Record<Stage, number>, status: string, progress: number): Stage {
  const stages = Object.keys(starts) as Stage[];
  if (stages.includes(status as Stage)) return status as Stage;
  return stages.filter((stage) => starts[stage] <= progress).at(-1) ?? stages[0]!;
}

function later(...dates: string[]): string {
  return dates.sort().at(-1)!;
}

function videoProjects({ videos }: ProjectSources): Project[] {
  if (!videos) return [];
  return videos.list(SCAN).flatMap((video) => {
    const version = videos.version(video.id);
    return version ? [videoProject(video, version, videos.latestReady(video.id))] : [];
  });
}

/** A narrated video: its script is written before it exists, then voice, render and checks. */
export function videoProject(video: Video, version: VideoVersion, previous: VideoVersion | undefined): Project {
  const state = STATES[version.status];
  const stage = stageAt(VIDEO_STAGE_STARTS, version.status, version.progress);
  const index = state === "completed" ? VIDEO_STEPS.length : state === "pending" ? 1 : 1 + Object.keys(VIDEO_STAGE_STARTS).indexOf(stage);
  const watch = (ready: VideoVersion) => `/api/videos/${video.id}/v/${ready.version}/watch`;
  const results: ProjectResult[] =
    state === "completed"
      ? [{ label: "Ver video", url: watch(version) }, ...(version.files.full ? [{ label: "Descargar", url: `/api/attachments/${version.files.full.attachmentId}`, download: true }] : [])]
      : previous
        ? [{ label: "Ver la versión anterior", url: watch(previous) }]
        : [];
  const activity = {
    pending: version.attempts > 0 ? "Se cortó mientras se armaba; lo vuelve a intentar." : "En cola.",
    running: VIDEO_WORK[stage],
    completed: version.durationMs !== undefined ? `Listo: dura ${formatDuration(version.durationMs)}.` : "Listo.",
    failed: failedAt(VIDEO_STEPS[index]),
    cancelled: "Lo reemplazó una versión más nueva.",
  }[state as "pending" | "running" | "completed" | "failed" | "cancelled"];
  return {
    id: `video:${video.id}`,
    kind: "video",
    title: version.brief.title.slice(0, 200),
    state,
    activity: version.version > 1 && ACTIVE.has(state) ? `Versión ${version.version}: ${activity.charAt(0).toLowerCase()}${activity.slice(1)}` : activity,
    steps: stepsAt(VIDEO_STEPS, index, state),
    results,
    actions: [],
    createdAt: video.createdAt,
    updatedAt: later(video.updatedAt, version.updatedAt),
    ...(state === "completed" ? { finishedAt: version.updatedAt } : {}),
  };
}

function studioProjects({ studio }: ProjectSources): Project[] {
  if (!studio) return [];
  return studio.list(SCAN).flatMap((item) => {
    const version = studio.version(item.id);
    return version ? [studioProject(item, version, studio.latestReady(item.id))] : [];
  });
}

/** A video of the studio, through the stages its pipeline records; a draft waits for the owner's go-ahead. */
export function studioProject(studio: Studio, version: StudioVersion, previous: StudioVersion | undefined): Project {
  const state = STATES[version.status];
  const stage = stageAt(STUDIO_STAGE_STARTS, version.status, version.progress);
  const index = state === "completed" ? STUDIO_STEPS.length : state === "pending" || state === "waiting" ? 0 : Object.keys(STUDIO_STAGE_STARTS).indexOf(stage);
  const files = (ready: StudioVersion | undefined) => ready?.files.full;
  const shown = state === "completed" ? files(version) : files(previous);
  const results: ProjectResult[] = shown
    ? [
        { label: state === "completed" ? "Ver video" : "Ver la versión anterior", url: `/api/attachments/${shown}` },
        { label: "Descargar", url: `/api/attachments/${shown}`, download: true },
      ]
    : [];
  const activity = {
    pending: version.attempts > 0 ? "Se cortó mientras se armaba; lo vuelve a intentar." : "En cola.",
    waiting: "El guion está listo y espera tu visto bueno.",
    running: STUDIO_WORK[stage],
    completed: version.durationMs ? `Listo: dura ${formatDuration(version.durationMs)}.` : "Listo.",
    failed: failedAt(STUDIO_STEPS[index]),
    cancelled: "Lo reemplazó una versión más nueva.",
  }[state as "pending" | "waiting" | "running" | "completed" | "failed" | "cancelled"];
  return {
    id: `studio:${studio.id}`,
    kind: "studio",
    title: (version.plan?.title ?? studio.title).slice(0, 200),
    state,
    activity: version.version > 1 && ACTIVE.has(state) ? `Versión ${version.version}: ${activity.charAt(0).toLowerCase()}${activity.slice(1)}` : activity,
    steps: stepsAt(STUDIO_STEPS, index, state),
    results,
    actions: [],
    createdAt: studio.createdAt,
    updatedAt: later(studio.updatedAt, version.updatedAt),
    ...(state === "completed" ? { finishedAt: version.updatedAt } : {}),
  };
}

function editProjects({ edits }: ProjectSources): Project[] {
  if (!edits) return [];
  return edits.list(SCAN).flatMap((edit) => {
    const version = edits.version(edit.id);
    return version ? [editProject(edit, version, edits.latestReady(edit.id))] : [];
  });
}

/** An edit of the owner's footage, through the stages its pipeline records. */
export function editProject(edit: VideoEdit, version: EditVersion, previous: EditVersion | undefined): Project {
  const state = STATES[version.status];
  const stage = stageAt(EDIT_STAGE_STARTS, version.status, version.progress);
  const index = state === "completed" ? EDIT_STEPS.length : state === "pending" ? 0 : Object.keys(EDIT_STAGE_STARTS).indexOf(stage);
  const preview = (ready: EditVersion | undefined) => ready?.result?.preview;
  const shown = state === "completed" ? preview(version) : preview(previous);
  const results: ProjectResult[] = shown ? [{ label: state === "completed" ? "Ver video" : "Ver la versión anterior", url: `/api/attachments/${shown}` }] : [];
  const result = version.result;
  const activity = {
    pending: version.attempts > 0 ? "Se cortó mientras se editaba; lo vuelve a intentar." : "En cola.",
    running: EDIT_WORK[stage],
    completed: result?.warnings[0] ? sentence(result.warnings[0]) : result ? `Listo: dura ${formatDuration(result.durationMs)}.` : "Listo.",
    failed: failedAt(EDIT_STEPS[index]),
    cancelled: "Lo reemplazó una versión más nueva.",
  }[state as "pending" | "running" | "completed" | "failed" | "cancelled"];
  return {
    id: `edit:${edit.id}`,
    kind: "edit",
    title: edit.title.slice(0, 200),
    state,
    activity: version.version > 1 && ACTIVE.has(state) ? `Versión ${version.version}: ${activity.charAt(0).toLowerCase()}${activity.slice(1)}` : activity,
    steps: stepsAt(EDIT_STEPS, index, state),
    results,
    actions: [],
    createdAt: edit.createdAt,
    updatedAt: later(edit.updatedAt, version.updatedAt),
    ...(state === "completed" ? { finishedAt: version.updatedAt } : {}),
  };
}

function pageProjects({ pages }: ProjectSources): Project[] {
  return pages ? pages.list(SCAN).map((page) => pageProject(page, pages.url(page))) : [];
}

const PAGE_STEPS = ["Escribir la página", "Publicarla"];

/** A web page: one model call writes it, and publishing puts it online; a change keeps the previous version online meanwhile. */
export function pageProject(page: Page & { responses: number }, url: string): Project {
  const online = page.html !== null;
  const state: ProjectState = page.status === "generating" ? "running" : page.status === "failed" ? "failed" : "completed";
  const answers = page.responses === 1 ? "recibió 1 respuesta" : `recibió ${page.responses} respuestas`;
  const activity =
    state === "running"
      ? online
        ? "Está aplicando los cambios que pediste; sigue online la versión anterior."
        : "Está escribiendo la página."
      : state === "failed"
        ? failedAt(PAGE_STEPS[0])
        : page.error
          ? "El último cambio no salió; sigue online la versión anterior."
          : page.responses > 0
            ? `Está online y ${answers}.`
            : "Está online.";
  return {
    id: `page:${page.id}`,
    kind: "page",
    title: page.title.slice(0, 200),
    state,
    activity,
    steps: stepsAt(PAGE_STEPS, state === "completed" ? PAGE_STEPS.length : 0, state),
    results: online ? [{ label: "Abrir página", url }] : [],
    actions: [],
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
    ...(state === "completed" ? { finishedAt: page.updatedAt } : {}),
  };
}

function appProjects({ apps }: ProjectSources): Project[] {
  if (!apps) return [];
  return apps
    .list(SCAN)
    .filter((app) => app.status !== "stopping" && app.status !== "stopped")
    .map((app) => appProject(app, apps.card(app)));
}

const APP_STEPS = ["Construir y revisar la app", "Publicarla"];

/** An app: a builder session makes and reviews it, then the host publishes it under its secret link. */
export function appProject(app: App, card: AppCardData): Project {
  const state: ProjectState = { queued: "pending", building: "running", built: "running", deploying: "running", live: "completed", failed: "failed", stopping: "cancelled", stopped: "cancelled" }[app.status] as ProjectState;
  const publishing = app.status === "built" || app.status === "deploying";
  const done = card.steps.filter((step) => step.status === "completed").length;
  const tasks = card.steps.length > 0 ? ` (${done} de ${card.steps.length} tareas hechas)` : "";
  const activity =
    app.status === "queued"
      ? card.activity ? sentence(card.activity) : "En cola."
      : app.status === "building"
        ? `${card.activity ? sentence(card.activity).replace(/[.…]+$/, "") : "Está construyendo la app"}${tasks}.`
        : publishing
          ? "Está publicándola."
          : app.status === "failed"
            ? failedAt(APP_STEPS[0])
            : card.pendingChanges
              ? "Está online; los cambios que pediste van después."
              : card.summary
                ? sentence(card.summary)
                : "Está online.";
  const links = card.url ? [{ label: "Abrir app", url: card.url }, ...card.links.slice(0, 3).map((link) => ({ label: link.label.slice(0, 40), url: link.url }))] : [];
  return {
    id: `app:${app.id}`,
    kind: "app",
    title: app.title.slice(0, 200),
    state,
    activity,
    steps: stepsAt(APP_STEPS, state === "completed" ? APP_STEPS.length : publishing ? 1 : 0, state),
    results: links,
    actions: [],
    ...(app.status === "queued" && app.resumeAt ? { retryAt: app.resumeAt } : {}),
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    ...(app.liveAt && state === "completed" ? { finishedAt: app.liveAt } : {}),
  };
}
