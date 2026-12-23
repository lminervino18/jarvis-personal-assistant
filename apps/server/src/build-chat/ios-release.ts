import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { AzurePipelines, AzureRunStatus, AzureUsage } from "./azure-pipelines.js";

const POLL_EVERY_MS = 8 * 60_000;
const POLL_LIMIT = 8;
const POLL_WINDOW_MS = 24 * 60 * 60_000;
const SOURCE = "lminervino18/jarvis-personal-assistant";
const API = `https://api.github.com/repos/${SOURCE}`;
const HEADERS = { Accept: "application/vnd.github+json", "User-Agent": "jarvis-server", "X-GitHub-Api-Version": "2022-11-28" };

export type IosProvider = "azure" | "github";

const State = z.object({
  provider: z.enum(["azure", "github"]).default("github"),
  autoSha: z.string().optional(),
  notified: z.array(z.number().int()).default([]),
  seeded: z.boolean().default(false),
  polls: z.record(z.string(), z.number().int()).default({}),
  pollAt: z.number().default(0),
  attempts: z.array(z.object({ provider: z.enum(["azure", "github"]), sha: z.string(), at: z.string(), note: z.string() })).default([]),
});
type State = z.infer<typeof State>;

const Commit = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) });
const Commits = z.array(Commit);
const GithubRuns = z.object({
  workflow_runs: z.array(
    z.object({ id: z.number().int(), run_number: z.number().int(), head_sha: z.string(), status: z.string(), conclusion: z.string().nullable(), html_url: z.string(), created_at: z.string().default("") }),
  ),
});
const GithubJobs = z.object({ jobs: z.array(z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullable() })) });

/** A GitHub run that has not even started its Mac jobs this long is stuck: the other provider takes over. */
const STUCK_MS = 45 * 60_000;

/** Whether a provider was already asked for this commit, whether or not the request went through: each is tried once. */
function asked(attempts: IosAttempt[], sha: string, provider: IosProvider): boolean {
  return attempts.some((attempt) => attempt.sha === sha.slice(0, 7) && attempt.provider === provider && (attempt.note.startsWith("pedido") || attempt.note.startsWith("no se pudo pedir")));
}

/** One provider tried for one change, in the owner's words. */
export interface IosAttempt {
  provider: IosProvider;
  sha: string;
  at: string;
  note: string;
}

export type IosOutcome<T> = ({ ok: true } & T) | { ok: false; message: string };

export interface IosRequested {
  provider: IosProvider;
  sha: string;
  id: number;
  link?: string;
  reused: boolean;
}

export interface IosGithubStatus {
  id: number;
  number: number;
  sha: string;
  state: string;
  result: string | null;
  link: string;
}

/**
 * Chooses and runs the iOS build provider. One provider builds a given commit: asking the other while the
 * first is still on it is refused. While Azure is the default, ios.yml is disabled through GitHub's API (the
 * token cannot edit workflow files), so a push to main does not build twice.
 */
export class IosRelease {
  constructor(
    private readonly file: string,
    private readonly source: () => AzurePipelines | undefined,
    private readonly token: () => string | undefined,
    private readonly request: typeof fetch = fetch,
  ) {}

  private get azure(): AzurePipelines | undefined {
    return this.source();
  }

  private read(): State {
    try {
      return existsSync(this.file) ? State.parse(JSON.parse(readFileSync(this.file, "utf8"))) : State.parse({});
    } catch {
      return State.parse({});
    }
  }

  private write(state: State) {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(state));
    renameSync(`${this.file}.tmp`, this.file);
  }

  get azureAvailable(): boolean {
    return Boolean(this.azure);
  }

  provider(): IosProvider {
    return this.azure ? this.read().provider : "github";
  }

  private async github(path: string, init: RequestInit = {}): Promise<Response> {
    const auth = this.token();
    if (!auth) throw new Error("GitHub no está conectado");
    return this.request(`${API}${path}`, {
      ...init,
      headers: { ...HEADERS, Authorization: `Bearer ${auth}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  }

  async setProvider(provider: IosProvider): Promise<IosOutcome<{ provider: IosProvider }>> {
    if (provider === "azure" && !this.azure) return { ok: false, message: "Azure Pipelines no está conectado: faltan los datos de Azure DevOps en el servidor." };
    if (!(await this.githubWorkflow(provider === "github"))) return { ok: false, message: "GitHub no me dejó cambiar el disparador automático de la app; no cambié nada." };
    const seed = provider === "azure" ? await this.head("apps/ios").catch(() => undefined) : undefined;
    this.write({ ...this.read(), provider, ...(seed ? { autoSha: seed } : {}) });
    return { ok: true, provider };
  }

  private async githubWorkflow(enabled: boolean): Promise<boolean> {
    try {
      return (await this.github(`/actions/workflows/ios.yml/${enabled ? "enable" : "disable"}`, { method: "PUT" })).ok;
    } catch {
      return false;
    }
  }

  private async head(path?: string): Promise<string | undefined> {
    const query = path ? `&path=${encodeURIComponent(path)}` : "";
    const response = await this.github(`/commits?sha=main&per_page=1${query}`);
    if (!response.ok) return undefined;
    return Commits.parse(await response.json())[0]?.sha;
  }

  private async githubRuns(query: string) {
    const response = await this.github(`/actions/workflows/ios.yml/runs?branch=main&per_page=5${query}`);
    if (!response.ok) throw new Error("GitHub no contestó");
    return GithubRuns.parse(await response.json()).workflow_runs;
  }

  attempts(): IosAttempt[] {
    return this.read().attempts;
  }

  private record(provider: IosProvider, sha: string, at: number, note: string) {
    const state = this.read();
    this.write({ ...state, attempts: [...state.attempts, { provider, sha: sha.slice(0, 7), at: new Date(at).toISOString(), note }].slice(-8) });
  }

  /** How the `archive` job of a run ended; undefined when it never ran (tests failed first) or GitHub did not say. */
  private async archiveResult(runId: number): Promise<string | undefined> {
    const response = await this.github(`/actions/runs/${runId}/jobs?per_page=20`);
    if (!response.ok) return undefined;
    return GithubJobs.parse(await response.json()).jobs.find((job) => job.name === "archive")?.conclusion ?? undefined;
  }

  /**
   * When one provider cannot build the newest change of the app, tries the other once and says so. GitHub failing
   * (or sitting 45 minutes without a Mac) with the archive not built hands the commit to Azure; Azure failing hands it
   * back to GitHub. Every try is kept for the App screen and announced once.
   */
  async rescue(now: number, notify: (message: string) => boolean): Promise<IosProvider | undefined> {
    const run = (await this.githubRuns(""))[0];
    if (!run || run.conclusion === "success") return undefined;
    const sha = run.head_sha;
    const state = this.read();
    const tried = (provider: IosProvider) => asked(state.attempts, sha, provider);
    const finished = run.status === "completed";
    const stuck = !finished && run.status === "queued" && now - Date.parse(run.created_at) > STUCK_MS;
    if (finished || stuck) {
      if (finished) {
        const archive = await this.archiveResult(run.id);
        const lost = archive !== undefined ? archive !== "success" : run.conclusion === "cancelled";
        if (!lost) return undefined;
      }
      if (tried("azure")) return undefined;
      if (!this.azure) {
        if (!state.attempts.some((attempt) => attempt.sha === sha.slice(0, 7))) {
          this.record("github", sha, now, "falló y Azure no está conectado");
          notify("GitHub no pudo armar la última versión de la app y Azure no está conectado, así que no hay con qué probar. Reintentala desde Configuración › App.");
        }
        return undefined;
      }
      if (stuck) await this.cancel("github", run.id);
      const result = await this.requestBuild("azure", sha);
      this.record("github", sha, now, stuck ? "sin Mac libre por más de 45 minutos" : run.conclusion === "cancelled" ? "se cortó" : "falló");
      this.record("azure", sha, now, result.ok ? "pedido a Azure Pipelines" : `no se pudo pedir: ${result.message}`);
      notify(result.ok ? `GitHub no pudo armar la última versión de la app (${stuck ? "no había Mac libre" : run.conclusion === "cancelled" ? "se cortó" : "falló"}), así que la pedí a Azure Pipelines.` : `GitHub no pudo armar la última versión de la app y Azure tampoco arrancó: ${result.message}`);
      return result.ok ? "azure" : undefined;
    }
    return undefined;
  }

  /** Azure was the one asked and it failed: hands the same commit back to GitHub, once. */
  async rescueAzure(now: number, notify: (message: string) => boolean): Promise<IosProvider | undefined> {
    if (!this.azure) return undefined;
    const state = this.read();
    const build = (await this.azure.builds(this.azure.pipelines.build, "&$top=1"))[0];
    if (!build?.sourceVersion || build.status !== "completed" || build.result === "succeeded") return undefined;
    const short = build.sourceVersion.slice(0, 7);
    if (asked(state.attempts, short, "github")) return undefined;
    if (!state.attempts.some((attempt) => attempt.sha === short && attempt.provider === "azure")) return undefined;
    const result = await this.requestBuild("github");
    this.record("azure", build.sourceVersion, now, build.result === "canceled" ? "se cortó" : "falló");
    this.record("github", build.sourceVersion, now, result.ok ? "pedido a GitHub Actions" : `no se pudo pedir: ${result.message}`);
    notify(result.ok ? "Azure Pipelines no pudo armar la última versión de la app, así que la pedí a GitHub Actions." : `Azure Pipelines no pudo armar la última versión y GitHub tampoco arrancó: ${result.message}`);
    return result.ok ? "github" : undefined;
  }

  /** Asks one provider for a new build of main's head (or of `sha`, Azure only). */
  async requestBuild(provider: IosProvider, sha?: string): Promise<IosOutcome<IosRequested>> {
    if (provider === "azure" && !this.azure) return { ok: false, message: "Azure Pipelines no está conectado." };
    try {
      const head = await this.head();
      if (!head) return { ok: false, message: "No pude leer main en GitHub." };
      const target = sha ?? head;
      if (provider === "github" && target !== head) return { ok: false, message: "GitHub solo compila la última versión de main." };
      const github = (await this.githubRuns("&status=in_progress")).concat(await this.githubRuns("&status=queued"))[0];
      if (provider === "azure" && this.azure) {
        if (github) return { ok: false, message: `GitHub Actions ya está compilando ese cambio (corrida ${github.run_number}); esperá o cancelala antes de usar Azure.` };
        const running = await this.azure.runningFor(target);
        const other = running ? undefined : (await this.azure.builds(this.azure.pipelines.build, "&statusFilter=notStarted,inProgress&$top=1"))[0];
        if (other) return { ok: false, message: `Azure Pipelines ya está compilando otro cambio (corrida ${other.id}); esperá o cancelala.` };
        const build = running ?? (await this.azure.queueBuild(target));
        return { ok: true, provider, sha: target, id: build.id, ...(build._links?.web?.href ? { link: build._links.web.href } : {}), reused: Boolean(running) };
      }
      if (github) return { ok: true, provider, sha: target, id: github.id, link: github.html_url, reused: true };
      const azureRunning = (await this.azure?.builds(this.azure.pipelines.build, "&statusFilter=notStarted,inProgress&$top=1"))?.[0];
      if (azureRunning) return { ok: false, message: `Azure Pipelines ya está compilando ese cambio (corrida ${azureRunning.id}); esperá o cancelala antes de usar GitHub.` };
      if (this.read().provider === "azure" && !(await this.githubWorkflow(true))) return { ok: false, message: "GitHub no me dejó activar la compilación del respaldo." };
      const sent = await this.github("/actions/workflows/ios.yml/dispatches", { method: "POST", body: JSON.stringify({ ref: "main" }) });
      if (!sent.ok) return { ok: false, message: `GitHub no arrancó la compilación (${sent.status}).` };
      return { ok: true, provider, sha: target, id: 0, reused: false };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "No pude pedir la compilación." };
    }
  }

  /** With Azure as the default provider, builds each new commit of main that touches the app, once. */
  async auto(): Promise<IosRequested | undefined> {
    const state = this.read();
    if (!this.azure || state.provider !== "azure") return undefined;
    if (!(await this.githubRuns("&status=in_progress")).length && !(await this.githubRuns("&status=queued")).length) await this.githubWorkflow(false);
    const sha = await this.head("apps/ios");
    if (!sha || sha === state.autoSha) return undefined;
    const asked = await this.requestBuild("azure", sha);
    if (!asked.ok) return undefined;
    this.write({ ...this.read(), autoSha: sha });
    this.record("azure", sha, Date.now(), "pedido a Azure Pipelines");
    return asked;
  }

  async azureStatus(id?: number): Promise<AzureRunStatus | undefined> {
    if (!this.azure) return undefined;
    const run = id ?? (await this.azure.builds(this.azure.pipelines.build, "&$top=1"))[0]?.id;
    return run ? this.azure.status(run) : undefined;
  }

  async azureLog(id: number | undefined, step?: string) {
    if (!this.azure) return undefined;
    const run = id ?? (await this.azure.builds(this.azure.pipelines.build, "&$top=1"))[0]?.id;
    return run ? this.azure.log(run, step) : undefined;
  }

  async githubStatus(): Promise<IosGithubStatus | undefined> {
    const run = (await this.githubRuns(""))[0];
    return run ? { id: run.id, number: run.run_number, sha: run.head_sha, state: run.status, result: run.conclusion, link: run.html_url } : undefined;
  }

  async cancel(provider: IosProvider, id?: number): Promise<IosOutcome<{ state: string }>> {
    try {
      if (provider === "azure") {
        if (!this.azure) return { ok: false, message: "Azure Pipelines no está conectado." };
        const run = id ?? (await this.azure.builds(this.azure.pipelines.build, "&statusFilter=notStarted,inProgress&$top=1"))[0]?.id;
        if (!run) return { ok: false, message: "No hay una ejecución de Azure en curso." };
        return { ok: true, state: await this.azure.cancel(run) };
      }
      const run = id ?? (await this.githubRuns("&status=in_progress")).concat(await this.githubRuns("&status=queued"))[0]?.id;
      if (!run) return { ok: false, message: "No hay una ejecución de GitHub en curso." };
      const sent = await this.github(`/actions/runs/${run}/cancel`, { method: "POST" });
      return sent.ok || sent.status === 409 ? { ok: true, state: "cancelling" } : { ok: false, message: `GitHub no pudo cancelar (${sent.status}).` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "No pude cancelar." };
    }
  }

  async usage(now: Date): Promise<AzureUsage | undefined> {
    return this.azure?.usage(now);
  }

  /** Tells the owner once per build that Azure's signing pipeline left it in TestFlight. Builds that already existed are skipped silently. */
  async notifyReady(notify: (message: string) => boolean): Promise<number> {
    if (!this.azure) return 0;
    const state = this.read();
    const ready = await this.azure.readyBuilds();
    let sent = 0;
    const notified = new Set(state.notified);
    for (const build of ready.reverse()) {
      if (notified.has(build.id)) continue;
      const number = build.tags.find((tag) => tag.startsWith("build-"))?.slice(6) ?? build.buildNumber ?? String(build.id);
      if (state.seeded) {
        if (!notify(`La build ${number} de la app ya está en TestFlight (compilada con Azure Pipelines).`)) continue;
        sent += 1;
      }
      notified.add(build.id);
    }
    this.write({ ...state, notified: [...notified].slice(-50), seeded: true });
    return sent;
  }

  /**
   * Apple processes an upload for 10 to 30 minutes and the Mac is already free by then. While an uploaded build has
   * not reached TestFlight, queues a short Linux run of the signing pipeline that asks Apple, at most every 8 minutes
   * and 8 times per build. Polling from here costs no pipeline minutes while nothing is pending.
   */
  async pollPending(now: number, notify: (message: string) => boolean): Promise<number | undefined> {
    if (!this.azure) return undefined;
    const state = this.read();
    const tagged = (build: { tags: string[] }) => Number(build.tags.find((tag) => tag.startsWith("build-"))?.slice(6));
    const ready = new Set((await this.azure.readyBuilds()).map(tagged));
    const open = (await this.azure.uploadedBuilds())
      .filter((build) => Number.isInteger(tagged(build)) && !ready.has(tagged(build)) && now - Date.parse(build.finishTime ?? build.queueTime ?? "") < POLL_WINDOW_MS)
      .map(tagged)
      .sort((a, b) => a - b);
    for (const build of open) {
      if ((state.polls[String(build)] ?? 0) === POLL_LIMIT && notify(`La build ${build} no terminó de procesarse en Apple después de ${POLL_LIMIT} controles: miralo en App Store Connect.`)) {
        state.polls[String(build)] = POLL_LIMIT + 1;
        this.write(state);
      }
    }
    const pending = open.find((build) => (state.polls[String(build)] ?? 0) < POLL_LIMIT);
    if (pending === undefined || now - state.pollAt < POLL_EVERY_MS || (await this.azure.signRunning())) return undefined;
    const count = state.polls[String(pending)] ?? 0;
    await this.azure.queuePoll(pending);
    this.write({ ...state, pollAt: now, polls: { ...state.polls, [String(pending)]: count + 1 } });
    return pending;
  }
}
