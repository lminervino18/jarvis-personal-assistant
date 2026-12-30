import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { finalTaskStatuses, type Card, type TaskCardAction, type TaskPhase, type TaskTarget } from "@jarvis/contracts";
import { BUILD_CHAT_SOURCE, BUILD_PROJECT, isCommitTitle, MAX_PATCH_BYTES, type PublicationSpool } from "../publisher/spool.js";
import type { DesignReviewQueue } from "../design/review-queue.js";
import { PANEL_VIEW, type SiteRequest } from "../design/site-audit.js";
import type { HostState } from "../integrations/vercel/vercel-client.js";
import { AccessError, type ProductAccess } from "../projects/product-access.js";
import { ShipError, shipKind, type ProjectShipper, type ShipKind } from "../projects/project-shipper.js";
import { OVANTE_SOURCE } from "./external-routes.js";
import { AUDIT_STALE_MS, auditNote, auditVerdict, shotStem } from "./preview-audit.js";
import { previousLive } from "./task-store.js";
import type { Attachment, Publication, PublicationAudit, PublicationStage, Task, TaskKind, TaskPatch, TaskStore } from "./task-store.js";
import type { ProjectInfo, WorkLayout } from "./workspace.js";
import { requestFileName, safeFileName } from "./workspace.js";

export type TaskCard = Extract<Card, { kind: "task" }>;

export interface TaskServiceOptions {
  defaultBudgetUsd: number;
  maxAttachmentBytes: number;
}

export type TaskOutcome = { ok: true; task: Task; message: string } | { ok: false; code: "not_found" | "invalid_input"; message: string };

const RUNNER_STALE_MS = 2 * 60_000;
const PUBLISH_STALE_MS = 2 * 60 * 60_000;
const SHIP_KINDS = { ship_pr: "pr", ship_main: "main", ship_new: "new" } as const;
/** The person the audit enters a product's panel as: it only ever exists in a review version. */
const AUDITOR = { email: "auditoria@ovante.com.ar", name: "Auditoría de Ovante", role: "editor" } as const;

const OPEN_FOR_FEEDBACK = new Set(["awaiting_owner", "ready", "accepted", "failed"]);
/** Blockers the runner can get past by itself once the owner puts the task back in the queue. */
export const RESUMABLE_BLOCKERS: ReadonlySet<string> = new Set(["budget", "usage_limit", "error", "review_limit"]);

/** The chat card for a task, built only from stored state. */
export function taskCard(task: Task, publication?: Publication): TaskCard {
  const review = task.review
    ? { verdict: task.review.verdict, passed: task.review.criteria.filter((c) => c.status === "pass").length, total: task.review.criteria.length }
    : undefined;
  return {
    kind: "task",
    taskId: task.id,
    ref: task.ref,
    title: task.title,
    status: task.status,
    phase: task.phase,
    paused: task.paused,
    iteration: task.iteration,
    ...(task.status === "ready" || task.status === "accepted" ? { summary: task.report?.summary.slice(0, 600) } : {}),
    ...(task.blocker ? { blocker: task.blocker } : {}),
    ...(review ? { review } : {}),
    ...(task.report?.deliverables.length ? { deliverables: task.report.deliverables.slice(0, 20) } : {}),
    costUsd: Math.round(task.costUsd * 100) / 100,
    budgetUsd: task.budgetUsd,
    ...(task.project === BUILD_PROJECT ? { build: true } : {}),
    ...(task.target ? { target: task.target } : {}),
    ...(publication
      ? {
          publication: {
            status: publication.status,
            ...(publication.step ? { step: publication.step } : {}),
            ...(publication.commitSha ? { commit: publication.commitSha } : {}),
            ...(publication.message ? { message: publication.message } : {}),
            ...(publication.url ? { url: publication.url } : {}),
          },
        }
      : {}),
    ...(task.archivedAt ? { archived: true } : {}),
    updatedAt: task.updatedAt,
  };
}

/**
 * Owner-side operations on delegated tasks: creation, feedback, control and card
 * decisions. Used by the chat tools and by card taps; it never runs an agent itself.
 */
export class TaskService {
  constructor(
    private readonly store: TaskStore,
    private readonly layout: WorkLayout,
    private readonly options: TaskServiceOptions,
    private readonly spool?: PublicationSpool,
    private readonly shipper?: ProjectShipper,
    private readonly audits?: Pick<DesignReviewQueue, "enqueueSite" | "outcome" | "discard">,
    private readonly access?: Pick<ProductAccess, "has" | "invite">,
  ) {}

  private readonly entering = new Set<string>();

  /** Whether the agent runner wrote a heartbeat recently, so queued tasks will actually progress. */
  runnerAlive(now: Date): boolean {
    const at = this.store.lastBeat();
    return at !== undefined && now.getTime() - Date.parse(at) < RUNNER_STALE_MS;
  }

  projects(): ProjectInfo[] {
    return this.layout.projects();
  }

  byId(id: string): Task | undefined {
    return this.store.get(id);
  }

  byRef(ref: number): Task | undefined {
    return this.store.getByRef(ref);
  }

  list(filter: "active" | "finished" | "all", limit: number): Task[] {
    return this.store.list(filter, limit);
  }

  events(task: Task, limit = 5) {
    return this.store.events(task.id, limit);
  }

  attachments(task: Task): Attachment[] {
    return this.store.attachments(task.id);
  }

  /** A task the owner asked for is a deliverable unless it changes JARVIS itself or the caller says it is internal. */
  create(input: { title: string; request: string; project?: string; target?: TaskTarget; attachmentIds?: string[]; kind?: TaskKind; source?: string; externalRef?: string }, now: Date): TaskOutcome {
    if (input.project && !this.layout.hasProject(input.project)) {
      return { ok: false, code: "not_found", message: `No existe el proyecto "${input.project}". Usá task_projects para ver los disponibles.` };
    }
    const ids = input.attachmentIds ?? [];
    const unbound = this.store.unboundAttachments(ids);
    if (unbound.length !== ids.length) return { ok: false, code: "invalid_input", message: "Algún adjunto no existe o ya pertenece a otra tarea." };
    const kind = input.kind ?? (input.project === BUILD_PROJECT ? "internal" : "deliverable");
    const task = this.store.create({ ...input, kind, budgetUsd: this.options.defaultBudgetUsd }, now);
    const note = this.runnerAlive(now) ? "" : " El ejecutor de agentes no está activo: va a empezar cuando arranque.";
    return { ok: true, task, message: `Tarea #${task.ref} en cola.${note}` };
  }

  saveAttachment(input: { name: string; mediaType: string; data: Buffer }, now: Date, maxBytes = this.options.maxAttachmentBytes): Attachment | undefined {
    if (input.data.length === 0 || input.data.length > maxBytes) return undefined;
    const attachment = {
      id: randomUUID(),
      name: safeFileName(input.name),
      mediaType: input.mediaType.slice(0, 100),
      size: input.data.length,
      sha256: createHash("sha256").update(input.data).digest("hex"),
    };
    const path = this.layout.inboxPath(attachment.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, input.data, { mode: 0o600 });
    this.store.addAttachment(attachment, now);
    return attachment;
  }

  /** The owner's words for the next iteration; the files that come with them join the task's attachments. */
  feedback(ref: number, message: string, now: Date, attachmentIds: readonly string[] = []): TaskOutcome {
    const task = this.store.getByRef(ref);
    if (!task) return this.notFound(ref);
    if (task.status === "cancelled") return { ok: false, code: "invalid_input", message: `La tarea #${ref} está cancelada.` };
    if (task.status !== "queued" && task.status !== "running" && !OPEN_FOR_FEEDBACK.has(task.status)) return { ok: false, code: "invalid_input", message: "La tarea no acepta cambios ahora." };
    const added = this.store.bindNewAttachments(task.id, attachmentIds).map((attachment) => `- ../request/files/${requestFileName(attachment)}`);
    const pendingFeedback = [...task.pendingFeedback, added.length ? `${message}\n\nArchivos nuevos que acompañan este pedido (reemplazan a los anteriores del mismo nombre):\n${added.join("\n")}` : message];
    if (task.status === "queued" || task.status === "running") {
      this.store.update(task.id, { pendingFeedback }, now);
      this.store.addEvent(task.id, "feedback", "Pedido del dueño agendado para la próxima iteración.", false, now);
      return this.done(task.id, "Lo sumo a la próxima iteración.");
    }
    const phase: TaskPhase = task.phase === "plan" || !task.spec ? "plan" : "execute";
    const patch: TaskPatch = { pendingFeedback, status: "queued", phase, fixRounds: 0, attempts: 0, blocker: null, notBefore: null, finishedAt: null };
    if (!this.store.update(task.id, patch, now, [task.status])) return this.changed(ref);
    this.store.addEvent(task.id, "feedback", "El dueño pidió cambios; vuelve a la cola.", false, now);
    return this.done(task.id, `La tarea #${ref} vuelve a trabajar con tu pedido.`);
  }

  /**
   * The owner's answer, typed in Proyectos, to the question or the confirmation a task waits on. It
   * reaches the agents as his feedback, so the task goes on with his own words.
   */
  answer(taskId: string, text: string, now: Date): TaskOutcome {
    const task = this.store.get(taskId);
    if (!task) return { ok: false, code: "not_found", message: "La tarea no existe." };
    const blocker = task.status === "awaiting_owner" ? task.blocker : undefined;
    if (blocker?.kind !== "question" && blocker?.kind !== "approval") return this.invalid("Esa tarea no espera una respuesta ahora.");
    const words = blocker.kind === "approval" ? `Sobre «${blocker.message}», el dueño respondió: ${text}` : text;
    const outcome = this.feedback(task.ref, words, now);
    return outcome.ok ? { ...outcome, message: "Listo: sigue con tu respuesta." } : outcome;
  }

  control(ref: number, action: "pause" | "resume" | "cancel" | "retry", addBudgetUsd: number | undefined, now: Date): TaskOutcome {
    const task = this.store.getByRef(ref);
    if (!task) return this.notFound(ref);
    return this.apply(task, action, now, addBudgetUsd);
  }

  /** A tap on a task card. Approvals are recorded here, by the owner, never by the model. */
  decide(taskId: string, action: TaskCardAction, approvalId: string | undefined, now: Date): TaskOutcome {
    const task = this.store.get(taskId);
    if (!task) return { ok: false, code: "not_found", message: "La tarea no existe." };
    if (action === "accept") {
      if (!this.store.update(task.id, { status: "accepted", blocker: null, finishedAt: now.toISOString() }, now, ["ready"])) {
        return { ok: false, code: "invalid_input", message: "Solo se acepta una entrega lista para revisar." };
      }
      this.store.addEvent(task.id, "accepted", "El dueño aceptó la entrega.", false, now);
      return this.done(task.id, `Aceptaste la tarea #${task.ref}.`);
    }
    if (action === "approve" || action === "reject") return this.decideApproval(task, action, approvalId, now);
    if (action === "publish") return this.publish(task.id, now);
    if (action === "ship_pr" || action === "ship_main" || action === "ship_new") return this.ship(task, SHIP_KINDS[action], now);
    if (action === "archive") return this.archive(task, now);
    return this.apply(task, action, now);
  }

  /** Removes a task from build mode for good; one still alive is cancelled first. */
  private archive(task: Task, now: Date): TaskOutcome {
    if (task.status === "running") return this.invalid("La tarea está trabajando: cancelala primero y después borrala.");
    if (!finalTaskStatuses.has(task.status)) {
      const cancelled = this.apply(task, "cancel", now);
      if (!cancelled.ok) return cancelled;
    }
    this.store.archive(task.id, now);
    return this.done(task.id, `Borraste la tarea #${task.ref} de la lista.`);
  }

  /** The current card of a task, for refreshing cards stored in the chat history. */
  cardFor(taskId: string): TaskCard | undefined {
    const task = this.store.get(taskId);
    return task ? this.card(task) : undefined;
  }

  publication(task: Task): Publication | undefined {
    return this.store.publication(task.id);
  }

  /** Every publication of a task, oldest first. */
  publications(task: Task): Publication[] {
    return this.store.publications(task.id);
  }

  /**
   * Ships a new project at `stage` because whoever follows it asked: to production once its review
   * version was approved, or again after a publication that failed.
   */
  shipStage(taskId: string, stage: PublicationStage, now: Date): TaskOutcome {
    const task = this.store.get(taskId);
    if (!task) return { ok: false, code: "not_found", message: "La tarea no existe." };
    return this.ship(task, "new", now, stage);
  }

  /**
   * Puts the version that was in production before the current one back at the product's host,
   * without building anything, and records it as one more publication only when the host took it.
   * The repository keeps the newer code, so a later change starts from it.
   */
  async restorePrevious(taskId: string, now: Date): Promise<TaskOutcome> {
    const task = this.store.get(taskId);
    if (!task) return { ok: false, code: "not_found", message: "La tarea no existe." };
    const previous = task.status === "accepted" ? previousLive(this.store.publications(task.id)) : undefined;
    if (!this.shipper || task.target?.kind !== "new" || !previous?.deployment) return this.invalid("No hay una versión anterior publicada a la que volver.");
    const publication = this.store.createPublication(task.id, previous.commitTitle, now, "new", "production");
    if (!publication) return this.invalid("Ya hay una publicación de proyecto en curso; esperá a que termine.");
    try {
      await this.shipper.restore(task.target.name, previous.deployment);
    } catch (error) {
      this.store.discardPublication(publication.id);
      return this.invalid(error instanceof ShipError ? error.message : "No se pudo volver a la versión anterior.");
    }
    const made = { ...(previous.commitSha ? { commitSha: previous.commitSha } : {}), ...(previous.url ? { url: previous.url } : {}), ...(previous.repo ? { repo: previous.repo } : {}), deployment: previous.deployment };
    this.finishPublication(publication, task, { status: "published", kind: "new", step: "done", message: `Volví la tarea #${task.ref} a la versión anterior.`, ...made }, new Date());
    return this.done(task.id, `Volví la tarea #${task.ref} a la versión anterior.`);
  }

  /**
   * Takes a product off the Internet for good and files its task: the site, its hosts, its database and
   * its files are deleted; the repository stays, archived. Asking again goes on from where it stopped.
   */
  async retire(taskId: string, now: Date): Promise<TaskOutcome> {
    const task = this.store.get(taskId);
    if (!task) return { ok: false, code: "not_found", message: "La tarea no existe." };
    if (!this.shipper || task.target?.kind !== "new") return this.invalid("Ese producto no tiene nada publicado para dar de baja.");
    const publications = this.store.publications(task.id);
    if (task.status === "queued" || task.status === "running" || publications.some((publication) => publication.status === "running")) return this.invalid("El producto está trabajando o publicándose: esperá a que termine.");
    try {
      await this.shipper.retire(task.target.name, publications.findLast((publication) => publication.repo)?.repo);
    } catch (error) {
      if (!(error instanceof ShipError)) throw error;
      return this.invalid(error.message);
    }
    this.store.addEvent(task.id, "retired", "El producto se dio de baja: sitio, base de datos y archivos borrados; repositorio archivado.", false, now);
    this.store.archive(task.id, now);
    return this.done(task.id, `Di de baja la tarea #${task.ref}.`);
  }

  /**
   * Stops a published product's site from answering, or lets it answer again. Its database, its files
   * and its review versions stay as they are.
   */
  async suspend(taskId: string, suspended: boolean, now: Date): Promise<TaskOutcome> {
    const task = this.store.get(taskId);
    if (!task) return { ok: false, code: "not_found", message: "La tarea no existe." };
    const live = this.store.publications(task.id).some((publication) => publication.status === "published" && publication.stage === "production");
    if (!this.shipper || task.target?.kind !== "new" || !live) return this.invalid("Solo se suspende un producto que ya está publicado.");
    try {
      await this.shipper.suspend(task.target.name, suspended);
    } catch (error) {
      if (!(error instanceof ShipError)) throw error;
      return this.invalid(error.message);
    }
    this.store.addEvent(task.id, suspended ? "suspended" : "resumed", suspended ? "El sitio del producto quedó suspendido: no responde a las visitas." : "El sitio del producto volvió a responder.", false, now);
    return this.done(task.id, suspended ? `Suspendí el sitio de la tarea #${task.ref}.` : `Reactivé el sitio de la tarea #${task.ref}.`);
  }

  /**
   * Adds a domain the customer owns to a product that is already in production, or reads how it stands,
   * and answers the DNS records its owner still has to create. The product keeps its first host.
   */
  async ownDomain(taskId: string, host: string): Promise<HostState[] | string> {
    const task = this.store.get(taskId);
    const live = task && this.store.publications(task.id).some((publication) => publication.status === "published" && publication.stage === "production");
    if (!this.shipper || task?.target?.kind !== "new" || !live) return "Un dominio propio se suma a un producto ya publicado.";
    try {
      return await this.shipper.ownDomain(task.target.name, host);
    } catch (error) {
      return error instanceof ShipError ? error.message : "No se pudo sumar el dominio.";
    }
  }

  card(task: Task): TaskCard {
    return taskCard(task, this.store.publication(task.id));
  }

  /**
   * The owner's tap on Publish: queues a signed request with the reviewed change for the host
   * publisher, which checks, pushes and deploys it. Only one publication runs at a time.
   */
  publish(taskId: string, now: Date): TaskOutcome {
    const task = this.store.get(taskId);
    if (!task) return { ok: false, code: "not_found", message: "La tarea no existe." };
    if (task.project !== BUILD_PROJECT) return this.invalid("Solo se publican cambios de JARVIS.");
    const retry = task.status === "accepted" && this.store.publication(task.id)?.status === "failed";
    if ((task.status !== "ready" && !retry) || !task.evidence) return this.invalid("Se publica una entrega lista y revisada.");
    if (!this.spool?.available()) return this.invalid("La publicación no está configurada en el servidor.");
    const patch = this.layout.patch(task.id, task.evidence, MAX_PATCH_BYTES);
    if (!patch?.trim()) return this.invalid("No encontré el cambio para publicar, o es demasiado grande.");
    const proposed = task.report?.commitTitle?.trim();
    const commitTitle = proposed && isCommitTitle(proposed) ? proposed : `feat(build): apply build task ${task.ref}`;
    const publication = this.store.createPublication(task.id, commitTitle, now);
    if (!publication) return this.invalid("Ya hay una publicación en curso; esperá a que termine.");
    if (!this.store.update(task.id, { status: "accepted", blocker: null, finishedAt: now.toISOString() }, now, ["ready", "accepted"])) {
      this.store.updatePublication(publication.id, { status: "failed", step: "request", message: "La tarea cambió de estado antes de publicar." }, now);
      return this.changed(task.ref);
    }
    try {
      this.spool.submit({ id: publication.id, taskRef: task.ref, commitTitle, requestedAt: publication.requestedAt }, patch);
    } catch {
      this.store.updatePublication(publication.id, { status: "failed", step: "request", message: "No pude dejarle el pedido al publicador." }, now);
      return this.invalid("No pude dejarle el pedido al publicador.");
    }
    this.store.addEvent(task.id, "publish_requested", "El dueño pidió publicar el cambio.", false, now);
    return this.done(task.id, `Publicando la tarea #${task.ref}: chequeo completo, GitHub y despliegue.`);
  }

  /**
   * The owner's tap on a ship button: the reviewed change goes to GitHub (and Vercel for a new
   * project) in the background; the card follows the publication and the chat hears when it ends.
   */
  private ship(task: Task, kind: ShipKind, now: Date, stage?: PublicationStage): TaskOutcome {
    if (!this.shipper) return this.invalid("La publicación de proyectos no está configurada en el servidor.");
    if (!task.target || (kind === "new") !== (task.target.kind === "new")) return this.invalid("Esta tarea no se publica de esa forma.");
    const last = this.store.publication(task.id);
    const retry = task.status === "accepted" && last?.status === "failed";
    const approved = task.status === "accepted" && stage === "production" && last?.stage === "preview" && last.status === "published";
    if ((task.status !== "ready" && !retry && !approved) || !task.evidence) return this.invalid("Se publica una entrega lista y revisada.");
    const proposed = task.report?.commitTitle?.trim();
    const commitTitle = proposed && isCommitTitle(proposed) ? proposed : `feat: apply task ${task.ref}`;
    const publication = this.store.createPublication(task.id, commitTitle, now, kind, stage);
    if (!publication) return this.invalid("Ya hay una publicación de proyecto en curso; esperá a que termine.");
    if (!this.store.update(task.id, { status: "accepted", blocker: null, finishedAt: now.toISOString() }, now, ["ready", "accepted"])) {
      this.store.updatePublication(publication.id, { status: "failed", step: "request", message: "La tarea cambió de estado antes de publicar." }, now);
      return this.changed(task.ref);
    }
    this.store.addEvent(task.id, "publish_requested", "El dueño pidió publicar el resultado.", false, now);
    void this.runShip(this.store.require(task.id), publication, this.shipper);
    const what = kind === "pr" ? "abriendo el PR" : kind === "main" ? "subiendo el cambio a la rama base" : "creando el repositorio y publicando el sitio";
    return this.done(task.id, `Publicando la tarea #${task.ref}: ${what}.`);
  }

  private async runShip(task: Task, publication: Publication, shipper: ProjectShipper): Promise<void> {
    let step = "github";
    const onStep = (next: string) => {
      step = next;
      this.store.updatePublication(publication.id, { status: "running", step }, new Date());
    };
    const target = task.target;
    const previous = target?.kind === "github" && target.branch ? this.store.lastShipped(target.repo, target.branch) : undefined;
    try {
      const options = { ...(publication.stage ? { stage: publication.stage } : {}), resume: this.store.publications(task.id).length > 1 };
      const result = await shipper.ship(task, publication.kind as ShipKind, publication.commitTitle, onStep, previous, false, options);
      const made = { ...(result.repo ? { repo: result.repo } : {}), ...(result.deployment ? { deployment: result.deployment } : {}) };
      this.finishPublication(publication, task, { status: "published", kind: result.kind, step: "done", commitSha: result.commit, url: result.url, message: result.message, ...made }, new Date());
    } catch (error) {
      const message = error instanceof ShipError ? error.message : "Falló la publicación.";
      this.finishPublication(publication, task, { status: "failed", step: error instanceof ShipError ? error.step : step, message }, new Date());
    }
  }

  /**
   * Publishes what the reviewer approved without waiting for a tap, by the owner's decision: build
   * tasks go to production, new projects get a repository and a site, and repository work goes onto
   * the base branch when the repository's own instructions ask for it, or as a pull request (owner's
   * decision, 2026-12-18). One at a time per family; the rest wait for the next call. A product Ovante
   * ordered gets a review version instead, every time it is reviewed, and reaches production only
   * when Ovante approves it (owner's decision, 2026-12-26).
   */
  autoPublish(now: Date): void {
    for (const task of this.store.readyToPublish([OVANTE_SOURCE])) {
      if (task.project === BUILD_PROJECT) {
        if (this.spool?.available()) this.publish(task.id, now);
        continue;
      }
      if (!task.target || !this.shipper) continue;
      this.ship(task, shipKind(task), now, task.source === OVANTE_SOURCE && task.target.kind === "new" ? "preview" : undefined);
    }
  }

  /**
   * Opens every new review version of a product in a real browser before anyone is asked to approve it:
   * the captures go to the task's folder, and the version goes back to the agents with them and with what
   * was measured, as `auditVerdict` decides. Without a browser the version is left for people as it is.
   */
  auditPreviews(now: Date): void {
    for (const publication of this.store.auditable(OVANTE_SOURCE)) {
      const task = this.store.get(publication.taskId);
      if (!task || !publication.url) continue;
      const audit = publication.audit;
      if (!this.audits) this.store.setAudit(publication.id, { status: "skipped", reason: "Este servidor no tiene navegador para auditar." });
      else if (!audit) this.startAudit(task, publication.id, { url: publication.url, indexable: !(task.target?.kind === "new" && task.target.demo) }, now);
      else if (audit.status === "pending") this.closeAudit(task, publication, audit, now);
    }
  }

  /**
   * Queues the audit of a review version. A product with a panel is first asked for an access link in
   * the name of the audit's own person, an editor that only exists in the review version, so the audit
   * walks the panel too; when the product gives no link, that is what the audit reports.
   */
  private startAudit(task: Task, publicationId: string, site: SiteRequest, now: Date): void {
    const { audits, access } = this;
    if (!audits || this.entering.has(publicationId)) return;
    const queue = (panel?: SiteRequest["panel"]) => this.store.setAudit(publicationId, { status: "pending", review: audits.enqueueSite({ ...site, ...(panel ? { panel } : {}) }, now), at: now.toISOString() });
    if (!access || task.target?.kind !== "new" || !access.has(task.target.name)) return queue();
    this.entering.add(publicationId);
    void access
      .invite(task.target.name, site.url, AUDITOR)
      .then(
        (link) => queue({ access: link, email: AUDITOR.email }),
        (error: unknown) => queue({ problem: `El panel no dio un enlace de acceso${error instanceof AccessError ? `: ${error.message}` : "."}` }),
      )
      .finally(() => this.entering.delete(publicationId));
  }

  /** A capture of the audit of a task's latest audited version, by its file name. */
  auditShot(taskId: string, file: string): Buffer | undefined {
    const audit = this.store.publications(taskId).findLast((publication) => publication.audit?.status === "done")?.audit;
    if (audit?.status !== "done" || !audit.folder || !audit.shots?.some((shot) => shot.file === file)) return undefined;
    const path = join(this.layout.paths(taskId).context, audit.folder, file);
    return existsSync(path) ? readFileSync(path) : undefined;
  }

  private closeAudit(task: Task, publication: Publication, audit: Extract<PublicationAudit, { status: "pending" }>, now: Date): void {
    const outcome = this.audits?.outcome(audit.review);
    const stale = now.getTime() - Date.parse(audit.at) > AUDIT_STALE_MS;
    if (outcome?.status === "pending" && !stale) return;
    this.audits?.discard(audit.review);
    if (outcome?.status !== "done") {
      this.store.setAudit(publication.id, { status: "skipped", reason: outcome?.status === "failed" ? outcome.error : "El navegador no respondió a tiempo." });
      return;
    }
    const versions = this.store.publications(task.id);
    const folder = join("auditoria", String(versions.length));
    const dir = join(this.layout.paths(task.id).context, folder);
    mkdirSync(dir, { recursive: true });
    const shots = outcome.views.flatMap((view) => view.shots.map((shot, index) => ({ file: `${shotStem(view.viewport)}-${index + 1}.png`, view: view.viewport, png: shot.png })));
    for (const shot of shots) writeFileSync(join(dir, shot.file), shot.png);
    const verdict = auditVerdict(outcome.views, versions.filter((other) => other.id !== publication.id).flatMap((other) => other.audit ?? []));
    this.store.setAudit(publication.id, { status: "done", problems: verdict.problems, returned: verdict.back, folder, shots: shots.map(({ file, view }) => ({ file, view })) });
    this.store.addEvent(task.id, "audited", verdict.back ? "La auditoría del sitio lo devolvió a los agentes." : "La auditoría del sitio terminó.", false, now, { problems: verdict.problems.length });
    const panel = outcome.views.some((view) => view.viewport.includes(PANEL_VIEW));
    if (verdict.back) this.feedback(task.ref, auditNote({ url: publication.url ?? "", folder: `../context/${folder}`, verdict, panel }), now);
  }

  /**
   * After a restart: the server ships to GitHub in its own process, so a shipment it had not finished
   * is cut. It ends as failed, saying it may have reached GitHub, so it never blocks the ones after it.
   */
  recoverShipments(now: Date): void {
    for (const publication of this.store.activeShipments()) {
      const message = "El servidor se reinició mientras publicaba: puede que haya llegado a GitHub. Revisalo antes de volver a publicar.";
      this.finishPublication(publication, this.store.get(publication.taskId), { status: "failed", step: publication.step ?? "github", message }, now);
    }
  }

  /** Reads the publisher's results and tells the owner when a publication ends. */
  syncPublications(now: Date): void {
    if (!this.spool) return;
    for (const publication of this.store.activePublications()) {
      const result = this.spool.result(publication.id);
      const task = this.store.get(publication.taskId);
      if (!result) {
        if (now.getTime() - Date.parse(publication.requestedAt) > PUBLISH_STALE_MS) {
          this.finishPublication(publication, task, { status: "failed", step: "publisher", message: "El publicador no respondió en dos horas." }, now);
        }
        continue;
      }
      if (result.status === "running") {
        if (publication.status !== "running" || publication.step !== result.step) this.store.updatePublication(publication.id, { status: "running", step: result.step }, now);
        continue;
      }
      this.finishPublication(publication, task, { status: result.status, step: result.step, commitSha: result.commit, message: result.message }, now);
    }
  }

  private finishPublication(
    publication: Publication,
    task: Task | undefined,
    patch: { status: "published" | "failed"; kind?: ShipKind; step?: string; commitSha?: string; message?: string; url?: string; repo?: string; deployment?: string },
    now: Date,
  ): void {
    if (!this.store.updatePublication(publication.id, patch, now) || !task) return;
    const project = publication.kind !== "jarvis";
    const message =
      patch.status === "published"
        ? project
          ? `${patch.message ?? `La tarea #${task.ref} está publicada.`}${patch.url ? ` ${patch.url}` : ""}`
          : `La tarea #${task.ref} está publicada en producción${patch.commitSha ? ` (commit ${patch.commitSha})` : ""}.${task.evidence?.changedFiles.some((file) => file.startsWith("apps/ios/")) ? " La versión nativa del iPhone aún tiene que llegar por TestFlight." : ""}`
        : `No se pudo publicar la tarea #${task.ref}${patch.message ? `: ${patch.message}` : "."}`;
    this.store.addEvent(task.id, patch.status === "published" ? "published" : "publish_failed", message, task.source !== BUILD_CHAT_SOURCE, now);
    this.store.update(task.id, {}, now);
  }

  private apply(task: Task, action: "pause" | "resume" | "cancel" | "retry", now: Date, addBudgetUsd?: number): TaskOutcome {
    const budget = addBudgetUsd ? { budgetUsd: task.budgetUsd + addBudgetUsd } : {};
    switch (action) {
      case "pause":
        if (!this.store.update(task.id, { paused: true }, now, ["queued", "running"])) return this.invalid("Solo se pausa una tarea en cola o en curso.");
        this.store.addEvent(task.id, "paused", "El dueño pausó la tarea.", false, now);
        return this.done(task.id, `Pausé la tarea #${task.ref}.`);
      case "cancel":
        if (finalTaskStatuses.has(task.status)) return this.invalid("La tarea ya terminó.");
        if (!this.store.update(task.id, { status: "cancelled", blocker: null, finishedAt: now.toISOString() }, now, [task.status])) return this.changed(task.ref);
        this.store.addEvent(task.id, "cancelled", "El dueño canceló la tarea.", false, now);
        return this.done(task.id, `Cancelé la tarea #${task.ref}.`);
      case "resume":
        if (task.paused) {
          this.store.update(task.id, { paused: false, ...budget }, now);
          this.store.addEvent(task.id, "resumed", "El dueño reanudó la tarea.", false, now);
          return this.done(task.id, `Reanudé la tarea #${task.ref}.`);
        }
        if (task.status !== "awaiting_owner" || !task.blocker || !RESUMABLE_BLOCKERS.has(task.blocker.kind)) {
          return this.invalid("No hay nada que reanudar: si espera una respuesta, mandá el pedido o la aprobación.");
        }
        return this.requeue(task, now, budget, task.blocker.kind === "review_limit");
      case "retry":
        if (task.status !== "failed" && task.status !== "awaiting_owner") return this.invalid("Solo se reintenta una tarea fallida o frenada.");
        return this.requeue(task, now, budget, true);
    }
  }

  private requeue(task: Task, now: Date, budget: TaskPatch, resetFixRounds: boolean): TaskOutcome {
    const budgetUsd = budget.budgetUsd ?? task.budgetUsd;
    if (budgetUsd - task.costUsd < 0.05) return this.invalid(`La tarea gastó USD ${task.costUsd.toFixed(2)} de ${task.budgetUsd.toFixed(2)}: hace falta sumar presupuesto.`);
    const patch: TaskPatch = {
      ...budget,
      status: "queued",
      phase: task.phase ?? (task.spec ? "execute" : "plan"),
      attempts: 0,
      notBefore: null,
      blocker: null,
      finishedAt: null,
      ...(resetFixRounds ? { fixRounds: 0 } : {}),
    };
    if (!this.store.update(task.id, patch, now, [task.status])) return this.changed(task.ref);
    this.store.addEvent(task.id, "resumed", "El dueño la volvió a poner en marcha.", false, now);
    return this.done(task.id, `La tarea #${task.ref} vuelve a la cola.`);
  }

  private decideApproval(task: Task, action: "approve" | "reject", approvalId: string | undefined, now: Date): TaskOutcome {
    if (!approvalId || task.blocker?.kind !== "approval" || task.blocker.approvalId !== approvalId) return this.invalid("No hay una aprobación pendiente con ese identificador.");
    const description = this.store.decideApproval(approvalId, task.id, action === "approve" ? "approved" : "rejected", now);
    if (!description) return this.invalid("Esa aprobación ya se decidió.");
    const note =
      action === "approve"
        ? `El dueño aprobó: ${description}. Seguí. Si es una acción fuera de la carpeta (desplegar, enviar, borrar datos), ningún agente tiene credenciales para hacerla: dejá instrucciones exactas para el dueño. Publicar el resultado lo hace JARVIS solo, después de la revisión.`
        : `El dueño rechazó: ${description}. No lo hagas; terminá el trabajo sin esa acción.`;
    const patch: TaskPatch = { pendingFeedback: [...task.pendingFeedback, note], status: "queued", phase: "execute", blocker: null, attempts: 0, notBefore: null };
    if (!this.store.update(task.id, patch, now, ["awaiting_owner"])) return this.changed(task.ref);
    this.store.addEvent(task.id, action === "approve" ? "approved" : "rejected", action === "approve" ? "El dueño aprobó la acción." : "El dueño rechazó la acción.", false, now);
    return this.done(task.id, action === "approve" ? "Aprobación registrada." : "Rechazo registrado.");
  }

  private done(taskId: string, message: string): TaskOutcome {
    return { ok: true, task: this.store.require(taskId), message };
  }

  private invalid(message: string): TaskOutcome {
    return { ok: false, code: "invalid_input", message };
  }

  private changed(ref: number): TaskOutcome {
    return this.invalid(`La tarea #${ref} cambió de estado mientras tanto; consultá su estado y probá de nuevo.`);
  }

  private notFound(ref: number): TaskOutcome {
    return { ok: false, code: "not_found", message: `No existe la tarea #${ref}.` };
  }
}
