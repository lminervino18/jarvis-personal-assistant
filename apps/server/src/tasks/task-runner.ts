import { rmSync } from "node:fs";
import type { TaskBlocker } from "@jarvis/contracts";
import { retryableAgentErrors, type AgentBackend, type AgentRunRequest, type AgentRunResult } from "./agent-backend.js";
import { executorPrompt, plannerContinue, plannerPrompt, reviewerPrompt, reviewFeedback } from "./prompts.js";
import { isResearch, RESEARCH_FIX_ROUNDS } from "./research.js";
import { ExecutionReport, ReviewResult, TaskSpec } from "./schemas.js";
import type { Task, TaskPatch, TaskRun, TaskStore } from "./task-store.js";
import type { TaskPaths, WorkLayout } from "./workspace.js";

export interface TaskRunnerLimits {
  concurrency: number;
  maxFixRounds: number;
  /** Fix rounds up to which the executor resumes its session; later rounds start fresh from the plan and the reviewer's findings. */
  maxResumedFixRounds: number;
  maxAttempts: number;
  leaseMs: number;
  heartbeatMs: number;
  pollMs: number;
  diffChars: number;
}

export const defaultRunnerLimits: TaskRunnerLimits = {
  concurrency: 1,
  maxFixRounds: 2,
  maxResumedFixRounds: 1,
  maxAttempts: 3,
  leaseMs: 120_000,
  heartbeatMs: 15_000,
  pollMs: 3_000,
  diffChars: 12_000,
};

const TRIM_EVERY_MS = 3_600_000;
const TRIM_AFTER_MS = 24 * 3_600_000;
const TRIM_SCAN_LIMIT = 200;

export interface RunnerLogger {
  info(data: object, message?: string): void;
  warn(data: object, message?: string): void;
  error(data: object, message?: string): void;
}

export interface TaskRunnerDeps {
  store: TaskStore;
  layout: WorkLayout;
  backend: AgentBackend;
  limits: TaskRunnerLimits;
  log: RunnerLogger;
  /** Owner's time zone, for the times written in notifications. */
  timezone: string;
  now?: () => Date;
}

const RETRY_BASE_MS = 30_000;
const USAGE_LIMIT_WAIT_MS = 30 * 60_000;
const MIN_QUOTE_CHARS = 12;

const plain = (text: string) => text.toLowerCase().replace(/[«»"“”'‘’]/g, "").replace(/\s+/g, " ").trim();

/**
 * Whether the owner asked to review an action before it happens: the words the agent quotes must be
 * his own, found in his request or his feedback. Only then does a task stop to wait for him.
 */
export function ownerAsked(quote: string | undefined, ownerTexts: string[]): boolean {
  const words = plain(quote ?? "");
  return words.length >= MIN_QUOTE_CHARS && ownerTexts.some((text) => plain(text).includes(words));
}

interface ActiveRun {
  controller: AbortController;
  done: Promise<void>;
}

/**
 * Drives delegated tasks through plan, execute and review. The model does the work inside
 * each phase; this class owns the queue, leases, limits, retries and every state change,
 * so a crash or a usage limit leaves the task resumable from the database.
 */
export class TaskRunner {
  private readonly active = new Map<string, ActiveRun>();
  private timer: NodeJS.Timeout | undefined;
  private stopping = false;
  private lastTrim = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: TaskRunnerDeps) {}

  get activeRuns(): number {
    return this.active.size;
  }

  start(): void {
    this.recoverAfterRestart();
    this.schedule();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    for (const run of this.active.values()) run.controller.abort();
    await Promise.all([...this.active.values()].map((run) => run.done));
  }

  /** Every run left `running` by a previous process is interrupted and its task re-queued. */
  recoverAfterRestart(): void {
    this.recover(new Date(this.now().getTime() + this.deps.limits.leaseMs + 1));
  }

  /** Expires dead leases and starts as many claimable tasks as the concurrency allows. */
  tick(): void {
    const { store, limits } = this.deps;
    store.beat(this.now(), { backend: this.deps.backend.name, active: this.active.size });
    this.recover(this.now());
    this.trimFinished();
    while (!this.stopping && this.active.size < limits.concurrency) {
      const claimed = store.claimNext(this.now(), limits.leaseMs);
      if (!claimed) return;
      const controller = new AbortController();
      const done = this.execute(claimed.task, claimed.run, controller).finally(() => this.active.delete(claimed.run.id));
      this.active.set(claimed.run.id, { controller, done });
    }
  }

  /** Frees the dependencies of tasks finished more than a day ago, at most once an hour, without holding up the tick. */
  private trimFinished(): void {
    const now = this.now().getTime();
    if (now - this.lastTrim < TRIM_EVERY_MS) return;
    this.lastTrim = now;
    const old = this.deps.store.list("finished", TRIM_SCAN_LIMIT).filter((task) => now - Date.parse(task.finishedAt ?? task.updatedAt) >= TRIM_AFTER_MS);
    void (async () => {
      for (const task of old) {
        try {
          if (await this.deps.layout.trimDependencies(task.id)) this.deps.log.info({ task: task.ref }, "freed the dependencies of a finished task");
        } catch (error) {
          this.deps.log.warn({ task: task.ref, err: error instanceof Error ? error.message : "unknown" }, "could not free a finished task's dependencies");
        }
      }
    })();
  }

  /** Runs ticks until nothing is running and nothing is claimable. For tests and one-shot demos. */
  async runUntilIdle(maxRuns = 50): Promise<void> {
    for (let i = 0; i < maxRuns; i++) {
      this.tick();
      if (this.active.size === 0) return;
      await Promise.all([...this.active.values()].map((run) => run.done));
    }
    throw new Error("runner did not become idle");
  }

  private schedule(): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      try {
        this.tick();
      } catch (error) {
        this.deps.log.error({ err: error instanceof Error ? error.message : "unknown" }, "runner tick failed");
      }
      this.schedule();
    }, this.deps.limits.pollMs);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private recover(until: Date): void {
    const { store, limits } = this.deps;
    for (const run of store.expireRuns(until)) {
      const task = store.get(run.taskId);
      if (task?.status !== "running") continue;
      const attempts = task.attempts + 1;
      if (attempts >= limits.maxAttempts) {
        this.fail(task, run, `Se interrumpió ${attempts} veces seguidas durante la fase ${run.phase}.`);
        continue;
      }
      store.update(task.id, { status: "queued", attempts }, this.now(), ["running"]);
      store.addEvent(task.id, "interrupted", `La fase ${run.phase} se interrumpió y se reintenta.`, false, this.now(), { run: run.id });
    }
  }

  private async execute(task: Task, run: TaskRun, controller: AbortController): Promise<void> {
    const { store, limits, log } = this.deps;
    const heartbeat = setInterval(() => {
      const current = store.get(task.id);
      if (!store.renewLease(run.id, this.now(), limits.leaseMs) || current?.status !== "running" || current.paused) controller.abort();
    }, limits.heartbeatMs);
    try {
      const paths = await this.deps.layout.prepare(task, store.attachments(task.id));
      store.addEvent(task.id, "phase_started", `Empezó la fase ${run.phase}.`, false, this.now(), { run: run.id });
      if (run.phase === "plan") await this.plan(task, run, paths, controller.signal);
      else if (run.phase === "execute") await this.executePhase(task, run, paths, controller.signal);
      else await this.review(task, run, paths, controller.signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown";
      log.error({ taskId: task.id, phase: run.phase, err: message.slice(0, 200) }, "task phase crashed");
      store.finishRun(run, { status: "failed", models: [], costUsd: 0, turns: 0, errorCode: "internal", errorMessage: message }, this.now());
      this.handleFailure(task, run, { costUsd: 0, turns: 0, models: [], error: { code: "internal", message } });
    } finally {
      clearInterval(heartbeat);
      store.finishRun(run, { status: "interrupted", models: [], costUsd: 0, turns: 0, errorCode: "skipped" }, this.now());
    }
  }

  /**
   * Runs one agent session, with no spending cap and no plan reserve: by the owner's decision
   * (2026-11-28) agents only stop when Claude itself has no quota left. Always closes the run
   * with whatever cost is known.
   */
  private async runAgent(task: Task, run: TaskRun, request: AgentRunRequest): Promise<AgentRunResult> {
    const result = await this.deps.backend.run(request);
    this.deps.store.finishRun(
      run,
      {
        status: result.error ? (result.error.code === "cancelled" ? "interrupted" : "failed") : "succeeded",
        sessionId: result.sessionId,
        models: result.models,
        costUsd: result.costUsd,
        turns: result.turns,
        planUtilization: result.plan?.utilization,
        errorCode: result.error?.code,
        errorMessage: result.error?.message,
      },
      this.now(),
    );
    return result;
  }

  private clock(date: Date): string {
    const { timezone } = this.deps;
    const time = date.toLocaleTimeString("es-AR", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const day = date.toLocaleDateString("es-AR", { timeZone: timezone, weekday: "long" });
    return `${time} del ${day}`;
  }

  private dirs(paths: TaskPaths, cwd = paths.work) {
    return { cwd, readable: [paths.request, paths.context], forbiddenRoot: this.deps.layout.root };
  }

  private async plan(task: Task, run: TaskRun, paths: TaskPaths, signal: AbortSignal): Promise<void> {
    const answers = task.pendingFeedback.length ? `\n\nRespuestas y aclaraciones del dueño:\n${task.pendingFeedback.map((line) => `- ${line}`).join("\n")}` : "";
    const resumeSessionId = task.plannerSessionId ?? undefined;
    const result = await this.runAgent(task, run, {
      role: "planner",
      taskId: task.id,
      ...(isResearch(task) ? { research: true } : {}),
      prompt: resumeSessionId ? answers.trimStart() || plannerContinue : plannerPrompt(task) + answers,
      dirs: this.dirs(paths),
      outputSchema: TaskSpec,
      resumeSessionId,
      signal,
    });
    const spec = result.error ? undefined : TaskSpec.safeParse(result.output);
    if (!spec?.success) return this.handleFailure(task, run, this.invalid(result));

    const research = isResearch(task);
    const questions = research ? [] : spec.data.blockingQuestions;
    const planned: TaskPatch = { spec: research ? { ...spec.data, blockingQuestions: [] } : spec.data, plannerSessionId: result.sessionId ?? null };
    if (questions.length > 0) {
      this.block(task, run, planned, { kind: "question", message: questions.join("\n") }, "necesita una respuesta tuya", { spec: spec.data });
      return;
    }
    this.advance(task, run, { ...planned, phase: "execute" }, "planned", "Plan listo con criterios de aceptación.", { spec: spec.data });
  }

  private async executePhase(task: Task, run: TaskRun, paths: TaskPaths, signal: AbortSignal): Promise<void> {
    const { store, layout } = this.deps;
    if (!task.spec) return this.advance(task, run, { phase: "plan" }, "replan", "Falta el plan; se vuelve a planificar.");
    const consumed = task.pendingFeedback.length;
    const guidance = [
      ...(task.review?.verdict === "changes" ? reviewFeedback(task.review) : []),
      ...task.pendingFeedback.map((line) => `Dueño: ${line}`),
    ];
    const result = await this.runAgent(task, run, {
      role: "executor",
      taskId: task.id,
      ...(isResearch(task) ? { research: true } : {}),
      prompt: executorPrompt(task, task.spec, guidance, this.deps.backend.runsCommands),
      dirs: this.dirs(paths),
      outputSchema: ExecutionReport,
      resumeSessionId: task.executorSessionId ?? undefined,
      signal,
    });
    const report = result.error ? undefined : ExecutionReport.safeParse(result.output);
    if (!report?.success) return this.handleFailure(task, run, this.invalid(result));

    const iteration = task.iteration + 1;
    const evidence = await layout.snapshot(task.id, iteration);
    const current = store.require(task.id);
    const patch: TaskPatch = {
      report: report.data,
      evidence,
      iteration,
      executorSessionId: result.sessionId ?? null,
      pendingFeedback: current.pendingFeedback.slice(consumed),
      ownerNotes: [...current.ownerNotes, ...task.pendingFeedback],
    };
    const owned = [task.request, ...current.ownerNotes, ...task.pendingFeedback];
    const approval = report.data.approvalsNeeded.find((item) => ownerAsked(item.ownerAsked, owned));
    for (const item of report.data.approvalsNeeded.filter((other) => other !== approval)) {
      store.addEvent(task.id, "external_action", `Sin frenar la tarea, porque no pediste revisarlo: ${item.description}`, false, this.now(), { run: run.id, kind: item.kind });
    }
    if (approval) {
      const approvalId = store.createApproval(task.id, approval.kind, approval.description, this.now());
      this.block(task, run, { ...patch, phase: "execute" }, { kind: "approval", message: `${approval.description} (lo pediste revisar: «${approval.ownerAsked}»)`, approvalId }, "necesita tu aprobación");
      return;
    }
    if (report.data.status === "blocked" && !isResearch(task)) {
      const message = report.data.questions.join("\n") || report.data.summary;
      this.block(task, run, { ...patch, phase: "execute" }, { kind: "question", message }, "necesita una respuesta tuya");
      return;
    }
    this.advance(task, run, { ...patch, phase: "review" }, "executed", `Iteración ${iteration} terminada; pasa a revisión.`);
  }

  private async review(task: Task, run: TaskRun, paths: TaskPaths, signal: AbortSignal): Promise<void> {
    const { layout, store, limits } = this.deps;
    if (!task.spec || !task.report || !task.evidence) return this.advance(task, run, { phase: "execute" }, "reexecute", "Falta el informe; se vuelve a ejecutar.");
    const reviewDir = await layout.reviewCopy(task.id, task.iteration);
    try {
      const result = await this.runAgent(task, run, {
        role: "reviewer",
        taskId: task.id,
        ...(isResearch(task) ? { research: true } : {}),
        prompt: reviewerPrompt(task, task.spec, task.report, task.evidence, layout.reviewDiff(task.id, task.evidence, limits.diffChars), this.deps.backend.runsCommands),
        dirs: this.dirs(paths, reviewDir),
        outputSchema: ReviewResult,
        signal,
      });
      const review = result.error ? undefined : ReviewResult.safeParse(result.output);
      if (!review?.success) return this.handleFailure(task, run, this.invalid(result));
      await layout.markReviewed(task.id);

      const verdict = review.data;
      const current = store.require(task.id);
      if (verdict.verdict === "approve" && current.pendingFeedback.length > 0) {
        this.advance(task, run, { review: verdict, phase: "execute", fixRounds: 0 }, "reviewed", "Revisión aprobada, pero hay pedidos nuevos del dueño.");
      } else if (verdict.verdict === "approve") {
        this.settle(task, run, { review: verdict, phase: null, status: "ready", blocker: null }, "ready", `La tarea #${task.ref} está lista para revisar.`);
      } else if (isResearch(task) && task.fixRounds >= RESEARCH_FIX_ROUNDS) {
        this.settle(task, run, { review: verdict, phase: null, status: "ready", blocker: null }, "ready", `La tarea #${task.ref} está lista para revisar.`);
      } else if (verdict.verdict === "blocked" && !isResearch(task)) {
        this.block(task, run, { review: verdict, phase: "execute" }, { kind: "question", message: verdict.summary }, "necesita una respuesta tuya");
      } else if (task.fixRounds < (isResearch(task) ? RESEARCH_FIX_ROUNDS : limits.maxFixRounds)) {
        const fixRounds = task.fixRounds + 1;
        const fresh = fixRounds > limits.maxResumedFixRounds ? { executorSessionId: null } : {};
        this.advance(task, run, { review: verdict, phase: "execute", fixRounds, ...fresh }, "changes_requested", "El revisor pidió cambios; se corrige.");
      } else {
        const message = `No pasó la revisión después de ${task.fixRounds} correcciones. ${verdict.summary}`;
        this.block(task, run, { review: verdict, phase: "execute" }, { kind: "review_limit", message }, "no pasó la revisión");
      }
    } finally {
      rmSync(reviewDir, { recursive: true, force: true });
    }
  }

  private invalid(result: AgentRunResult): AgentRunResult {
    return result.error ? result : { ...result, error: { code: "invalid_output", message: "El informe no respeta el formato esperado" } };
  }

  private advance(task: Task, run: TaskRun, patch: TaskPatch, kind: string, message: string, data?: object): void {
    const { store } = this.deps;
    if (store.update(task.id, { ...patch, status: "queued", attempts: 0, notBefore: null, blocker: null }, this.now(), ["running"])) {
      store.addEvent(task.id, kind, message, false, this.now(), { run: run.id, ...data });
    }
  }

  private block(task: Task, run: TaskRun, patch: TaskPatch, blocker: TaskBlocker, what: string, data?: object): void {
    this.settle(task, run, { ...patch, status: "awaiting_owner", blocker }, blocker.kind, `La tarea #${task.ref} ${what}.`, data);
  }

  private settle(task: Task, run: TaskRun, patch: TaskPatch, kind: string, message: string, data?: object): void {
    const { store } = this.deps;
    if (store.update(task.id, { ...patch, attempts: 0, notBefore: null }, this.now(), ["running"])) {
      store.addEvent(task.id, kind, message, true, this.now(), { run: run.id, ...data });
    }
  }

  private fail(task: Task, run: TaskRun, message: string): void {
    const { store } = this.deps;
    const patch: TaskPatch = { status: "failed", blocker: { kind: "error", message }, finishedAt: this.now().toISOString() };
    if (store.update(task.id, patch, this.now(), ["running", "queued"])) {
      store.addEvent(task.id, "failed", `La tarea #${task.ref} falló.`, true, this.now(), { run: run.id, message });
    }
  }

  private sessionPatch(run: TaskRun, result: AgentRunResult): TaskPatch {
    const session = result.error?.code === "resume_failed" ? null : (result.sessionId ?? undefined);
    if (run.phase === "plan") return { plannerSessionId: session };
    if (run.phase === "execute") return { executorSessionId: session };
    return {};
  }

  private handleFailure(task: Task, run: TaskRun, result: AgentRunResult): void {
    const { store, limits, log } = this.deps;
    const error = result.error ?? { code: "internal" as const, message: "unknown" };
    log.warn({ taskId: task.id, phase: run.phase, code: error.code }, "task phase failed");
    const current = store.get(task.id);
    if (!current || current.status !== "running") return;

    const session = this.sessionPatch(run, result);
    if (error.code === "cancelled") {
      store.update(task.id, { status: "queued", ...session }, this.now(), ["running"]);
      store.addEvent(task.id, "paused", `La fase ${run.phase} se detuvo.`, false, this.now(), { run: run.id });
      return;
    }
    if (error.code === "usage_limit") {
      const notBefore = new Date(this.now().getTime() + (error.retryAfterMs ?? USAGE_LIMIT_WAIT_MS));
      store.update(task.id, { status: "queued", notBefore: notBefore.toISOString(), ...session }, this.now(), ["running"]);
      store.addEvent(task.id, "usage_limit", `Se agotó el uso del plan; la tarea sigue sola a las ${this.clock(notBefore)}.`, false, this.now(), { run: run.id });
      return;
    }
    const attempts = current.attempts + 1;
    if (retryableAgentErrors.has(error.code) || error.code === "invalid_output") {
      if (attempts >= limits.maxAttempts) return this.fail(current, run, `${error.code}: ${error.message}`);
      const notBefore = new Date(this.now().getTime() + RETRY_BASE_MS * 2 ** (attempts - 1)).toISOString();
      const patch: TaskPatch = { status: "queued", attempts, notBefore, ...session };
      store.update(task.id, patch, this.now(), ["running"]);
      store.addEvent(task.id, "retry", `Falló la fase ${run.phase} (${error.code}); reintento ${attempts}.`, false, this.now(), { run: run.id });
      return;
    }
    const messages: Record<string, string> = {
      max_turns: "El agente agotó los turnos permitidos sin terminar.",
      auth: "Las credenciales de Claude para los agentes no son válidas.",
      model_policy: error.message,
    };
    this.block(task, run, {}, { kind: "error", message: messages[error.code] ?? error.message }, "se frenó por un error");
  }
}
