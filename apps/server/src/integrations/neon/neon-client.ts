import { z } from "zod";
import { ProviderError, providerCall } from "../provider-api.js";

const API = "https://console.neon.tech/api/v2";
/** São Paulo: the region closest to the studio's customers. */
export const NEON_REGION = "aws-sa-east-1";
const PG_VERSION = 17;
const BUSY_TRIES = 20;
const BUSY_WAIT_MS = process.env.VITEST ? 0 : 3_000;

/** What Neon names the first role and database of a project made without asking for others. */
const ROLE = "neondb_owner";
const DATABASE = "neondb";

const Auth = z.object({ account_id: z.string().min(1), auth_method: z.string() });
const Project = z.object({ id: z.string().min(1), name: z.string() });
const Branch = z.object({ id: z.string().min(1), name: z.string(), default: z.boolean().optional(), logical_size: z.number().optional() });
const Created = z.object({ project: Project });
const Projects = z.object({ projects: z.array(Project) });
const Branches = z.object({ branches: z.array(Branch) });
const BranchCreated = z.object({ branch: Branch });
const Uri = z.object({ uri: z.string().startsWith("postgres") });
const Consumption = z.object({
  project: z.object({ compute_time_seconds: z.number().optional(), synthetic_storage_size: z.number().optional(), data_transfer_bytes: z.number().optional(), consumption_period_start: z.string().optional() }),
});

/** What a project has used since Neon last started counting: figures to watch a plan's limits with, not to bill. */
export interface DatabaseUsage {
  computeSeconds: number;
  storageBytes: number;
  transferBytes: number;
  since?: string;
}

/** The Neon calls that give each product a Postgres of its own, with an organization's API key. */
export class NeonClient {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  /** The organization a key belongs to. A personal key is refused: its projects would land outside the organization. */
  async organization(key: string): Promise<string> {
    const auth = Auth.parse(await this.api(key, "GET", "/auth"));
    if (auth.auth_method !== "api_key_org") throw new ProviderError("neon", "rejected");
    return auth.account_id;
  }

  /** The project with exactly that name, made in São Paulo when it is missing. */
  async ensureProject(key: string, name: string): Promise<string> {
    const { projects } = Projects.parse(await this.api(key, "GET", `/projects?search=${encodeURIComponent(name)}&limit=100`));
    const found = projects.find((project) => project.name === name);
    if (found) return found.id;
    return Created.parse(await this.api(key, "POST", "/projects", { project: { name, region_id: NEON_REGION, pg_version: PG_VERSION } })).project.id;
  }

  /** The branch the project was made with, which production reads. */
  async defaultBranch(key: string, project: string): Promise<string> {
    const { branches } = Branches.parse(await this.api(key, "GET", `/projects/${encodeURIComponent(project)}/branches`));
    const found = branches.find((branch) => branch.default) ?? branches[0];
    if (!found) throw new ProviderError("neon", "not_found");
    return found.id;
  }

  /** The branch with that name, made from the default one with a computer of its own when it is missing. */
  async ensureBranch(key: string, project: string, name: string): Promise<string> {
    const path = `/projects/${encodeURIComponent(project)}/branches`;
    const { branches } = Branches.parse(await this.api(key, "GET", path));
    const found = branches.find((branch) => branch.name === name);
    if (found) return found.id;
    return BranchCreated.parse(await this.api(key, "POST", path, { branch: { name }, endpoints: [{ type: "read_write" }] })).branch.id;
  }

  /** The address a product connects to a branch with; `pooled` is the one a serverless function uses. */
  async connectionUri(key: string, project: string, branch: string, pooled: boolean): Promise<string> {
    const query = new URLSearchParams({ branch_id: branch, role_name: ROLE, database_name: DATABASE, pooled: String(pooled) });
    return Uri.parse(await this.api(key, "GET", `/projects/${encodeURIComponent(project)}/connection_uri?${query.toString()}`)).uri;
  }

  async usage(key: string, project: string): Promise<DatabaseUsage> {
    const path = `/projects/${encodeURIComponent(project)}`;
    const { project: read } = Consumption.parse(await this.api(key, "GET", path));
    const { branches } = Branches.parse(await this.api(key, "GET", `${path}/branches`));
    return {
      computeSeconds: read.compute_time_seconds ?? 0,
      storageBytes: read.synthetic_storage_size || branches.reduce((sum, branch) => sum + (branch.logical_size ?? 0), 0),
      transferBytes: read.data_transfer_bytes ?? 0,
      ...(read.consumption_period_start ? { since: read.consumption_period_start } : {}),
    };
  }

  /** Neon keeps a deleted project for seven days before it is gone for good. */
  async deleteProject(key: string, project: string): Promise<void> {
    await this.api(key, "DELETE", `/projects/${encodeURIComponent(project)}`).catch((error: unknown) => {
      if (!(error instanceof ProviderError) || error.reason !== "not_found") throw error;
    });
  }

  /** Neon answers 423 while a project still runs an earlier operation, such as being made: the call waits and asks again. */
  private async api(key: string, method: string, path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await providerCall(this.fetchFn, { provider: "neon", url: `${API}${path}`, token: key, method, ...(body === undefined ? {} : { body }) });
      } catch (error) {
        if (!(error instanceof ProviderError) || error.status !== 423 || attempt >= BUSY_TRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
      }
    }
  }
}
