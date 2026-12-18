import type { EditCard, EditStatus, TaskPhase, TaskStatus, VideoCard, VideoStatus } from "@jarvis/contracts";
import { AppStore, type App, type AppStatus } from "../apps/app-store.js";
import type { Db } from "../db/database.js";
import { EditStore } from "../edits/edit-store.js";
import { BUILD_CHAT_SOURCE, BUILD_PROJECT } from "../publisher/spool.js";
import { TaskStore, type Task } from "../tasks/task-store.js";
import { VideoStore } from "../videos/video-store.js";

/** What a long process's Live Activity shows; the iPhone app decodes exactly these fields. */
export interface WorkActivityContent {
  stage: string;
  state: "working" | "done" | "failed";
  /** From 0 to 1, when the process measures it. */
  progress?: number;
  done?: number;
  total?: number;
  /** The SF Symbol it shows while it works; apps before build 53 pick one by kind. */
  symbol?: string;
  /** The JARVIS path a tap opens. */
  link?: string;
}

export type WorkKind = "task" | "video" | "edit" | "app";

/** How each kind of process looks on the iPhone; a new kind needs only a line here, not a new version of the app. */
const KIND_LOOK: Record<WorkKind, { symbol: string; link: string }> = {
  task: { symbol: "gearshape.2", link: "/proyectos" },
  video: { symbol: "film", link: "/" },
  edit: { symbol: "scissors", link: "/" },
  app: { symbol: "square.grid.2x2", link: "/creaciones" },
};

/** A long process JARVIS runs for the owner, under the ref its Live Activity keeps. */
export interface WorkItem {
  ref: string;
  kind: WorkKind;
  title: string;
  startedAt: string;
  content: WorkActivityContent;
}

/** Where the processes come from; a server without one of them simply lists none of that kind. */
export interface WorkSources {
  tasks?: { list(filter: "all", limit: number): Task[] };
  videos?: { list(limit: number): { id: string; createdAt: string; updatedAt: string }[]; card(videoId: string): VideoCard | undefined };
  edits?: { list(limit: number): { id: string; createdAt: string; updatedAt: string }[]; card(editId: string): EditCard | undefined };
  apps?: { list(limit: number): App[] };
}

/** This server's processes: tasks and apps live in the work database, videos and edits in the main one. */
export function workSources(db: Db, workDb?: Db): WorkSources {
  return { videos: new VideoStore(db), edits: new EditStore(db), ...(workDb ? { tasks: new TaskStore(workDb), apps: new AppStore(workDb) } : {}) };
}

/** A finished process stays listed this long, so its activity shows how it ended. */
const FINISHED_MS = 10 * 60_000;
/** A process that has not moved in this long is not shown, even if it still says it is working. */
const STALE_MS = 12 * 60 * 60_000;
const SCAN = 20;

const TASK_STAGES: Record<TaskStatus, [string, WorkActivityContent["state"]]> = {
  queued: ["En cola", "working"],
  running: ["Trabajando", "working"],
  awaiting_owner: ["Espera tu respuesta", "working"],
  ready: ["Listo para revisar", "done"],
  accepted: ["Terminado", "done"],
  failed: ["Falló", "failed"],
  cancelled: ["Cancelado", "failed"],
};
const TASK_PHASES: Record<TaskPhase, string> = { plan: "Planificando", execute: "Trabajando", review: "Revisando" };
const VIDEO_STAGES: Record<VideoStatus, [string, WorkActivityContent["state"]]> = {
  queued: ["En cola", "working"],
  voice: ["Grabando la voz", "working"],
  render: ["Armando el video", "working"],
  verify: ["Revisándolo", "working"],
  ready: ["Listo", "done"],
  failed: ["Falló", "failed"],
  cancelled: ["Cancelado", "failed"],
};
const EDIT_STAGES: Record<EditStatus, [string, WorkActivityContent["state"]]> = {
  queued: ["En cola", "working"],
  analyze: ["Mirando el material", "working"],
  plan: ["Planeando la edición", "working"],
  prepare: ["Preparando", "working"],
  render: ["Editando", "working"],
  verify: ["Revisándolo", "working"],
  ready: ["Listo", "done"],
  failed: ["Falló", "failed"],
  cancelled: ["Cancelado", "failed"],
};
const APP_STAGES: Partial<Record<AppStatus, [string, WorkActivityContent["state"]]>> = {
  queued: ["En cola", "working"],
  building: ["Construyendo", "working"],
  built: ["Construida", "working"],
  deploying: ["Publicando", "working"],
  live: ["Publicada", "done"],
  failed: ["Falló", "failed"],
};

/** The processes working now, and those that ended in the last minutes, newest first. */
export function workItems(sources: WorkSources, now: Date): WorkItem[] {
  const items = [
    ...(sources.tasks?.list("all", SCAN).filter((task) => task.project !== BUILD_PROJECT && task.source !== BUILD_CHAT_SOURCE).map(taskItem) ?? []),
    ...(sources.videos?.list(SCAN).flatMap((video) => videoItem(sources.videos!.card(video.id), video.createdAt, video.updatedAt)) ?? []),
    ...(sources.edits?.list(SCAN).flatMap((edit) => editItem(sources.edits!.card(edit.id), edit.createdAt, edit.updatedAt)) ?? []),
    ...(sources.apps?.list(SCAN).flatMap(appItem) ?? []),
  ];
  return items
    .filter(({ item, updatedAt }) => current(item, updatedAt, now))
    .map(({ item }) => ({ ...item, content: { ...item.content, ...KIND_LOOK[item.kind] } }))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** One process by its ref, while it is still listed. */
export function workItem(sources: WorkSources, ref: string, now: Date): WorkItem | undefined {
  return workItems(sources, now).find((item) => item.ref === ref);
}

type Listed = { item: WorkItem; updatedAt: string };

function current(item: WorkItem, updatedAt: string, now: Date): boolean {
  const idle = now.getTime() - Date.parse(updatedAt);
  return idle < (item.content.state === "working" ? STALE_MS : FINISHED_MS);
}

function taskItem(task: Task): Listed {
  const [stage, state] = TASK_STAGES[task.status];
  const working = task.status === "running" && task.phase ? TASK_PHASES[task.phase] : stage;
  return { item: { ref: `task:${task.id}`, kind: "task", title: task.title, startedAt: task.createdAt, content: { stage: working, state } }, updatedAt: task.updatedAt };
}

function videoItem(card: VideoCard | undefined, createdAt: string, updatedAt: string): Listed[] {
  if (!card) return [];
  const [stage, state] = VIDEO_STAGES[card.status];
  return [{ item: { ref: `video:${card.videoId}`, kind: "video", title: card.title, startedAt: createdAt, content: { stage, state, progress: card.progress } }, updatedAt }];
}

function editItem(card: EditCard | undefined, createdAt: string, updatedAt: string): Listed[] {
  if (!card) return [];
  const [stage, state] = EDIT_STAGES[card.status];
  return [{ item: { ref: `edit:${card.editId}`, kind: "edit", title: card.title, startedAt: createdAt, content: { stage, state, progress: card.progress } }, updatedAt }];
}

function appItem(app: App): Listed[] {
  const known = APP_STAGES[app.status];
  if (!known) return [];
  const [stage, state] = known;
  const done = app.steps.filter((step) => step.status === "completed").length;
  const content: WorkActivityContent = { stage, state, ...(app.steps.length > 0 ? { done, total: app.steps.length } : {}) };
  return [{ item: { ref: `app:${app.id}`, kind: "app", title: app.title, startedAt: app.createdAt, content }, updatedAt: app.updatedAt }];
}
