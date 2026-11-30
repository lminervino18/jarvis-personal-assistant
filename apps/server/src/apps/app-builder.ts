import { existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createSdkMcpServer, query, tool, type Options, type Query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { allowEverything, describeTool } from "../build-chat/build-session.js";
import { APP_REVIEWER_PROMPT, appBuilderPrompt } from "./app-prompt.js";
import type { App, AppStep, AppStore } from "./app-store.js";

const TICK_MS = 3_000;
const USAGE_WAIT_MS = 30 * 60_000;
const CRASH_RETRY_MS = 60_000;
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
  log: { info(data: object, message?: string): void; warn(data: object, message?: string): void };
  now?: () => Date;
  queryFn?: typeof query;
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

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
 * Builds the apps the owner asks for, one at a time: a Claude Code session with every permission
 * in the app's own folder, an independent reviewer, and a `publicar_app` tool that hands the
 * finished code to the server. It never touches Docker or the personal database.
 */
export class AppBuilder {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stream: Query | undefined;
  private current: number | undefined;
  private crashes = new Map<number, number>();

  constructor(private readonly deps: AppBuilderDeps) {}

  start(): void {
    const requeued = this.deps.store.requeueInterrupted(this.now());
    if (requeued > 0) this.deps.log.info({ requeued }, "apps requeued after a restart");
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.stream?.interrupt().catch(() => undefined);
    await this.running;
  }

  tick(): Promise<void> | undefined {
    if (this.running) {
      const app = this.current ? this.deps.store.get(this.current) : undefined;
      if (!app || app.status !== "building") void this.stream?.interrupt().catch(() => undefined);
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

  private async build(app: App): Promise<void> {
    const { store, log } = this.deps;
    mkdirSync(join(this.folder(app), "app"), { recursive: true });
    mkdirSync(join(this.folder(app), "input"), { recursive: true });
    const first = app.version === 0 && !app.sessionId;
    const prompt = first
      ? `Lorenzo pide esta app:\n\n${app.working ?? app.request}`
      : `Lorenzo pide estos cambios a la app que ya publicaste:\n\n${app.working}\n\nRetomá desde el código que está en app/ y volvé a publicar.`;
    let limitedUntil: number | undefined;
    let lastText = "";
    try {
      const stream = (this.deps.queryFn ?? query)({ prompt, options: this.options(app) });
      this.stream = stream;
      for await (const message of stream) {
        const result = this.absorb(app, message);
        limitedUntil = result.limitedUntil ?? limitedUntil;
        if (result.text) lastText = result.text;
      }
      this.crashes.delete(app.id);
    } catch (error) {
      this.crashed(app, error);
      return;
    } finally {
      this.stream = undefined;
    }
    const after = store.require(app.id);
    if (after.status !== "building") return;
    if (limitedUntil) {
      const at = new Date(Math.max(limitedUntil, this.now().getTime() + 60_000));
      store.update(app.id, { status: "queued", pending: [after.working, after.pending].filter(Boolean).join("\n\n"), working: undefined, resumeAt: at.toISOString(), activity: "Esperando que se renueve el plan" }, this.now());
      return;
    }
    log.warn({ app: app.id }, "app session ended without publishing");
    store.update(app.id, { status: "failed", working: undefined, activity: undefined, error: (lastText || "terminó sin publicar la app").slice(0, 800) }, this.now());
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
    if (message.type === "system" && message.subtype === "init") {
      store.update(app.id, { sessionId: message.session_id }, this.now());
      return {};
    }
    if (message.type === "rate_limit_event") {
      const info = message.rate_limit_info;
      return info.status === "rejected" ? { limitedUntil: info.resetsAt ? info.resetsAt * 1000 : this.now().getTime() + USAGE_WAIT_MS } : {};
    }
    if (message.type !== "assistant" || message.parent_tool_use_id) return {};
    if (message.error === "rate_limit" || message.error === "billing_error") return { limitedUntil: this.now().getTime() + USAGE_WAIT_MS };
    let said: string | undefined;
    for (const block of message.message.content) {
      if (block.type === "text" && block.text.trim()) said = block.text.trim();
      if (block.type === "tool_use" && block.name !== "mcp__jarvis__pasos") store.update(app.id, { activity: describeTool(block.name, (block.input ?? {}) as Record<string, unknown>) }, this.now());
    }
    return said ? { text: said } : {};
  }

  private options(app: App): Options {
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
      env: this.deps.env,
      model: this.deps.model,
      ...(app.sessionId ? { resume: app.sessionId } : {}),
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
