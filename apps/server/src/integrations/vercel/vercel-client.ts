import { createHash } from "node:crypto";
import { z } from "zod";

const API = "https://api.vercel.com";
const REQUEST_TIMEOUT_MS = 30_000;

export type VercelFailure = "unauthorized" | "not_found" | "conflict" | "rejected" | "unavailable";

/** A failed Vercel call. The message never carries tokens or response bodies. */
export class VercelError extends Error {
  constructor(
    readonly reason: VercelFailure,
    readonly status?: number,
  ) {
    super(`vercel ${reason}${status ? ` (${status})` : ""}`);
  }
}

/** Vercel could not build or serve the deployment; the inspector shows its logs. */
export class VercelBuildError extends Error {
  constructor(
    readonly inspectorUrl?: string,
    readonly reason: "failed" | "timeout" = "failed",
  ) {
    super(`vercel deployment ${reason}`);
  }
}

const User = z.object({ user: z.object({ username: z.string().min(1) }) });
const Deployment = z.object({ id: z.string(), url: z.string(), readyState: z.string().optional(), inspectorUrl: z.string().nullish() });

export interface DeployFile {
  file: string;
  data: Buffer;
}

export interface DeployOptions {
  /** Production serves the project's domains; without it Vercel makes a review deployment with an address of its own. */
  production: boolean;
  /** The host to point at the project, for production only. */
  host?: string;
}

/** A value a project's builds and functions read, in production or in its review deployments. */
export interface EnvVariable {
  key: string;
  value: string;
  target: "production" | "preview";
}

const PLACEHOLDER_PAGE = '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="robots" content="noindex"><title>En preparación</title><p>Este sitio está en preparación.</p></html>\n';
const EnvAnswer = z.object({ failed: z.array(z.unknown()).optional() });

export interface DeployResult {
  id: string;
  url: string;
  inspectorUrl?: string;
}

/** A DNS record the owner of a domain has to create for it to reach a project. */
export interface DnsRecord {
  type: "A" | "CNAME" | "TXT";
  host: string;
  value: string;
}

/** How a host added to a project stands: the records it needs and whether it already reaches Vercel. */
export interface HostState {
  host: string;
  ready: boolean;
  records: DnsRecord[];
}

const Config = z.object({ regions: z.array(z.string()).optional() });

/** The region a product's `vercel.json` asks for: a deployment made through the API ignores it there, so it has to be a setting of the project. */
function functionRegion(files: readonly DeployFile[]): string | undefined {
  const config = files.find(({ file }) => file === "vercel.json");
  if (!config) return undefined;
  try {
    return Config.parse(JSON.parse(config.data.toString("utf8"))).regions?.[0];
  } catch {
    return undefined;
  }
}

const Project = z.object({ id: z.string().min(1) });
const ProjectDomain = z.object({ verified: z.boolean(), verification: z.array(z.object({ type: z.string(), domain: z.string(), value: z.string() })).optional() });
const Ranked = z.array(z.object({ rank: z.number(), value: z.union([z.string(), z.array(z.string())]) })).optional();
const DomainConfig = z.object({ configuredBy: z.string().nullish(), recommendedIPv4: Ranked, recommendedCNAME: Ranked });

function preferred(ranked: z.infer<typeof Ranked>): string | undefined {
  const value = ranked?.toSorted((left, right) => left.rank - right.rank)[0]?.value;
  return (Array.isArray(value) ? value[0] : value)?.replace(/\.$/, "");
}

const POLL_MS = process.env.VITEST ? 0 : 5_000;
const DEPLOY_TIMEOUT_MS = 12 * 60_000;
const ANSWER_TRIES = process.env.VITEST ? 2 : 36;
const Teams = z.object({ teams: z.array(z.object({ id: z.string(), slug: z.string() })) });

function failure(status: number): VercelFailure {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status >= 500) return "unavailable";
  return "rejected";
}

/** The Vercel REST calls JARVIS needs to publish projects, over `fetch`. */
export class VercelClient {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async user(token: string): Promise<string> {
    return User.parse(await this.api(token, "GET", "/v2/user")).user.username;
  }

  /** The team that owns `domain`, so projects can use its subdomains; undefined when no team has it. */
  async teamForDomain(token: string, domain: string): Promise<string | undefined> {
    const { teams } = Teams.parse(await this.api(token, "GET", "/v2/teams"));
    for (const team of teams) {
      try {
        await this.api(token, "GET", `/v6/domains/${encodeURIComponent(domain)}?teamId=${team.id}`);
        return team.id;
      } catch (error) {
        if (!(error instanceof VercelError) || error.reason !== "not_found") throw error;
      }
    }
    return undefined;
  }

  /**
   * Uploads the files and deploys them as project `name` (Vercel detects the framework), then waits
   * until the deployment is ready. Production points `host` at the project when one is given; a
   * review deployment keeps Vercel's own address, opened to anyone who has the link.
   */
  async deploy(token: string, teamId: string | undefined, name: string, files: readonly DeployFile[], options: DeployOptions): Promise<DeployResult> {
    const scope = teamId ? `teamId=${encodeURIComponent(teamId)}` : "";
    const entries = [];
    for (const { file, data } of files) {
      const sha = createHash("sha1").update(data).digest("hex");
      await this.api(token, "POST", `/v2/files?${scope}`, new Uint8Array(data), { "x-vercel-digest": sha, "content-type": "application/octet-stream" });
      entries.push({ file, sha, size: data.length });
    }
    const target = options.production ? { target: "production" } : {};
    await this.placeFunctions(token, scope, name, functionRegion(files));
    const created = Deployment.parse(await this.api(token, "POST", `/v13/deployments?${scope}&skipAutoDetectionConfirmation=1`, { name, project: name, ...target, files: entries }));
    const project = `/v9/projects/${encodeURIComponent(name)}`;
    if (!options.production) await this.api(token, "PATCH", `${project}?${scope}`, { ssoProtection: null });
    const host = options.production ? options.host : undefined;
    if (host) await this.attach(token, scope, name, host);
    const started = Date.now();
    for (;;) {
      const current = Deployment.parse(await this.api(token, "GET", `/v13/deployments/${created.id}?${scope}`));
      const inspectorUrl = current.inspectorUrl ?? undefined;
      if (current.readyState === "READY") return { id: created.id, url: `https://${host ?? current.url}`, ...(inspectorUrl ? { inspectorUrl } : {}) };
      if (current.readyState === "ERROR" || current.readyState === "CANCELED") throw new VercelBuildError(inspectorUrl);
      if (Date.now() - started > DEPLOY_TIMEOUT_MS) throw new VercelBuildError(inspectorUrl, "timeout");
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  /** A project that does not exist yet keeps Vercel's region in its first deployment and gets its own in the next. */
  private async placeFunctions(token: string, scope: string, name: string, region: string | undefined): Promise<void> {
    if (!region) return;
    await this.api(token, "PATCH", `/v9/projects/${encodeURIComponent(name)}?${scope}`, { resourceConfig: { functionDefaultRegions: [region] } }).catch((error: unknown) => {
      if (!(error instanceof VercelError) || error.reason !== "not_found") throw error;
    });
  }

  /**
   * Makes the project when it is missing, so it can hold variables before the product deploys. Vercel
   * makes the first deployment of a project a production one whatever is asked, with production's
   * variables; a new project gets a one-page deployment that takes that place, so the review version
   * that follows is a real preview with its own.
   */
  async ensureProject(token: string, teamId: string | undefined, name: string, framework?: string): Promise<void> {
    const scope = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
    const project = `/v9/projects/${encodeURIComponent(name)}${scope}`;
    let created = true;
    await this.api(token, "POST", `/v11/projects${scope}`, { name }).catch((error: unknown) => {
      if (!(error instanceof VercelError) || error.reason !== "conflict") throw error;
      created = false;
    });
    if (created) await this.holdProduction(token, scope, name);
    if (framework) await this.api(token, "PATCH", project, { framework });
  }

  private async holdProduction(token: string, scope: string, name: string): Promise<void> {
    const data = Buffer.from(PLACEHOLDER_PAGE);
    const sha = createHash("sha1").update(data).digest("hex");
    await this.api(token, "POST", `/v2/files${scope}`, new Uint8Array(data), { "x-vercel-digest": sha, "content-type": "application/octet-stream" });
    const query = `${scope ? `${scope}&` : "?"}skipAutoDetectionConfirmation=1`;
    await this.api(token, "POST", `/v13/deployments${query}`, { name, project: name, target: "production", files: [{ file: "index.html", sha, size: data.length }], projectSettings: { framework: null } });
  }

  /** Sets the project's variables, encrypted, replacing the ones that already exist for the same target. */
  async setEnv(token: string, teamId: string | undefined, name: string, variables: readonly EnvVariable[]): Promise<void> {
    if (variables.length === 0) return;
    const scope = teamId ? `&teamId=${encodeURIComponent(teamId)}` : "";
    const body = variables.map(({ key, value, target }) => ({ key, value, type: "encrypted", target: [target] }));
    const answer = EnvAnswer.parse(await this.api(token, "POST", `/v10/projects/${encodeURIComponent(name)}/env?upsert=true${scope}`, body));
    if (answer.failed?.length) throw new VercelError("rejected");
  }

  /**
   * Adds a host its owner registered elsewhere to the project and says which DNS records it needs: an A
   * record, or a CNAME for a `www`, plus a TXT when another Vercel account already uses the domain.
   * `redirect` makes the host send its visitors to another host of the project. Asking again only reads.
   */
  async addHost(token: string, teamId: string | undefined, name: string, host: string, redirect?: string): Promise<HostState> {
    const scope = teamId ? `teamId=${encodeURIComponent(teamId)}` : "";
    const project = `/projects/${encodeURIComponent(name)}/domains`;
    const added = await this.api(token, "POST", `/v10${project}?${scope}`, { name: host, ...(redirect ? { redirect, redirectStatusCode: 308 } : {}) }).catch((error: unknown) => {
      if (!(error instanceof VercelError) || error.reason !== "conflict") throw error;
      return this.api(token, "GET", `/v9${project}/${encodeURIComponent(host)}?${scope}`).catch(() => {
        throw new VercelError("conflict", 409);
      });
    });
    const domain = ProjectDomain.parse(added);
    const config = DomainConfig.parse(await this.api(token, "GET", `/v6/domains/${encodeURIComponent(host)}/config?projectIdOrName=${encodeURIComponent(name)}&${scope}`));
    const target = host.startsWith("www.") ? { type: "CNAME" as const, value: preferred(config.recommendedCNAME) ?? "cname.vercel-dns.com" } : { type: "A" as const, value: preferred(config.recommendedIPv4) ?? "76.76.21.21" };
    const proofs = (domain.verification ?? []).filter((proof) => proof.type === "TXT").map((proof) => ({ type: "TXT" as const, host: proof.domain, value: proof.value }));
    return { host, ready: domain.verified && Boolean(config.configuredBy), records: [{ ...target, host }, ...proofs] };
  }

  /** Points the project's production hosts at an earlier production deployment, without building it again. */
  async promote(token: string, teamId: string | undefined, name: string, deployment: string): Promise<void> {
    const scope = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
    const project = Project.parse(await this.api(token, "GET", `/v9/projects/${encodeURIComponent(name)}${scope}`));
    await this.api(token, "POST", `/v10/projects/${encodeURIComponent(project.id)}/promote/${encodeURIComponent(deployment)}${scope}`);
  }

  /** Deletes the project with every deployment, host and variable it has; one that is already gone is done. */
  async deleteProject(token: string, teamId: string | undefined, name: string): Promise<void> {
    const scope = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
    await this.api(token, "DELETE", `/v9/projects/${encodeURIComponent(name)}${scope}`).catch((error: unknown) => {
      if (!(error instanceof VercelError) || error.reason !== "not_found") throw error;
    });
  }

  /**
   * Stops a project's production site from answering (visitors get Vercel's 503 «paused» page) or lets
   * it answer again. Nothing of the project is deleted and its review versions keep working.
   */
  async pause(token: string, teamId: string | undefined, name: string, paused: boolean): Promise<void> {
    const scope = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
    const { id } = Project.parse(await this.api(token, "GET", `/v9/projects/${encodeURIComponent(name)}${scope}`));
    await this.api(token, "POST", `/v1/projects/${encodeURIComponent(id)}/${paused ? "pause" : "unpause"}${scope}`);
  }

  /** Whether `url` serves a page to anyone on the Internet, waiting up to three minutes for its DNS and certificate. */
  async answers(url: string): Promise<boolean> {
    for (let attempt = 0; attempt < ANSWER_TRIES; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      try {
        const response = await this.fetchFn(url, { redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (response.status < 400) return true;
      } catch {
        continue;
      }
    }
    return false;
  }

  /** Points `host` at the project; a host that another project already holds is a conflict. */
  private async attach(token: string, scope: string, name: string, host: string): Promise<void> {
    const domains = `/v10/projects/${encodeURIComponent(name)}/domains`;
    try {
      await this.api(token, "POST", `${domains}?${scope}`, { name: host });
    } catch (error) {
      if (!(error instanceof VercelError) || error.reason !== "conflict") throw error;
      await this.api(token, "GET", `/v9/projects/${encodeURIComponent(name)}/domains/${encodeURIComponent(host)}?${scope}`).catch(() => {
        throw new VercelError("conflict", 409);
      });
    }
  }

  private async api(token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(`${API}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}), ...headers },
        ...(body ? { body: body instanceof Uint8Array ? body : JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new VercelError("unavailable");
    }
    if (!response.ok) throw new VercelError(failure(response.status), response.status);
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : undefined;
  }
}
