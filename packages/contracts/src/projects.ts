import { z } from "zod";

/**
 * Where a project stands, decided only by stored state, never by the clock. `waiting` needs the
 * owner (an answer, or a retry only he can ask for); `paused` is a project he stopped.
 */
export const ProjectState = z.enum(["pending", "running", "waiting", "paused", "completed", "failed", "cancelled"]);
export type ProjectState = z.infer<typeof ProjectState>;

/** What JARVIS is making for the owner: a narrated video, an edit of his footage, a web page, an app, or a multi-step job. */
export const ProjectKind = z.enum(["video", "edit", "studio", "page", "app", "task"]);
export type ProjectKind = z.infer<typeof ProjectKind>;

/** A step already done, the one in progress (or waiting), one still ahead, or the one where the work failed or was stopped. */
export const ProjectStepState = z.enum(["done", "current", "next", "failed", "stopped"]);
export type ProjectStepState = z.infer<typeof ProjectStepState>;

/** One of the real stages of the work, in the owner's words. */
export const ProjectStep = z.object({ label: z.string().max(80), state: ProjectStepState });
export type ProjectStep = z.infer<typeof ProjectStep>;

/** A way to reach the result: watch it, open it or download it. */
export const ProjectResult = z.object({ label: z.string().max(40), url: z.string().max(2000), download: z.boolean().optional() });
export type ProjectResult = z.infer<typeof ProjectResult>;

/** What the owner can do with a delegated job from Proyectos; the server offers only what works now. */
export const ProjectAction = z.enum(["stop", "resume", "retry", "cancel"]);
export type ProjectAction = z.infer<typeof ProjectAction>;

const At = z.string().max(40);

/**
 * Something the owner asked JARVIS to produce, as he follows it in Proyectos. `activity` says in one
 * sentence what it does now, what it waits for or how it ended. `question` is a decision only he can
 * give, answered from Proyectos. `retryAt` is when a project that waits goes on by itself.
 */
export const Project = z.object({
  id: z.string().max(80),
  kind: ProjectKind,
  title: z.string().max(200),
  state: ProjectState,
  activity: z.string().max(300),
  steps: z.array(ProjectStep).max(8),
  question: z.string().max(2000).optional(),
  results: z.array(ProjectResult).max(4),
  actions: z.array(ProjectAction).max(3),
  retryAt: At.optional(),
  createdAt: At,
  updatedAt: At,
  finishedAt: At.optional(),
});
export type Project = z.infer<typeof Project>;

/** What the Proyectos screen shows; `runnerOnline` says whether jobs and apps in the queue will actually move. */
export const ProjectsView = z.object({ runnerOnline: z.boolean(), projects: z.array(Project).max(60) });
export type ProjectsView = z.infer<typeof ProjectsView>;

/** The owner's answer to the question a job waits on. */
export const ProjectAnswer = z.object({ text: z.string().trim().min(1).max(4000) });
export type ProjectAnswer = z.infer<typeof ProjectAnswer>;
