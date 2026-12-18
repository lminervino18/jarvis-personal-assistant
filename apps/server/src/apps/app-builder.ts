import { constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createSdkMcpServer, query, tool, type Options, type Query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { allowEverything, describeTool } from "../build-chat/build-session.js";
import { accountEnv, ORIGINAL_ACCOUNT, sessionIn, tagSession, type ClaudeAccounts } from "../runtime/claude-accounts.js";
import { enabledProviders, sessionOwner, type ProviderId, type ProviderSettings } from "../runtime/provider-router.js";
import { providerFailoverErrors, type AgentBackend, type AgentErrorCode, type AgentRunResult } from "../tasks/agent-backend.js";
import type { AgentProviderHealth } from "../tasks/provider-health.js";
import { claudeLoginRefusal, ClaudeLoginError, claudeProviderInterruption, isClaudeQuotaError } from "../tasks/provider-interruption.js";
import { APP_REVIEWER_PROMPT, appBuilderPrompt } from "./app-prompt.js";
import type { App, AppStep, AppStore } from "./app-store.js";

const TICK_MS = 3_000;
const USAGE_WAIT_MS = 30 * 60_000;
const CRASH_RETRY_MS = 60_000;
const NON_QUOTA_RETRY_MS = 10 * 60_000;
const LOGIN_RETRY_MS = 5 * 60_000;
const MAX_CRASHES = 3;
const MAX_APP_BYTES = 1024 * 1024 * 1024;
const MAX_WALK_ENTRIES = 200_000;

export interface AppBuilderDeps {
  store: AppStore;
  /** The work volume: each app builds in `<workDir>/apps/<id>`. */
  workDir: string;
  model: string;
  reviewerModel: string;
  env: Record<string, string>;
  /** The owner's Claude accounts; without them Claude always signs in with `env`. */
  accounts?: ClaudeAccounts;
  log: { info(data: object, message?: string): void; warn(data: object, message?: string): void };
  now?: () => Date;
  queryFn?: typeof query;
  backends?: Partial<Record<Exclude<ProviderId, "claude">, AgentBackend>>;
  providerSettings?: () => ProviderSettings;
  /** The runner's provider circuits, shared with tasks and Construir. */
  health?: AgentProviderHealth;
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const CodexAppOutput = z.object({ resumen: z.string().min(1).max(1500), links: z.array(z.object({ label: z.string().min(1).max(40), path: z.string().max(200) })).max(20).optional() });
const CodexReviewOutput = z.object({ approved: z.boolean(), problems: z.array(z.string().max(500)).max(20) });

/** Problems that keep an app from running under the production contract, or none. */
export function contractProblems(appDir: string): string[] {
  if (!existsSync(join(appDir, "server.mjs"))) return ["falta app/server.mjs"];
  const problems: string[] = [];
  let bytes = 0;
  let entries = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (++entries > MAX_WALK_ENTRIES) return;
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        bytes += lstatSync(path).size;
        if (entry.name.endsWith(".node") && problems.length < 3) problems.push(`tiene un módulo nativo (${path.slice(appDir.length + 1)}): usá una alternativa en JavaScript puro`);
      }
    }
  };
  walk(appDir);
  if (entries > MAX_WALK_ENTRIES) problems.push("tiene demasiados archivos (más de 200.000)");
  if (bytes > MAX_APP_BYTES) problems.push("pesa más de 1 GB");
  return problems;
}

/**
 * Builds the apps the owner asks for, one at a time. Claude Code keeps its existing session
 * and publication tools; Codex uses the scoped agent backend, an independent reviewer and the
 * same publication contract. It never touches Docker or the personal database.
 */
export class AppBuilder {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stream: Query | undefined;
  private current: number | undefined;
  private codexAbort: AbortController | undefined;
  private crashes = new Map<number, number>();
  /** The Claude account of the running build, whose folder holds its session. */
  private account = ORIGINAL_ACCOUNT;

  constructor(private readonly deps: AppBuilderDeps) {}

  start(): void {
    mkdirSync(this.deps.workDir, { recursive: true });
    for (const entry of readdirSync(this.deps.workDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^app-review-[A-Za-z0-9_-]+$/.test(entry.name)) continue;
      try { rmSync(join(this.deps.workDir, entry.name), { recursive: true, force: true }); }
      catch { this.deps.log.warn({ name: entry.name }, "could not clean interrupted app review"); }
    }
    const requeued = this.deps.store.requeueInterrupted(this.now());
    if (requeued > 0) this.deps.log.info({ requeued }, "apps requeued after a restart");
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.codexAbort?.abort();
    await this.stream?.interrupt().catch(() => undefined);
    await this.running;
  }

  tick(): Promise<void> | undefined {
    if (this.running) {
      const app = this.current ? this.deps.store.get(this.current) : undefined;
      if (!app || app.status !== "building") {
        this.codexAbort?.abort();
        void this.stream?.interrupt().catch(() => undefined);
      }
      return this.running;
    }
    const app = this.deps.store.claim(this.now());
    if (!app) return undefined;
    this.current = app.id;
    this.running = this.build(app).finally(() => {
      this.running = undefined;
      this.current = undefined;
    });
    return this.running;
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  private folder(app: App): string {
    return join(this.deps.workDir, "apps", String(app.id));
  }

  private externalBackend(id: Exclude<ProviderId, "claude">): AgentBackend | undefined {
    return this.deps.backends?.[id];
  }

  /** The enabled providers that can run here; `retryAt` is when the first skipped one may be tried again. */
  private providerPlan(): { plan: ProviderId[]; retryAt?: number } {
    const enabled: ProviderId[] = this.deps.providerSettings ? enabledProviders(this.deps.providerSettings(), (id) => id === "claude" || !!this.externalBackend(id), "creation") : ["claude"];
    const health = this.deps.health;
    if (!health) return { plan: enabled };
    const plan = enabled.filter((id) => health.usable(id));
    return plan.length ? { plan } : { plan, retryAt: health.nextRetryAt(enabled) };
  }

  private record(id: ProviderId, failure?: { code: AgentErrorCode; retryAfterMs?: number }): void {
    if (!failure) this.deps.health?.succeeded(id);
    else if (providerFailoverErrors.has(failure.code)) this.deps.health?.failed(id, failure.code, failure.retryAfterMs);
  }

  private async build(app: App): Promise<void> {
    const { store, log } = this.deps;
    mkdirSync(join(this.folder(app), "app"), { recursive: true });
    mkdirSync(join(this.folder(app), "input"), { recursive: true });
    const first = app.version === 0;
    const prompt = first
      ? `Lorenzo pide esta app:\n\n${app.working ?? app.request}\n\nInspeccioná app/ antes de escribir: podría haber trabajo parcial de una sesión anterior.`
      : `Lorenzo pide estos cambios a la app que ya publicaste:\n\n${app.working}\n\nRetomá desde el código que está en app/ y volvé a publicar.`;
    const { plan, retryAt } = this.providerPlan();
    if (!plan.length) {
      this.defer(app.id, retryAt ? retryAt - this.now().getTime() : CRASH_RETRY_MS);
      return;
    }
    let claudeLimitedUntil: number | undefined;
    let nextRetryAfterMs: number | undefined;
    const queue = [...plan];
    let otherTried = false;
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const hasNext = queue.length > 0;
      if (id === "claude") {
        const account = this.deps.accounts?.pick()?.id ?? ORIGINAL_ACCOUNT;
        this.account = account;
        let limitedUntil: number | undefined;
        let lastText = "";
        try {
          const stored = store.require(app.id).sessionId;
          const stream = (this.deps.queryFn ?? query)({ prompt, options: this.options(app, sessionOwner(stored) === "claude" ? sessionIn(account, stored) : undefined) });
          this.stream = stream;
          for await (const message of stream) {
            const result = this.absorb(app, message);
            limitedUntil = result.limitedUntil ?? limitedUntil;
            if (result.text) lastText = result.text;
          }
          this.crashes.delete(app.id);
        } catch (error) {
          if (claudeProviderInterruption(error)) {
            const quota = isClaudeQuotaError(error);
            const login = error instanceof ClaudeLoginError;
            if (quota) claudeLimitedUntil = claudeLimitedUntil ?? this.now().getTime() + USAGE_WAIT_MS;
            this.record("claude", { code: quota ? "usage_limit" : login ? "auth" : "unavailable", ...(quota ? { retryAfterMs: claudeLimitedUntil! - this.now().getTime() } : {}) });
            log.warn({ app: app.id, err: (error instanceof Error ? error.message : String(error)).slice(0, 200), quota, hasNext }, "Claude app session interrupted");
            if ((quota || login) && this.deps.accounts?.rest(account, quota ? "quota" : "login", quota ? claudeLimitedUntil! - this.now().getTime() : undefined)) {
              queue.unshift("claude");
              continue;
            }
            if (hasNext || otherTried) continue;
            if (quota) break;
            if (error instanceof ClaudeLoginError) {
              this.defer(app.id, LOGIN_RETRY_MS);
              return;
            }
          }
          this.crashed(app, error);
          return;
        } finally {
          this.stream = undefined;
        }
        const after = store.require(app.id);
        if (!limitedUntil) this.record("claude");
        if (after.status !== "building") return;
        if (limitedUntil) {
          claudeLimitedUntil = limitedUntil;
          this.record("claude", { code: "usage_limit", retryAfterMs: limitedUntil - this.now().getTime() });
          if (this.deps.accounts?.rest(account, "quota", limitedUntil - this.now().getTime())) {
            queue.unshift("claude");
            continue;
          }
          if (hasNext) continue;
          break;
        }
        log.warn({ app: app.id }, "app session ended without publishing");
        store.update(app.id, { status: "failed", working: undefined, activity: undefined, error: (lastText || "terminó sin publicar la app").slice(0, 800) }, this.now());
        return;
      }
      const backend = this.externalBackend(id);
      if (!backend) continue;
      otherTried = true;
      const outcome = await this.tryExternalBackend(id, backend, app, prompt);
      this.record(id, outcome.failure);
      if (outcome.published || store.require(app.id).status !== "building") return;
      // Providers have independent quota windows. Retry when the first one can
      // recover, not when the last provider in the fallback order recovers.
      // A provider that failed for a non-quota reason can be retried before
      // another provider's distant quota reset. Never let the latter park a
      // repairable app for days.
      nextRetryAfterMs = Math.min(nextRetryAfterMs ?? Infinity, outcome.failure?.retryAfterMs ?? NON_QUOTA_RETRY_MS);
    }
    const recoverAt = this.providerPlan().retryAt;
    if (claudeLimitedUntil && plan.length === 1) {
      const current = store.require(app.id);
      const at = new Date(Math.max(recoverAt ?? claudeLimitedUntil, this.now().getTime() + 60_000));
      store.update(app.id, { status: "queued", pending: [current.working, current.pending].filter(Boolean).join("\n\n"), working: undefined, resumeAt: at.toISOString(), activity: "Esperando que se renueve el plan" }, this.now());
      return;
    }
    this.defer(app.id, recoverAt ? recoverAt - this.now().getTime() : nextRetryAfterMs ?? CRASH_RETRY_MS);
  }

  /** Preserve the claimed instruction and workspace when no model can finish the build. */
  private defer(id: number, waitMs: number): void {
    const current = this.deps.store.require(id);
    if (current.status !== "building") return;
    const at = new Date(this.now().getTime() + Math.max(60_000, waitMs));
    this.deps.store.update(id, { status: "queued", pending: [current.working, current.pending].filter(Boolean).join("\n\n"), working: undefined, resumeAt: at.toISOString(), activity: "Esperando disponibilidad de IA" }, this.now());
  }

  /** One scoped executor and an independent reviewer in a disposable copy of the app workspace. */
  private async tryExternalBackend(provider: Exclude<ProviderId, "claude">, backend: AgentBackend, app: App, prompt: string): Promise<{ published: boolean; failure?: { code: AgentErrorCode; retryAfterMs?: number } }> {
    const controller = new AbortController();
    this.codexAbort = controller;
    const folder = this.folder(app);
    const dirs = { cwd: folder, readable: [], forbiddenRoot: join(this.deps.workDir, "apps") };
    const progress = (phase: "build" | "review" | "publish") => {
      // Preserve a detailed Claude checklist when a partially completed build changes model.
      const steps = this.deps.store.require(app.id).steps;
      if (steps.length && steps[0]?.content !== "Construir y probar la app") return;
      this.setSteps(app.id, [
        { content: "Construir y probar la app", status: phase === "build" ? "in_progress" : "completed" },
        { content: "Revisión independiente", status: phase === "build" ? "pending" : phase === "review" ? "in_progress" : "completed" },
        { content: "Publicar la app", status: phase === "publish" ? "in_progress" : "pending" },
      ]);
    };
    let feedback = "";
    let sessionId: string | undefined;
    try {
      for (let round = 0; round < 3; round++) {
        if (this.deps.store.require(app.id).status !== "building") return { published: false };
        progress("build");
        this.deps.store.update(app.id, { activity: round ? "Corrigiendo la revisión…" : "Construyendo la app…" }, this.now());
        const run = await backend.run({ role: "executor", taskId: `app-${app.id}`, prompt: `${appBuilderPrompt(app, provider)}\n\n${prompt}\n\n${feedback}Usá las herramientas autorizadas para inspeccionar, modificar y probar app/.`, dirs, outputSchema: CodexAppOutput, ...(sessionId ? { resumeSessionId: sessionId } : {}), signal: controller.signal });
        if (run.error) {
          this.deps.log.warn({ app: app.id, provider, code: run.error.code, message: run.error.message.slice(0, 240) }, "External app build did not finish");
          return { published: false, failure: { code: run.error.code, ...(run.error.retryAfterMs ? { retryAfterMs: run.error.retryAfterMs } : {}) } };
        }
        if (controller.signal.aborted || this.deps.store.require(app.id).status !== "building") return { published: false };
        sessionId = run.sessionId;
        const output = CodexAppOutput.parse(run.output);
        progress("review");
        this.deps.store.update(app.id, { activity: "Revisando la app…" }, this.now());
        // The reviewer may execute tests, so it must never share a writable tree with the
        // executor or silently modify what JARVIS is about to publish.
        const reviewRoot = mkdtempSync(join(this.deps.workDir, "app-review-"));
        let reviewed: AgentRunResult;
        try {
          const reviewFolder = join(reviewRoot, "workspace");
          cpSync(folder, reviewFolder, { recursive: true, mode: constants.COPYFILE_FICLONE });
          reviewed = await backend.run({ role: "reviewer", taskId: `app-${app.id}-review-${round}`, prompt: `${APP_REVIEWER_PROMPT}\n\nPedido original: ${app.request}\nCambios actuales: ${app.working ?? ""}\nDevolvé JSON con approved y problems.`, dirs: { ...dirs, cwd: reviewFolder }, outputSchema: CodexReviewOutput, signal: controller.signal });
        } finally {
          rmSync(reviewRoot, { recursive: true, force: true });
        }
        if (reviewed.error) {
          this.deps.log.warn({ app: app.id, provider, code: reviewed.error.code, message: reviewed.error.message.slice(0, 240) }, "External app review did not finish");
          return { published: false, failure: { code: reviewed.error.code, ...(reviewed.error.retryAfterMs ? { retryAfterMs: reviewed.error.retryAfterMs } : {}) } };
        }
        if (controller.signal.aborted || this.deps.store.require(app.id).status !== "building") return { published: false };
        const review = CodexReviewOutput.parse(reviewed.output);
        const contract = contractProblems(join(folder, "app"));
        if (review.approved && review.problems.length === 0 && contract.length === 0) {
          progress("publish");
          const answer = this.publish(app.id, output);
          if (answer.startsWith("Listo:")) this.deps.store.update(app.id, { sessionId: undefined }, this.now());
          if (answer.startsWith("Listo:") && this.deps.store.require(app.id).steps[0]?.content === "Construir y probar la app") {
            this.deps.store.update(app.id, { steps: this.deps.store.require(app.id).steps.map((step) => ({ ...step, status: "completed" })) }, this.now());
          }
          return { published: answer.startsWith("Listo:") };
        }
        feedback = `El revisor encontró estos problemas: ${[...review.problems, ...contract].join("; ").slice(0, 3_000)}. Corregilos, volvé a probar y no repitas trabajo ya verificado.\n\n`;
      }
      return { published: false };
    } catch (error) {
      this.deps.log.warn({ app: app.id, provider, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "External app build failed");
      return { published: false };
    } finally {
      if (this.codexAbort === controller) this.codexAbort = undefined;
    }
  }

  private crashed(app: App, error: unknown): void {
    const { store, log } = this.deps;
    const detail = error instanceof Error ? error.message : String(error);
    log.warn({ app: app.id, err: detail.slice(0, 300) }, "app session failed");
    const current = store.require(app.id);
    if (current.status !== "building") return;
    const crashes = (this.crashes.get(app.id) ?? 0) + 1;
    this.crashes.set(app.id, crashes);
    const resume = /no conversation found/i.test(detail) ? { sessionId: undefined } : {};
    if (crashes > MAX_CRASHES) {
      this.crashes.delete(app.id);
      store.update(app.id, { ...resume, status: "failed", working: undefined, activity: undefined, error: "Se me cortó la sesión varias veces seguidas." }, this.now());
      return;
    }
    const at = new Date(this.now().getTime() + CRASH_RETRY_MS).toISOString();
    store.update(app.id, { ...resume, status: "queued", pending: [current.working, current.pending].filter(Boolean).join("\n\n"), working: undefined, resumeAt: at, activity: "Reintentando…" }, this.now());
  }

  private absorb(app: App, message: SDKMessage): { limitedUntil?: number; text?: string } {
    const { store } = this.deps;
    const refusal = claudeLoginRefusal(message);
    if (refusal) throw refusal;
    if (message.type === "system" && message.subtype === "init") {
      store.update(app.id, { sessionId: tagSession(this.account, message.session_id) }, this.now());
      return {};
    }
    if (message.type === "rate_limit_event") {
      const info = message.rate_limit_info;
      return info.status === "rejected" ? { limitedUntil: info.resetsAt ? info.resetsAt * 1000 : this.now().getTime() + USAGE_WAIT_MS } : {};
    }
    if (message.type === "result" && message.subtype !== "success") {
      return isClaudeQuotaError(message.errors.join("; ")) ? { limitedUntil: this.now().getTime() + USAGE_WAIT_MS } : {};
    }
    if (message.type !== "assistant" || message.parent_tool_use_id) return {};
    if (message.error === "rate_limit" || message.error === "billing_error") return { limitedUntil: this.now().getTime() + USAGE_WAIT_MS };
    let said: string | undefined;
    for (const block of message.message.content) {
      if (block.type === "text" && block.text.trim()) {
        if (isClaudeQuotaError(block.text)) return { limitedUntil: this.now().getTime() + USAGE_WAIT_MS };
        said = block.text.trim();
      }
      if (block.type === "tool_use" && block.name !== "mcp__jarvis__pasos") store.update(app.id, { activity: describeTool(block.name, (block.input ?? {}) as Record<string, unknown>) }, this.now());
    }
    return said ? { text: said } : {};
  }

  private options(app: App, resume: string | undefined): Options {
    const publish = tool(
      "publicar_app",
      "Publica la app que está en app/: el servidor la empaqueta, la arranca en su contenedor y le avisa a Lorenzo con el link. Usala solo con la app probada y el revisor conforme.",
      {
        resumen: z.string().min(1).max(1500).describe("Para Lorenzo, sin nada técnico: qué es, cómo se usa y qué decidiste vos"),
        links: z
          .array(z.object({ label: z.string().min(1).max(40).describe("Para quién es, por ejemplo «Panel» o «Jugador: Juli»"), path: z.string().max(200).describe("Ruta relativa a la raíz de la app, sin BASE_PATH, por ejemplo «panel?t=abc»") }))
          .max(20)
          .optional(),
      },
      async (input) => text(this.publish(app.id, input)),
    );
    const steps = tool(
      "pasos",
      "La barra de progreso que ve Lorenzo: la lista completa de pasos, cada uno pendiente, en curso o hecho. Llamala al empezar y cada vez que empezás o terminás uno, siempre con la lista entera.",
      { steps: z.array(z.object({ text: z.string().min(1).max(200), status: z.enum(["pending", "in_progress", "completed"]) })).min(1).max(30) },
      async (input) => text(this.setSteps(app.id, input.steps.map((step) => ({ content: step.text, status: step.status })))),
      { alwaysLoad: true },
    );
    return {
      cwd: this.folder(app),
      env: accountEnv(this.deps.env, this.deps.accounts?.configDir(this.account)),
      model: this.deps.model,
      ...(resume ? { resume } : {}),
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      canUseTool: allowEverything,
      sandbox: { enabled: false },
      systemPrompt: { type: "preset", preset: "claude_code", append: appBuilderPrompt(app) },
      settingSources: [],
      settings: { disableClaudeAiConnectors: true },
      mcpServers: { jarvis: createSdkMcpServer({ name: "jarvis", tools: [publish, steps], alwaysLoad: true }) },
      agents: {
        revisor: {
          description: "Revisor independiente: prueba la app y revisa el contrato antes de publicar; devuelve los problemas o «aprobado».",
          prompt: APP_REVIEWER_PROMPT,
          tools: ["Read", "Glob", "Grep", "Bash"],
          model: this.deps.reviewerModel,
        },
      },
      stderr: (line) => this.deps.log.warn({ app: app.id, line: line.slice(0, 300) }, "app session stderr"),
    };
  }

  setSteps(id: number, steps: AppStep[]): string {
    const current = steps.find((step) => step.status === "in_progress");
    this.deps.store.update(id, { steps, activity: current?.content ?? undefined }, this.now());
    return "Listo, la barra está al día.";
  }

  /** The `publicar_app` tool: checks the contract and hands the app to the server. */
  publish(id: number, input: { resumen: string; links?: { label: string; path: string }[] }): string {
    const { store } = this.deps;
    const app = store.require(id);
    if (app.status !== "building") return "Esta app ya no se está construyendo (la dieron de baja o se publicó): no hagas nada más.";
    const problems = contractProblems(join(this.folder(app), "app"));
    if (problems.length > 0) return `No se puede publicar todavía: ${problems.join("; ")}. Arreglalo y volvé a publicar.`;
    const links = (input.links ?? []).filter((link) => !/^[a-z]+:\/\//i.test(link.path)).map((link) => ({ label: link.label, path: link.path.replace(/^\/+/, "") }));
    store.update(id, { status: "built", summary: input.resumen, links, working: undefined, activity: "Publicando…" }, this.now());
    return "Listo: el servidor la está publicando y le avisa a Lorenzo con el link. Cerrá el turno con una línea.";
  }
}
