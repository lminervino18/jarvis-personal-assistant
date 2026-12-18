import { z } from "zod";
import { TaskBlockerKind } from "./tasks.js";

/** Where a project, or one of its steps, stands. Only stored state decides it, never the clock. */
export const ProjectState = z.enum(["pending", "running", "completed", "blocked", "failed", "cancelled"]);
export type ProjectState = z.infer<typeof ProjectState>;

/** The runner's phases, the publication that follows them, and the steps an app builder writes for itself. */
export const ProjectStepKind = z.enum(["plan", "execute", "review", "publish", "build"]);
export type ProjectStepKind = z.infer<typeof ProjectStepKind>;

/** Who published the result: the JARVIS publisher, GitHub (pull request, base branch or a new repository with its site) or the apps host. */
export const PublishChannel = z.enum(["jarvis", "pr", "main", "new", "app"]);
export type PublishChannel = z.infer<typeof PublishChannel>;

/** Why a project waits for the owner: a task blocker, or the owner stopped it. */
export const ProjectBlockerKind = z.enum([...TaskBlockerKind.options, "paused"]);
export type ProjectBlockerKind = z.infer<typeof ProjectBlockerKind>;

/** What the owner can do with a task from Proyectos; approving or rejecting answers the approval the task waits on. */
export const ProjectAction = z.enum(["stop", "resume", "retry", "approve", "reject", "cancel"]);
export type ProjectAction = z.infer<typeof ProjectAction>;

const Line = z.string().max(600);
const Text = z.string().max(2000);
const At = z.string().max(40);

export const ProjectLink = z.object({ label: z.string().max(200), url: z.string().max(2000) });
export type ProjectLink = z.infer<typeof ProjectLink>;

/** A file the work produced or changed; `url` only when the owner can open it. */
export const ProjectFile = z.object({ name: z.string().max(400), note: Line.optional(), url: z.string().max(2000).optional() });
export type ProjectFile = z.infer<typeof ProjectFile>;

/** A command an agent ran, such as the tests, with its exit code. */
export const ProjectCheck = z.object({ command: Line, exitCode: z.number().int(), summary: Line });
export type ProjectCheck = z.infer<typeof ProjectCheck>;

/** An acceptance criterion, with the reviewer's verdict and evidence once there is one. */
export const ProjectFinding = z.object({ text: Line, status: z.enum(["pass", "fail", "unverified"]).optional(), evidence: Line.optional() });
export type ProjectFinding = z.infer<typeof ProjectFinding>;

/** One try at a step: an agent run or a publication. `errorCode` is the runner's own code. */
export const ProjectAttempt = z.object({
  state: ProjectState,
  startedAt: At,
  endedAt: At.optional(),
  errorCode: z.string().max(40).optional(),
  error: Line.optional(),
});
export type ProjectAttempt = z.infer<typeof ProjectAttempt>;

/**
 * One step of a project. `round` counts the steps of the same kind so far, so a second review is
 * «vuelta 2». Steps already done come from recorded runs; steps ahead are the runner's fixed
 * pipeline, so the list grows only when the work really takes another round.
 */
export const ProjectStep = z.object({
  id: z.string().max(80),
  kind: ProjectStepKind,
  round: z.number().int().positive(),
  title: Line.optional(),
  state: ProjectState,
  current: z.boolean(),
  startedAt: At.optional(),
  endedAt: At.optional(),
  summary: Text.optional(),
  outcome: Line.optional(),
  models: z.array(z.string().max(80)).max(8),
  channel: PublishChannel.optional(),
  findings: z.array(ProjectFinding).max(12),
  changes: z.array(Line).max(40),
  files: z.array(ProjectFile).max(40),
  links: z.array(ProjectLink).max(10),
  checks: z.array(ProjectCheck).max(20),
  attempts: z.array(ProjectAttempt).max(30),
});
export type ProjectStep = z.infer<typeof ProjectStep>;

export const ProjectEvent = z.object({ id: z.number().int(), at: At, kind: z.string().max(40), text: Line });
export type ProjectEvent = z.infer<typeof ProjectEvent>;

export const ProjectApproval = z.object({ description: Line, status: z.enum(["pending", "approved", "rejected"]), requestedAt: At, decidedAt: At.optional() });
export type ProjectApproval = z.infer<typeof ProjectApproval>;

/**
 * Multi-step work JARVIS runs for the owner in the background: a delegated task or an app.
 * `updatedAt` is the last recorded activity; `retryAt` is when the runner goes on by itself.
 * Each plan the planner wrote stays in its own plan step, so a changed plan keeps its history.
 */
export const Project = z.object({
  id: z.string().max(80),
  kind: z.enum(["task", "app"]),
  ref: z.number().int().positive().optional(),
  title: z.string().max(400),
  state: ProjectState,
  paused: z.boolean(),
  blocker: z.object({ kind: ProjectBlockerKind, message: Text.optional(), approvalId: z.uuid().optional() }).optional(),
  error: Text.optional(),
  retryAt: At.optional(),
  createdAt: At,
  updatedAt: At,
  finishedAt: At.optional(),
  steps: z.array(ProjectStep).max(60),
  approvals: z.array(ProjectApproval).max(10),
  result: z.object({ summary: Text.optional(), url: z.string().max(2000).optional(), links: z.array(ProjectLink).max(10), files: z.array(ProjectFile).max(20) }).optional(),
  history: z.array(ProjectEvent).max(60),
  actions: z.array(ProjectAction).max(3),
});
export type Project = z.infer<typeof Project>;

/** What the Proyectos screen shows; `runnerOnline` says whether queued work will actually move. */
export const ProjectsView = z.object({ runnerOnline: z.boolean(), projects: z.array(Project).max(50) });
export type ProjectsView = z.infer<typeof ProjectsView>;
