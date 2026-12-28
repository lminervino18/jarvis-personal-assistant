import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubError, type GitHubClient } from "../integrations/github/github-client.js";
import type { ServiceAccountStore } from "../integrations/service-accounts.js";
import { VercelBuildError, VercelError, type DeployFile, type DeployOptions, type DeployResult, type HostState, type VercelClient } from "../integrations/vercel/vercel-client.js";
import { ProviderError } from "../integrations/provider-api.js";
import { OVANTE_SOURCE } from "../tasks/external-routes.js";
import type { Task } from "../tasks/task-store.js";
import type { WorkLayout } from "../tasks/workspace.js";
import { git, GitError, githubRemote, type GitIdentity } from "./git.js";
import { frameworkOf, readNeeds, ResourceError, type ProductResources } from "./product-resources.js";
import type { RepoProjects } from "./repo-projects.js";

const MERGE_RETRY_MS = process.env.VITEST ? [0, 0] : [0, 3000, 8000];

export type ShipKind = "pr" | "main" | "new";

/**
 * How a reviewed result ships on its own (owner's decision, 2026-12-18): a new project as such; an
 * existing repository onto its base branch only when the agent reported that the repository's own
 * instructions ask for it, and otherwise as a pull request. Owning the repository decides nothing.
 */
export function shipKind(task: Pick<Task, "target" | "report">): ShipKind {
  if (task.target?.kind === "new") return "new";
  return task.report?.destination?.to === "base" ? "main" : "pr";
}

export interface ShipResult {
  /** How it shipped: a push onto a protected base branch becomes a pull request. */
  kind: ShipKind;
  commit: string;
  url: string;
  message: string;
  /** The repository and the Vercel deployment of a new project. */
  repo?: string;
  deployment?: string;
}

/**
 * How a new project ships. `preview` leaves a review version at an address of its own and touches
 * nothing in production. `resume` says this task already shipped once, so its repository is reused
 * and gets a commit on top instead of being created again.
 */
export interface NewShipOptions {
  stage?: "preview" | "production";
  resume?: boolean;
}

/** Shipping failed at `step`; `message` is safe to show the owner (no tokens, no response bodies). */
export class ShipError extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ProjectShipperDeps {
  github: GitHubClient;
  vercel: VercelClient;
  accounts: ServiceAccountStore;
  layout: Pick<WorkLayout, "patch">;
  /** Where a repository is cloned from and pushed to; GitHub over HTTPS unless a test points it elsewhere. */
  remote?(repo: string): string;
  projectsDomain?: string;
  /** The agents' copies of the owner's repositories, brought up to date after each shipment. */
  projects?: Pick<RepoProjects, "prepare">;
  /** Gives a product ordered by the studio the database and the bucket its `ovante.json` asks for. */
  resources?: Pick<ProductResources, "provision" | "release">;
}

/** Where a shipment to an existing repository happens: the clone, the branch of its pull request and the reviewed patch. */
interface RepoPlace {
  repo: string;
  base: string;
  branch: string;
  work: string;
  patchFile: string;
  previous?: string;
}

const isAncestor = (work: string, ancestor: string, commit: string) =>
  git(work, ["merge-base", "--is-ancestor", ancestor, commit]).then(
    () => true,
    () => false,
  );

const MAX_DEPLOY_FILE_BYTES = 50 * 1024 * 1024;
const MAX_PATCH_BYTES = 25 * 1024 * 1024;

/**
 * Takes a reviewed task out of the agents' workspace: applies the exact patch the reviewer saw to a
 * clean clone, commits it as the owner and pushes it as a pull request, onto the base branch, or as a
 * new private repository that is also deployed to Vercel. It never force-pushes: a pull request that
 * already has a branch gets a commit on top of it. Agents never touch these credentials. After
 * shipping to a repository, shipped or not, the agents' copy of it is brought up to date, so the work
 * that follows (a Construir session's next publication) starts from what is on GitHub.
 */
export class ProjectShipper {
  constructor(private readonly deps: ProjectShipperDeps) {}

  /**
   * Ships `task` as `kind`; a push onto a base branch that GitHub protects goes as a pull request.
   * `previous` is the commit this task's pull request branch last got from JARVIS, when it had one.
   */
  async ship(task: Task, kind: ShipKind, commitTitle: string, onStep: (step: string) => void, previous?: string, refusedPush = false, options: NewShipOptions = {}): Promise<ShipResult> {
    const target = task.target;
    if (!target || (kind === "new") !== (target.kind === "new")) throw new ShipError("request", "Esta tarea no se publica de esa forma.");
    const token = this.deps.accounts.token("github");
    if (!token) throw new ShipError("github", "GitHub no está conectado.");
    const patch = task.evidence ? this.deps.layout.patch(task.id, task.evidence, MAX_PATCH_BYTES) : undefined;
    if (!patch?.trim()) throw new ShipError("patch", "No encontré el cambio revisado, o es demasiado grande.");
    const identity = await this.identity(token);
    const dir = mkdtempSync(join(tmpdir(), "jarvis-ship-"));
    try {
      const work = join(dir, "repo");
      const patchFile = join(dir, "change.patch");
      writeFileSync(patchFile, patch);
      if (target.kind === "github") {
        try {
          const guarded = refusedPush || (kind === "main" && (await this.protectedBase(token, target.repo, target.base)));
          onStep("clone");
          await this.step("clone", "No pude clonar el repositorio.", () =>
            git(dir, ["clone", "--quiet", "--branch", target.base, "--single-branch", this.remote(target.repo), "repo"], { token }),
          );
          const branch = target.branch ?? `jarvis/tarea-${task.ref}`;
          const place = { repo: target.repo, base: target.base, branch, work, patchFile, previous };
          if (kind === "main" && !guarded) {
            try {
              return await this.shipToBase(task, place, commitTitle, token, identity, onStep);
            } catch (error) {
              if (!(error instanceof ShipError) || error.step !== "push") throw error;
              return await this.ship(task, kind, commitTitle, onStep, previous, true);
            }
          }
          const note = guarded ? ` La rama ${target.base} está protegida en GitHub o no acepta un push directo, así que fue por pull request.` : "";
          const result = await this.shipAsPull(task, place, commitTitle, token, identity, onStep);
          const merged = kind === "main" ? await this.mergeLanded(token, place, result.number) : "";
          return { kind: result.kind, commit: result.commit, url: result.url, message: `${result.message}${note}${merged}` };
        } finally {
          await this.deps.projects?.prepare(target.repo).catch(() => undefined);
        }
      }
      return await this.shipNew(task, target, { dir, work, patchFile }, commitTitle, token, identity, onStep, options);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private async protectedBase(token: string, repo: string, base: string): Promise<boolean> {
    return this.step("github", `No pude confirmar en GitHub si la rama ${base} acepta un push directo.`, () => this.deps.github.requiresPullRequest(token, repo, base));
  }

  private async shipToBase(task: Task, place: RepoPlace, commitTitle: string, token: string, identity: GitIdentity, onStep: (step: string) => void): Promise<ShipResult> {
    const { repo, base, work } = place;
    const commit = await this.commit(work, place.patchFile, commitTitle, identity, onStep, true);
    onStep("push");
    await this.step("push", `GitHub rechazó el push a ${base}: puede que haya cambios nuevos o que la rama esté protegida.`, () =>
      git(work, ["push", "--quiet", "origin", `HEAD:refs/heads/${base}`], { token }),
    );
    return { kind: "main", commit, url: `https://github.com/${repo}/commit/${commit}`, message: `Subí la tarea #${task.ref} a ${base} de ${repo}.` };
  }

  /** The repository's own instructions ask for the change on the base branch: merge its pull request when GitHub lets. */
  private async mergeLanded(token: string, place: RepoPlace, number: number | undefined): Promise<string> {
    if (number === undefined) return " No pude ubicar el PR para mergearlo: mergealo en GitHub.";
    for (const wait of MERGE_RETRY_MS) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        await this.deps.github.mergePull(token, place.repo, number);
        return ` Lo mergeé a ${place.base}.`;
      } catch {
        continue;
      }
    }
    return " No pude mergearlo (GitHub pide algo más antes, como revisiones o chequeos): mergealo en GitHub."
  }

  private async shipAsPull(
    task: Task,
    place: RepoPlace,
    commitTitle: string,
    token: string,
    identity: GitIdentity,
    onStep: (step: string) => void,
  ): Promise<ShipResult & { number?: number }> {
    const { repo, base, branch, work } = place;
    const head = await this.step("clone", `No pude leer la rama ${branch} en GitHub.`, () => this.remoteBranch(work, branch, token));
    if (!head) await git(work, ["checkout", "--quiet", "-b", branch]);
    const commit = head ? await this.onTopOf(head, place, commitTitle, identity, onStep) : await this.commit(work, place.patchFile, commitTitle, identity, onStep, true);
    if (commit !== head) {
      onStep("push");
      await this.step("push", `GitHub rechazó la rama ${branch}: puede que alguien haya subido algo justo ahora.`, () => git(work, ["push", "--quiet", "origin", `${commit}:refs/heads/${branch}`], { token }));
    }
    onStep("pull_request");
    try {
      const pull = await this.deps.github.createPull(token, repo, { title: commitTitle, body: this.pullBody(task), head: branch, base });
      return { kind: "pr", commit, url: pull.url, number: pull.number, message: `Abrí el PR #${pull.number} en ${repo} con la tarea #${task.ref}.` };
    } catch (error) {
      if (error instanceof GitHubError && error.reason === "conflict") {
        const number = await this.deps.github.openPull(token, repo, branch).catch(() => undefined);
        return { kind: "pr", commit, url: `https://github.com/${repo}/pulls`, number, message: `Actualicé la rama ${branch}; el PR ya estaba abierto en ${repo}.` };
      }
      throw new ShipError("pull_request", "Subí la rama pero GitHub no me dejó abrir el PR.");
    }
  }

  /** The tip of `branch` on GitHub, fetched into the clone, or undefined when the branch does not exist. */
  private async remoteBranch(work: string, branch: string, token: string): Promise<string | undefined> {
    if (!(await git(work, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`], { token })).trim()) return undefined;
    await git(work, ["fetch", "--quiet", "origin", `refs/heads/${branch}`], { token });
    return (await git(work, ["rev-parse", "FETCH_HEAD"])).trim();
  }

  /**
   * The new state of a pull request whose branch already exists, as a descendant of its tip: the
   * whole reviewed work on the latest base, committed on top of what the branch last got from JARVIS,
   * then merged with whatever anyone else pushed there since. Nothing on the branch is rewritten; a
   * change pushed there by someone else that collides with this one stops the shipment instead.
   */
  private async onTopOf(head: string, place: RepoPlace, commitTitle: string, identity: GitIdentity, onStep: (step: string) => void): Promise<string> {
    const { work, branch, previous } = place;
    const base = (await git(work, ["rev-parse", "HEAD"])).trim();
    const wanted = await this.commit(work, place.patchFile, commitTitle, identity, onStep, true);
    const tree = (await git(work, ["rev-parse", `${wanted}^{tree}`])).trim();
    if ((await git(work, ["rev-parse", `${head}^{tree}`])).trim() === tree) return head;
    if (!previous || !(await isAncestor(work, previous, head))) {
      throw new ShipError("push", `La rama ${branch} ya existe en GitHub con cambios que no subió JARVIS: no la piso. Borrala o mergeala en GitHub y volvé a publicar.`);
    }
    const parents = (await isAncestor(work, base, previous)) ? ["-p", previous] : ["-p", previous, "-p", base];
    const next = (await git(work, ["commit-tree", tree, ...parents, "-m", commitTitle], { identity })).trim();
    if (previous === head) return next;
    await git(work, ["checkout", "--quiet", "--detach", next]);
    try {
      await git(work, ["merge", "--quiet", "--no-ff", "--no-edit", "-m", `chore: merge the changes pushed to ${branch}`, head], { identity });
    } catch {
      await git(work, ["merge", "--abort"]).catch(() => "");
      throw new ShipError("merge", `Alguien subió a la rama ${branch} cambios que chocan con este: no los pisé. Resolvelo en GitHub o pedile a la sesión que lo rehaga sobre esa rama.`);
    }
    return (await git(work, ["rev-parse", "HEAD"])).trim();
  }

  private async shipNew(
    task: Task,
    target: Extract<NonNullable<Task["target"]>, { kind: "new" }>,
    place: { dir: string; work: string; patchFile: string },
    commitTitle: string,
    token: string,
    identity: GitIdentity,
    onStep: (step: string) => void,
    options: NewShipOptions,
  ): Promise<ShipResult> {
    const { name } = target;
    const { work } = place;
    onStep("repository");
    const repo = await this.step("repository", `No pude crear el repositorio ${name}; puede que ya exista.`, () => this.newRepo(token, identity.name, name, task.title, options.resume === true, target.owner));
    await git(place.dir, ["init", "--quiet", "--initial-branch=main", "repo"]);
    const commit = await this.commitNew(place, this.remote(repo.full_name), commitTitle, token, identity, onStep, options.resume === true);
    const vercelToken = this.deps.accounts.token("vercel");
    if (!vercelToken) {
      return { kind: "new", commit, url: repo.html_url, repo: repo.full_name, message: `Creé el repositorio privado ${repo.full_name}. Vercel no está conectado, así que no lo publiqué en la web.` };
    }
    if (task.source === OVANTE_SOURCE) await this.provision(name, work, onStep);
    onStep("deploy");
    const files = (await git(work, ["ls-files", "-z"]))
      .split("\0")
      .filter(Boolean)
      .map((file) => ({ file, data: readFileSync(join(work, file)) }))
      .filter(({ data }) => data.length <= MAX_DEPLOY_FILE_BYTES);
    const production = options.stage !== "preview";
    const host = production ? (target.domain ?? (this.deps.projectsDomain ? `${name}.${this.deps.projectsDomain}` : undefined)) : undefined;
    const site = await this.deploy(vercelToken, repo.full_name, name, files, { production, ...(host ? { host } : {}) });
    if (target.domain && production) {
      onStep("domain");
      if (!(await this.deps.vercel.answers(site.url))) {
        throw new ShipError("domain", `Publiqué ${repo.full_name}, pero ${target.domain} todavía no responde desde Internet: puede faltar el DNS o el certificado. Volvé a publicar en unos minutos.`);
      }
    }
    const message = production ? `Publiqué la tarea #${task.ref}: repositorio privado ${repo.full_name} y sitio ${site.url}.` : `Dejé una versión de revisión de la tarea #${task.ref} en ${site.url}; el repositorio privado es ${repo.full_name}.`;
    return { kind: "new", commit, url: site.url, repo: repo.full_name, deployment: site.id, message };
  }

  private async provision(name: string, work: string, onStep: (step: string) => void): Promise<void> {
    try {
      const needs = readNeeds(work);
      if (!needs.database && !needs.files) return;
      onStep("resources");
      if (!this.deps.resources) throw new ResourceError("Este servidor no puede darle recursos propios a un producto.");
      await this.deps.resources.provision(name, needs, frameworkOf(work), new Date());
    } catch (error) {
      const reason = error instanceof ResourceError ? error.message : `No pude preparar la base de datos o los archivos de ${name}${error instanceof ProviderError || error instanceof VercelError ? `: ${error.message}` : ""}.`;
      throw new ShipError("resources", reason);
    }
  }

  /** Puts an earlier production deployment of a new project back at its hosts. */
  async restore(name: string, deployment: string): Promise<void> {
    const token = this.deps.accounts.token("vercel");
    if (!token) throw new ShipError("deploy", "Vercel no está conectado.");
    await this.deps.vercel.promote(token, this.deps.accounts.get("vercel")?.detail ?? undefined, name, deployment).catch((error: unknown) => {
      throw new ShipError("deploy", `Vercel no pudo volver a la versión anterior${error instanceof VercelError && error.status ? ` (respondió ${error.status})` : ""}.`);
    });
  }

  /**
   * Adds the domain a customer owns to a published project, with its `www` twin sending to it (or the
   * bare domain, when the one given is the `www`), and says which DNS records each still needs.
   */
  async ownDomain(name: string, host: string): Promise<HostState[]> {
    const token = this.deps.accounts.token("vercel");
    if (!token) throw new ShipError("domain", "Vercel no está conectado.");
    const team = this.deps.accounts.get("vercel")?.detail ?? undefined;
    const twin = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
    try {
      return [await this.deps.vercel.addHost(token, team, name, host), await this.deps.vercel.addHost(token, team, name, twin, host)];
    } catch (error) {
      const taken = error instanceof VercelError && error.reason === "conflict";
      throw new ShipError("domain", taken ? `${host} ya está en uso por otro proyecto de Vercel.` : `Vercel no pudo sumar ${host} al proyecto.`);
    }
  }

  /**
   * Takes a new project off the Internet for good: its Vercel project with every deployment and host,
   * and the database and files it holds in the studio's accounts. Its repository stays, archived.
   * Each part that is already gone is skipped, so asking again finishes what was left.
   */
  async retire(name: string, repo: string | undefined): Promise<void> {
    const vercel = this.deps.accounts.token("vercel");
    const github = this.deps.accounts.token("github");
    if (!vercel || !github) throw new ShipError("retire", "Vercel o GitHub no están conectados.");
    try {
      await this.deps.vercel.deleteProject(vercel, this.deps.accounts.get("vercel")?.detail ?? undefined, name);
      await this.deps.resources?.release(name, new Date());
      if (repo) await this.deps.github.archiveRepo(github, repo);
    } catch (error) {
      if (error instanceof ResourceError) throw new ShipError("retire", error.message);
      const provider = error instanceof VercelError ? "Vercel" : error instanceof GitHubError ? "GitHub" : error instanceof ProviderError ? error.provider : undefined;
      if (!provider) throw error;
      throw new ShipError("retire", `${provider} no pudo dar de baja lo de ${name}. Volvé a pedirlo: sigue desde donde quedó.`);
    }
  }

  /** Stops a product's production site from answering, or lets it answer again; nothing of it is deleted. */
  async suspend(name: string, suspended: boolean): Promise<void> {
    const vercel = this.deps.accounts.token("vercel");
    if (!vercel) throw new ShipError("retire", "Vercel no está conectado.");
    try {
      await this.deps.vercel.pause(vercel, this.deps.accounts.get("vercel")?.detail ?? undefined, name, suspended);
    } catch (error) {
      if (!(error instanceof VercelError)) throw error;
      throw new ShipError("retire", `Vercel no pudo ${suspended ? "suspender" : "reactivar"} el sitio de ${name}.`);
    }
  }

  private async newRepo(token: string, login: string, name: string, description: string, resume: boolean, organization?: string) {
    if (resume) {
      try {
        return await this.deps.github.repo(token, `${organization ?? login}/${name}`);
      } catch (error) {
        if (!(error instanceof GitHubError) || error.reason !== "not_found") throw error;
      }
    }
    return this.deps.github.createRepo(token, { name, description, private: true }, organization);
  }

  /** The whole reviewed project as a commit on `main`: the first one, or one on top of what the repository already has. */
  private async commitNew(place: { work: string; patchFile: string }, remote: string, title: string, token: string, identity: GitIdentity, onStep: (step: string) => void, resume: boolean): Promise<string> {
    const { work } = place;
    onStep("apply");
    await this.step("apply", "El cambio no aplica sobre un proyecto vacío.", () => git(work, ["apply", "--index", "--whitespace=nowarn", place.patchFile]));
    const tree = (await git(work, ["write-tree"])).trim();
    const head = resume ? await this.step("clone", "No pude leer el repositorio en GitHub.", () => this.remoteHead(work, remote, token)) : undefined;
    if (head && (await git(work, ["rev-parse", `${head}^{tree}`])).trim() === tree) return head;
    const commit = (await this.step("commit", "No había nada para commitear.", () => git(work, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", title], { identity }))).trim();
    onStep("push");
    await this.step("push", "GitHub rechazó el push al repositorio.", () => git(work, ["push", "--quiet", remote, `${commit}:refs/heads/main`], { token }));
    return commit;
  }

  private async remoteHead(work: string, remote: string, token: string): Promise<string | undefined> {
    if (!(await git(work, ["ls-remote", "--heads", remote, "refs/heads/main"], { token })).trim()) return undefined;
    await git(work, ["fetch", "--quiet", remote, "refs/heads/main"], { token });
    return (await git(work, ["rev-parse", "FETCH_HEAD"])).trim();
  }

  private async deploy(token: string, repo: string, name: string, files: readonly DeployFile[], options: DeployOptions): Promise<DeployResult> {
    try {
      return await this.deps.vercel.deploy(token, this.deps.accounts.get("vercel")?.detail ?? undefined, name, files, options);
    } catch (error) {
      if (error instanceof VercelError && error.reason === "conflict" && options.host) throw new ShipError("domain", `Subí ${repo}, pero ${options.host} ya está en uso por otro proyecto de Vercel.`);
      const inspector = error instanceof VercelBuildError && error.inspectorUrl ? ` Logs: ${error.inspectorUrl}` : "";
      throw new ShipError("deploy", `Subí ${repo}, pero Vercel no pudo publicarlo.${inspector}`);
    }
  }

  private async commit(work: string, patchFile: string, title: string, identity: GitIdentity, onStep: (step: string) => void, threeWay: boolean): Promise<string> {
    onStep("apply");
    await this.step("apply", "El cambio no aplica sobre la versión actual del repositorio.", () =>
      git(work, ["apply", "--index", "--whitespace=nowarn", ...(threeWay ? ["--3way"] : []), patchFile]),
    );
    await this.step("commit", "No había nada para commitear.", () => git(work, ["commit", "--quiet", "--no-verify", "-m", title], { identity }));
    return (await git(work, ["rev-parse", "HEAD"])).trim();
  }

  private remote(repo: string): string {
    return this.deps.remote ? this.deps.remote(repo) : githubRemote(repo);
  }

  private async identity(token: string): Promise<GitIdentity> {
    const { login, id } = await this.step("github", "GitHub no respondió.", () => this.deps.github.profile(token));
    return { name: login, email: `${id}+${login}@users.noreply.github.com` };
  }

  private pullBody(task: Task): string {
    const review = task.review ? `Revisión independiente: ${task.review.criteria.filter((c) => c.status === "pass").length} de ${task.review.criteria.length} criterios con evidencia.` : "";
    return [task.report?.summary ?? task.title, review].filter(Boolean).join("\n\n");
  }

  private async step<T>(step: string, message: string, action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof ShipError) throw error;
      const detail = error instanceof GitError ? ` (${error.message.slice(0, 200)})` : "";
      throw new ShipError(step, `${message}${detail}`);
    }
  }
}
