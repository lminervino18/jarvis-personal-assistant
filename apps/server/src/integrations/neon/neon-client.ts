import { z } from "zod";
import { ProviderError, providerCall } from "../provider-api.js";

const API = "https://console.neon.tech/api/v2";
/** São Paulo: the region closest to the studio's customers. */
export const NEON_REGION = "aws-sa-east-1";
const PG_VERSION = 17;

const Auth = z.object({ account_id: z.string().min(1), auth_method: z.string() });
const Project = z.object({ id: z.string().min(1), name: z.string() });
const Branch = z.object({ id: z.string().min(1), name: z.string() });
const Created = z.object({ project: Project, branch: Branch, roles: z.array(z.object({ name: z.string() })).min(1), databases: z.array(z.object({ name: z.string() })).min(1) });
const Projects = z.object({ projects: z.array(Project) });
const Branches = z.object({ branches: z.array(Branch) });
const BranchCreated = z.object({ branch: Branch });
const Uri = z.object({ uri: z.string().startsWith("postgres") });

export interface NeonProject {
  id: string;
  /** The branch production reads, made with the project. */
  branch: string;
  role: string;
  database: string;
}

export interface NeonConnection {
  project: string;
  branch: string;
  role: string;
  database: string;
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

  async findProject(key: string, name: string): Promise<string | undefined> {
    const { projects } = Projects.parse(await this.api(key, "GET", `/projects?search=${encodeURIComponent(name)}&limit=100`));
    return projects.find((project) => project.name === name)?.id;
  }

  async createProject(key: string, name: string): Promise<NeonProject> {
    const created = Created.parse(await this.api(key, "POST", "/projects", { project: { name, region_id: NEON_REGION, pg_version: PG_VERSION } }));
    return { id: created.project.id, branch: created.branch.id, role: created.roles[0]!.name, database: created.databases[0]!.name };
  }

  /** The branch with that name, made from the project's first one with a computer of its own when it is missing. */
  async ensureBranch(key: string, project: string, name: string): Promise<string> {
    const path = `/projects/${encodeURIComponent(project)}/branches`;
    const { branches } = Branches.parse(await this.api(key, "GET", path));
    const found = branches.find((branch) => branch.name === name);
    if (found) return found.id;
    return BranchCreated.parse(await this.api(key, "POST", path, { branch: { name }, endpoints: [{ type: "read_write" }] })).branch.id;
  }

  /** The address a product connects with; `pooled` is the one a serverless function uses. */
  async connectionUri(key: string, { project, branch, role, database }: NeonConnection, pooled: boolean): Promise<string> {
    const query = new URLSearchParams({ branch_id: branch, role_name: role, database_name: database, pooled: String(pooled) });
    return Uri.parse(await this.api(key, "GET", `/projects/${encodeURIComponent(project)}/connection_uri?${query.toString()}`)).uri;
  }

  /** Neon keeps a deleted project for seven days before it is gone for good. */
  async deleteProject(key: string, project: string): Promise<void> {
    await this.api(key, "DELETE", `/projects/${encodeURIComponent(project)}`).catch((error: unknown) => {
      if (!(error instanceof ProviderError) || error.reason !== "not_found") throw error;
    });
  }

  private api(key: string, method: string, path: string, body?: unknown): Promise<unknown> {
    return providerCall(this.fetchFn, { provider: "neon", url: `${API}${path}`, token: key, method, ...(body === undefined ? {} : { body }) });
  }
}
