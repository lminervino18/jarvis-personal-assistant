import type { Project, ProjectAction, ProjectAttempt, ProjectFile, ProjectLink, ProjectState, ProjectStep, ProjectStepKind, ProjectsView, PublishChannel, TaskPhase } from "@jarvis/contracts";
import type { AppCardData } from "../apps/app-service.js";
import type { App } from "../apps/app-store.js";
import { BUILD_CHAT_SOURCE, BUILD_PROJECT } from "../publisher/spool.js";
import type { TaskSpec } from "./schemas.js";
import { RESUMABLE_BLOCKERS } from "./task-service.js";
import type { Publication, Task, TaskApproval, TaskEventRecord, TaskRunRecord, TaskStore } from "./task-store.js";

/** Everything stored about one task that its project view is built from. */
export interface TaskRecords {
  task: Task;
  runs: TaskRunRecord[];
  events: TaskEventRecord[];
  approvals: TaskApproval[];
  publications: Publication[];
}

export interface AppSource {
  list(limit: number): App[];
  card(app: App): AppCardData;
}

const TASK_LIMIT = 30;
const APP_LIMIT = 20;
const EVENT_SCAN = 500;
const HISTORY = 60;
const MAX_FILES = 40;
const MAX_TEXT = 2000;
const MAX_LINE = 600;
const NEXT_PHASES: Record<TaskPhase, TaskPhase[]> = { plan: ["execute", "review"], execute: ["review"], review: [] };
const ACTIVE: ReadonlySet<ProjectState> = new Set(["pending", "running", "blocked"]);

type Item = { phase: ProjectStepKind; status: "running" | "succeeded" | "failed" | "interrupted" | "queued"; at: string; run?: TaskRunRecord; publication?: Publication };
type Group = { kind: ProjectStepKind; items: Item[] };

const line = (text: string) => text.slice(0, MAX_LINE);
const text = (value: string) => value.slice(0, MAX_TEXT);

/** The projects the owner follows in Proyectos: delegated tasks (not Construir's own publications) and apps not taken down. */
export function projectsView(store: TaskStore, apps: AppSource | undefined, runnerOnline: boolean): ProjectsView {
  const tasks = store.listExcept(BUILD_CHAT_SOURCE, TASK_LIMIT).map((task) =>
    taskProject({ task, runs: store.runs(task.id), events: store.history(task.id, EVENT_SCAN), approvals: store.approvals(task.id), publications: store.publications(task.id) }),
  );
  const built = apps ? apps.list(APP_LIMIT).filter((app) => app.status !== "stopping" && app.status !== "stopped").map((app) => appProject(app, apps.card(app))) : [];
  return { runnerOnline, projects: [...tasks, ...built].sort(byAttention) };
}

function byAttention(a: Project, b: Project): number {
  const active = Number(ACTIVE.has(b.state)) - Number(ACTIVE.has(a.state));
  return active || b.updatedAt.localeCompare(a.updatedAt);
}

/** What the owner can do with a task from Proyectos; the route refuses anything else. A question is answered in the chat. */
export function projectActions(task: Task): ProjectAction[] {
  if (task.status === "queued" || task.status === "running") return [task.paused ? "resume" : "stop", "cancel"];
  if (task.status === "failed") return ["retry"];
  if (task.status !== "awaiting_owner") return [];
  if (task.blocker?.kind === "approval") return ["approve", "reject", "cancel"];
  if (task.blocker && RESUMABLE_BLOCKERS.has(task.blocker.kind)) return ["retry", "cancel"];
  return ["cancel"];
}

/**
 * A task as a project. Recorded runs and publications become the steps already taken, grouped so
 * that retries of a step stay in it; the steps ahead are the runner's fixed pipeline from the phase
 * it is in. Nothing depends on the clock.
 */
export function taskProject(records: TaskRecords): Project {
  const { task, approvals, publications } = records;
  const groups = groupItems(timeline(records.runs, publications));
  const state = taskState(task, publications.at(-1));
  const steps = withRounds([...recordedSteps(records, groups, state), ...nextSteps(task, groups, state)]);
  const updatedAt = [task.updatedAt, records.events.at(-1)?.createdAt, records.runs.at(-1)?.endedAt, publications.at(-1)?.updatedAt].filter((at): at is string => Boolean(at)).sort().at(-1)!;
  const blocker = task.status === "awaiting_owner" && task.blocker ? task.blocker : task.paused && (task.status === "queued" || task.status === "running") ? { kind: "paused" as const } : undefined;
  return {
    id: `task:${task.id}`,
    kind: "task",
    ref: task.ref,
    title: line(task.title),
    state,
    paused: task.paused,
    ...(blocker ? { blocker: { kind: blocker.kind, ...("message" in blocker ? { message: text(blocker.message) } : {}), ...("approvalId" in blocker && blocker.approvalId ? { approvalId: blocker.approvalId } : {}) } } : {}),
    ...errorOf(task, publications.at(-1)),
    ...(task.status === "queued" && task.notBefore ? { retryAt: task.notBefore } : {}),
    createdAt: task.createdAt,
    updatedAt,
    ...(task.finishedAt ? { finishedAt: task.finishedAt } : {}),
    steps,
    approvals: approvals.slice(-10).map((approval) => ({
      description: line(approval.description),
      status: approval.status,
      requestedAt: approval.requestedAt,
      ...(approval.decidedAt ? { decidedAt: approval.decidedAt } : {}),
    })),
    ...(task.status === "ready" || task.status === "accepted" ? { result: taskResult(task, publications.at(-1)) } : {}),
    history: records.events.slice(-HISTORY).map((event) => ({ id: event.id, at: event.createdAt, kind: event.kind.slice(0, 40), text: line(event.message) })),
    actions: projectActions(task),
  };
}

function timeline(runs: TaskRunRecord[], publications: Publication[]): Item[] {
  const fromRuns: Item[] = runs.filter((run) => run.errorCode !== "skipped").map((run) => ({ phase: run.phase, status: run.status, at: run.startedAt, run }));
  const fromPublications: Item[] = publications.map((publication) => ({ phase: "publish", status: publicationStatus(publication), at: publication.requestedAt, publication }));
  return [...fromRuns, ...fromPublications].sort((a, b) => a.at.localeCompare(b.at));
}

function publicationStatus(publication: Publication): Item["status"] {
  if (publication.status === "published") return "succeeded";
  return publication.status === "failed" ? "failed" : publication.status === "running" ? "running" : "queued";
}

function groupItems(items: Item[]): Group[] {
  const groups: Group[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last && last.kind === item.phase && last.items.at(-1)?.status !== "succeeded") last.items.push(item);
    else groups.push({ kind: item.phase, items: [item] });
  }
  return groups;
}

function taskState(task: Task, publication: Publication | undefined): ProjectState {
  switch (task.status) {
    case "queued":
      return task.paused ? "blocked" : "pending";
    case "running":
      return "running";
    case "awaiting_owner":
      return "blocked";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      if (publication) return publicationState(publication);
      return task.status === "ready" && willPublish(task) ? "pending" : "completed";
  }
}

function publicationState(publication: Publication): ProjectState {
  return { queued: "pending", running: "running", published: "completed", failed: "failed" }[publication.status] as ProjectState;
}

function willPublish(task: Task): boolean {
  return task.project === BUILD_PROJECT || task.target !== undefined;
}

function errorOf(task: Task, publication: Publication | undefined): { error?: string } {
  if (task.status === "failed" && task.blocker) return { error: text(task.blocker.message) };
  if ((task.status === "ready" || task.status === "accepted") && publication?.status === "failed") return publication.message ? { error: text(publication.message) } : {};
  return {};
}

/** Whether the runner is still on the last recorded step: retrying it, waiting on it, or closing it. */
function continuesLast(task: Task, groups: Group[]): boolean {
  const last = groups.at(-1);
  if (!last || last.kind !== task.phase) return false;
  return last.items.at(-1)?.status !== "succeeded" || task.status === "running";
}

function recordedSteps(records: TaskRecords, groups: Group[], state: ProjectState): ProjectStep[] {
  const { task } = records;
  const carriesOn = task.phase !== null && continuesLast(task, groups);
  const latest = (kind: ProjectStepKind) => groups.findLastIndex((group) => group.kind === kind && group.items.at(-1)?.status === "succeeded");
  const details = { plan: latest("plan"), execute: latest("execute"), review: latest("review") };
  return groups.map((group, index) => {
    const current = index === groups.length - 1 && (carriesOn || (group.kind === "publish" && group.items.at(-1)?.status !== "succeeded" && state !== "completed"));
    const step = baseStep(group.kind, groupState(group, current, state), current, group.items.map(attemptOf));
    const events = stepEvents(records.events, group);
    if (group.kind === "publish") return { ...step, ...publishDetails(group) };
    const filled = { ...step, ...runDetails(group, events) };
    if (group.kind === "plan") return { ...filled, ...planDetails(planOf(events) ?? (index === details.plan ? task.spec : undefined)) };
    if (group.kind === "execute" && index === details.execute) return { ...filled, ...executeDetails(task) };
    if (group.kind === "review" && index === details.review) return { ...filled, ...reviewDetails(task) };
    return filled;
  });
}

function groupState(group: Group, current: boolean, state: ProjectState): ProjectState {
  const last = group.items.at(-1)!;
  if (current) return state;
  if (last.status === "running") return "running";
  if (last.status === "succeeded") return "completed";
  if (last.status === "queued") return "pending";
  return last.status === "failed" ? "failed" : "cancelled";
}

function nextSteps(task: Task, groups: Group[], state: ProjectState): ProjectStep[] {
  const steps: ProjectStep[] = [];
  const live = task.status === "queued" || task.status === "running" || task.status === "awaiting_owner";
  if (task.phase && !continuesLast(task, groups)) {
    const final = task.status === "failed" || task.status === "cancelled";
    if (live || final) steps.push(baseStep(task.phase, state, true, []));
  }
  if (live && task.phase) for (const phase of NEXT_PHASES[task.phase]) steps.push(baseStep(phase, "pending", false, []));
  const published = groups.some((group) => group.kind === "publish");
  if (willPublish(task) && !published && (live || task.status === "ready")) {
    const channel = publishChannelOf(task);
    steps.push({ ...baseStep("publish", "pending", task.status === "ready", []), ...(channel ? { channel } : {}) });
  }
  return steps;
}

function publishChannelOf(task: Task): PublishChannel | undefined {
  if (task.project === BUILD_PROJECT) return "jarvis";
  return task.target?.kind === "new" ? "new" : undefined;
}

function baseStep(kind: ProjectStepKind, state: ProjectState, current: boolean, attempts: ProjectAttempt[]): ProjectStep {
  return { id: "", kind, round: 1, state, current, models: [], findings: [], changes: [], files: [], links: [], checks: [], attempts: attempts.slice(-30) };
}

function withRounds(steps: ProjectStep[]): ProjectStep[] {
  const seen = new Map<ProjectStepKind, number>();
  return steps.map((step) => {
    const round = (seen.get(step.kind) ?? 0) + 1;
    seen.set(step.kind, round);
    return { ...step, id: `${step.kind}-${round}`, round };
  });
}

function attemptOf(item: Item): ProjectAttempt {
  if (item.publication) {
    const { publication } = item;
    const final = publication.status === "published" || publication.status === "failed";
    return {
      state: publicationState(publication),
      startedAt: publication.requestedAt,
      ...(final ? { endedAt: publication.updatedAt } : {}),
      ...(publication.status === "failed" && publication.message ? { error: line(publication.message) } : {}),
    };
  }
  const run = item.run!;
  const state: ProjectState = run.status === "running" ? "running" : run.status === "succeeded" ? "completed" : run.status === "failed" || run.errorCode !== "cancelled" ? "failed" : "cancelled";
  return {
    state,
    startedAt: run.startedAt,
    ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    ...(run.errorCode ? { errorCode: run.errorCode.slice(0, 40) } : {}),
    ...(run.errorMessage ? { error: line(run.errorMessage) } : {}),
  };
}

function stepEvents(events: TaskEventRecord[], group: Group): TaskEventRecord[] {
  const runs = new Set(group.items.flatMap((item) => (item.run ? [item.run.id] : [])));
  return events.filter((event) => typeof event.data?.run === "string" && runs.has(event.data.run) && event.kind !== "phase_started");
}

function runDetails(group: Group, events: TaskEventRecord[]): Partial<ProjectStep> {
  const runs = group.items.flatMap((item) => (item.run ? [item.run] : []));
  const last = runs.at(-1);
  const outcome = events.at(-1)?.message;
  return {
    startedAt: runs[0]?.startedAt,
    ...(last?.endedAt && last.status !== "running" ? { endedAt: last.endedAt } : {}),
    models: [...new Set(runs.flatMap((run) => run.models))].slice(0, 8).map((model) => model.slice(0, 80)),
    ...(outcome ? { outcome: line(outcome) } : {}),
  };
}

function planOf(events: TaskEventRecord[]): TaskSpec | undefined {
  const spec = events.findLast((event) => event.data?.spec !== undefined)?.data?.spec;
  return spec ? (spec as TaskSpec) : undefined;
}

function planDetails(spec: TaskSpec | undefined): Partial<ProjectStep> {
  if (!spec) return {};
  return {
    summary: text(spec.goal),
    findings: spec.acceptanceCriteria.slice(0, 12).map((criterion) => ({ text: line(criterion.text) })),
    changes: spec.deliverables.slice(0, 40).map(line),
  };
}

function fileUrl(task: Task, path: string): string {
  return `/api/tasks/${task.ref}/files?path=${encodeURIComponent(path)}`;
}

function diffLink(task: Task): ProjectLink[] {
  return task.evidence ? [{ label: "Ver cambios", url: `/api/tasks/${task.ref}/diff` }] : [];
}

function deliverables(task: Task): ProjectFile[] {
  return (task.report?.deliverables ?? []).map((item) => ({ name: line(item.path), note: line(item.description), url: fileUrl(task, item.path) }));
}

function executeDetails(task: Task): Partial<ProjectStep> {
  const report = task.report;
  if (!report) return {};
  const delivered = deliverables(task);
  const named = new Set(delivered.map((file) => file.name));
  const changed = (task.evidence?.changedFiles ?? []).filter((file) => !named.has(file)).map((file) => ({ name: line(file) }));
  return {
    summary: text(report.summary),
    changes: report.changes.slice(0, 40).map((change) => line(`${change.path}: ${change.description}`)),
    checks: report.commandsRun.slice(0, 20).map((check) => ({ command: line(check.command), exitCode: check.exitCode, summary: line(check.summary) })),
    files: [...delivered, ...changed].slice(0, MAX_FILES),
    links: diffLink(task),
  };
}

function reviewDetails(task: Task): Partial<ProjectStep> {
  const review = task.review;
  if (!review) return {};
  const criteria = new Map((task.spec?.acceptanceCriteria ?? []).map((criterion) => [criterion.id, criterion.text]));
  return {
    summary: text(review.summary),
    findings: review.criteria.slice(0, 12).map((criterion) => ({ text: line(criteria.get(criterion.id) ?? criterion.id), status: criterion.status, evidence: line(criterion.evidence) })),
    changes: review.requiredChanges.slice(0, 40).map(line),
    checks: review.checksRun.slice(0, 20).map((check) => ({ command: line(check.command), exitCode: check.exitCode, summary: line(check.summary) })),
  };
}

function publishDetails(group: Group): Partial<ProjectStep> {
  const publication = group.items.at(-1)!.publication!;
  const outcome = publication.message ?? (publication.commitSha ? `Commit ${publication.commitSha.slice(0, 7)}` : undefined);
  return {
    channel: publication.kind,
    startedAt: group.items[0]!.at,
    ...(publication.status === "published" || publication.status === "failed" ? { endedAt: publication.updatedAt } : {}),
    summary: text(publication.commitTitle),
    ...(outcome ? { outcome: line(outcome) } : {}),
    links: publication.url ? [{ label: "Ver publicación", url: publication.url }] : [],
  };
}

function taskResult(task: Task, publication: Publication | undefined): NonNullable<Project["result"]> {
  const published = publication?.status === "published" && publication.url ? [{ label: "Ver publicación", url: publication.url }] : [];
  const files = deliverables(task).slice(0, 20);
  const changes = diffLink(task);
  const url = published[0]?.url ?? files[0]?.url ?? changes[0]?.url;
  const links = [...published, ...changes];
  return { ...(task.report ? { summary: text(task.report.summary) } : {}), ...(url ? { url } : {}), links, files };
}

const APP_STATES: Record<App["status"], ProjectState> = {
  queued: "pending",
  building: "running",
  built: "running",
  deploying: "running",
  live: "completed",
  failed: "failed",
  stopping: "cancelled",
  stopped: "cancelled",
};

/** An app as a project: the builder's own step list, then its publication on the apps host. */
export function appProject(app: App, card: AppCardData): Project {
  const state = APP_STATES[app.status];
  const building = app.status === "building";
  const steps = card.steps.map((todo, index) => {
    const working = todo.status === "in_progress";
    const stepState: ProjectState = todo.status === "completed" ? "completed" : working && building ? "running" : working && app.status === "failed" ? "failed" : "pending";
    const step = baseStep("build", stepState, working && (building || app.status === "failed"), []);
    return { ...step, id: `build-${index + 1}`, round: index + 1, title: line(todo.text), ...(working && building && card.activity ? { summary: text(card.activity) } : {}) };
  });
  const publishState: ProjectState = app.status === "deploying" ? "running" : app.status === "live" ? "completed" : "pending";
  const links = card.links.slice(0, 10).map((link) => ({ label: line(link.label), url: link.url }));
  const publish = { ...baseStep("publish", publishState, app.status === "built" || app.status === "deploying", []), id: "publish-1", channel: "app" as const, links };
  return {
    id: `app:${app.id}`,
    kind: "app",
    title: line(app.title),
    state,
    paused: false,
    ...(card.error ? { error: text(card.error) } : {}),
    ...(app.status === "queued" && app.resumeAt ? { retryAt: app.resumeAt } : {}),
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    ...(app.liveAt ? { finishedAt: app.liveAt } : {}),
    steps: [...steps, publish],
    approvals: [],
    ...(app.status === "live" ? { result: { ...(card.summary ? { summary: text(card.summary) } : {}), ...(card.url ? { url: card.url } : {}), links, files: [] } } : {}),
    history: [],
    actions: [],
  };
}
