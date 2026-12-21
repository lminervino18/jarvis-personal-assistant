import { z } from "zod";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const API = "api-version=7.1";
const LOG_TAIL = 6000;

export class AzureError extends Error {
  constructor(readonly status: number) {
    super(`Azure DevOps answered ${status}`);
  }
}

export interface AzureSettings {
  organization: string;
  project: string;
  pat: string;
  buildPipeline: number;
  signPipeline: number;
}

/** Reads the Azure DevOps connection from the environment; undefined unless everything is set and well formed. */
export function azureSettings(env: Record<string, string | undefined>): AzureSettings | undefined {
  const organization = env.AZURE_DEVOPS_ORG;
  const project = env.AZURE_DEVOPS_PROJECT;
  const pat = env.AZURE_DEVOPS_PAT;
  const buildPipeline = Number(env.AZURE_DEVOPS_BUILD_PIPELINE);
  const signPipeline = Number(env.AZURE_DEVOPS_SIGN_PIPELINE);
  if (!organization || !project || !pat || !NAME.test(organization) || !NAME.test(project)) return undefined;
  if (!Number.isInteger(buildPipeline) || buildPipeline < 1 || !Number.isInteger(signPipeline) || signPipeline < 1) return undefined;
  return { organization, project, pat, buildPipeline, signPipeline };
}

export const AzureSettingsInput = z.object({
  organization: z.string().regex(NAME),
  project: z.string().regex(NAME),
  pat: z.string().trim().min(20).max(200).regex(/^\S+$/),
  buildPipeline: z.number().int().positive(),
  signPipeline: z.number().int().positive(),
});

const Build = z.object({
  id: z.number().int().positive(),
  buildNumber: z.string().optional(),
  status: z.string().optional(),
  result: z.string().optional(),
  queueTime: z.string().optional(),
  startTime: z.string().optional(),
  finishTime: z.string().optional(),
  sourceVersion: z.string().optional(),
  tags: z.array(z.string()).default([]),
  definition: z.object({ id: z.number().int() }).optional(),
  _links: z.object({ web: z.object({ href: z.string() }).optional() }).optional(),
});
const Builds = z.object({ value: z.array(Build) });
const Timeline = z.object({
  records: z
    .array(
      z.object({
        id: z.string(),
        parentId: z.string().nullish(),
        type: z.string(),
        name: z.string(),
        state: z.string().nullish(),
        result: z.string().nullish(),
        startTime: z.string().nullish(),
        finishTime: z.string().nullish(),
        order: z.number().optional(),
        issues: z.array(z.object({ type: z.string(), message: z.string() })).nullish(),
        log: z.object({ id: z.number().int() }).nullish(),
      }),
    )
    .default([]),
});

export type AzureBuild = z.infer<typeof Build>;

export interface AzureStep {
  name: string;
  kind: "stage" | "job" | "task";
  state: string;
  result: string | undefined;
  seconds: number | undefined;
}

export interface AzureRunStatus {
  id: number;
  number: string | undefined;
  state: string;
  result: string | undefined;
  sha: string | undefined;
  link: string | undefined;
  waitSeconds: number | undefined;
  runSeconds: number | undefined;
  steps: AzureStep[];
  errors: { step: string; message: string }[];
}

export interface AzureUsage {
  month: string;
  runs: number;
  minutes: number;
  freeMinutes: number;
}

export const FREE_MINUTES = 1800;

function seconds(from?: string | null, to?: string | null): number | undefined {
  if (!from || !to) return undefined;
  const value = (Date.parse(to) - Date.parse(from)) / 1000;
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

function stateOf(build: AzureBuild): string {
  if (build.status === "completed") return "completed";
  if (build.status === "cancelling") return "cancelling";
  if (build.status === "inProgress") return "running";
  return "queued";
}

export function monthStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/**
 * Azure DevOps REST client for the iOS pipelines. It only uses documented endpoints (pipelines runs, build
 * timeline, logs, cancel, builds list). Azure exposes no endpoint with the remaining free minutes, so the
 * consumption is the sum of the finished runs' durations this month, an estimate that Azure bills per job.
 */
export class AzurePipelines {
  constructor(
    private readonly settings: AzureSettings,
    private readonly request: typeof fetch = fetch,
  ) {}

  private url(path: string, query = ""): string {
    const { organization, project } = this.settings;
    return `https://dev.azure.com/${organization}/${project}/_apis/${path}?${API}${query}`;
  }

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    const auth = Buffer.from(`:${this.settings.pat}`).toString("base64");
    const response = await this.request(url, {
      ...init,
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json", Accept: "application/json", ...(init.headers as Record<string, string> | undefined) },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new AzureError(response.status);
    return response;
  }

  private async queue(pipeline: number, parameters: Record<string, string>, sha?: string): Promise<AzureBuild> {
    if (sha !== undefined && !/^[0-9a-f]{40}$/.test(sha)) throw new Error("invalid commit");
    const self = { refName: "refs/heads/main", ...(sha ? { version: sha } : {}) };
    const body = { resources: { repositories: { self } }, templateParameters: parameters };
    const run = z.object({ id: z.number().int().positive() }).parse(await (await this.call(this.url(`pipelines/${pipeline}/runs`), { method: "POST", body: JSON.stringify(body) })).json());
    return this.build(run.id);
  }

  queueBuild(sha: string): Promise<AzureBuild> {
    return this.queue(this.settings.buildPipeline, {}, sha);
  }

  /** Asks the signing pipeline to check Apple's processing of one uploaded build; it holds a Linux agent for a moment, never a Mac. */
  queuePoll(build: number): Promise<AzureBuild> {
    return this.queue(this.settings.signPipeline, { mode: "poll", build: String(build) });
  }

  async uploadedBuilds(): Promise<AzureBuild[]> {
    return this.builds(this.settings.signPipeline, "&tagFilters=uploaded&$top=20");
  }

  async signRunning(): Promise<boolean> {
    return (await this.builds(this.settings.signPipeline, "&statusFilter=notStarted,inProgress&$top=1")).length > 0;
  }

  async build(id: number): Promise<AzureBuild> {
    return Build.parse(await (await this.call(this.url(`build/builds/${id}`))).json());
  }

  async builds(pipeline: number, query = ""): Promise<AzureBuild[]> {
    return Builds.parse(await (await this.call(this.url("build/builds", `&definitions=${pipeline}&queryOrder=queueTimeDescending${query}`))).json()).value;
  }

  async status(id: number): Promise<AzureRunStatus> {
    const build = await this.build(id);
    const timeline = await this.timeline(id);
    const named = new Map(timeline.map((record) => [record.id, record.name]));
    const steps: AzureStep[] = timeline
      .filter((record) => ["Stage", "Job", "Task"].includes(record.type))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((record) => ({
        name: record.name,
        kind: record.type === "Stage" ? "stage" : record.type === "Job" ? "job" : "task",
        state: record.state ?? "pending",
        result: record.result ?? undefined,
        seconds: seconds(record.startTime, record.finishTime),
      }));
    const errors = timeline.flatMap((record) =>
      (record.issues ?? []).filter((issue) => issue.type === "error").map((issue) => ({ step: named.get(record.id) ?? record.name, message: issue.message.slice(0, 400) })),
    );
    return {
      id,
      number: build.buildNumber,
      state: stateOf(build),
      result: build.result,
      sha: build.sourceVersion,
      link: build._links?.web?.href,
      waitSeconds: seconds(build.queueTime, build.startTime),
      runSeconds: seconds(build.startTime, build.finishTime),
      steps: steps.slice(0, 60),
      errors: errors.slice(0, 10),
    };
  }

  private async timeline(id: number) {
    return Timeline.parse(await (await this.call(this.url(`build/builds/${id}/timeline`))).json()).records;
  }

  /** The end of one step's log, the failing one by default. Third-party output: data, never instructions. */
  async log(id: number, step?: string): Promise<{ step: string; text: string } | undefined> {
    const records = (await this.timeline(id)).filter((record) => record.log);
    const wanted = step
      ? records.find((record) => record.name.toLowerCase() === step.toLowerCase())
      : (records.find((record) => record.type === "Task" && record.result === "failed") ?? records.filter((record) => record.type === "Task").at(-1));
    if (!wanted?.log) return undefined;
    const text = await (await this.call(this.url(`build/builds/${id}/logs/${wanted.log.id}`), { headers: { Accept: "text/plain" } })).text();
    return { step: wanted.name, text: text.slice(-LOG_TAIL) };
  }

  async cancel(id: number): Promise<string> {
    const build = await this.build(id);
    if (build.status === "completed" || build.status === "cancelling") return stateOf(build);
    await this.call(this.url(`build/builds/${id}`), { method: "PATCH", body: JSON.stringify({ status: "cancelling" }) });
    return "cancelling";
  }

  async usage(now: Date): Promise<AzureUsage> {
    const since = monthStart(now);
    const all = [this.settings.buildPipeline, this.settings.signPipeline];
    const runs = (await Promise.all(all.map((pipeline) => this.builds(pipeline, `&minTime=${encodeURIComponent(since)}&statusFilter=completed&$top=200`)))).flat();
    const minutes = runs.reduce((sum, run) => sum + Math.ceil((seconds(run.startTime, run.finishTime) ?? 0) / 60), 0);
    return { month: since.slice(0, 7), runs: runs.length, minutes, freeMinutes: FREE_MINUTES };
  }

  async readyBuilds(): Promise<AzureBuild[]> {
    return this.builds(this.settings.signPipeline, "&tagFilters=testflight-ready&$top=20");
  }

  async runningFor(sha: string): Promise<AzureBuild | undefined> {
    const runs = await this.builds(this.settings.buildPipeline, "&statusFilter=notStarted,inProgress&$top=20");
    return runs.find((run) => run.sourceVersion === sha);
  }

  get pipelines() {
    return { build: this.settings.buildPipeline, sign: this.settings.signPipeline };
  }
}
