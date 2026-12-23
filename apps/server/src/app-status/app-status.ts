import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";

const API = "https://api.github.com/repos/";
const SOURCE = "lminervino18/jarvis-personal-assistant";
const SIGNING = "lminervino18/jarvis-signing";
const HEADERS = { Accept: "application/vnd.github+json", "User-Agent": "jarvis-server", "X-GitHub-Api-Version": "2022-11-28" };
const CACHE_MS = 45_000;
const RUNS_PER_WORKFLOW = 4;

export type StepState = "searching" | "testing" | "passed" | "failed" | "cancelled" | "waiting";

export interface JobView {
  name: string;
  state: StepState;
  since?: string;
}

export interface RunView {
  id: number;
  /** Which try of the run this is: a retry makes it 2, 3… */
  attempt: number;
  /** A finished run that never got a Mac, so none of its steps started. */
  noMac?: boolean;
  number: number;
  sha: string;
  title: string;
  branch: string;
  state: StepState;
  url: string;
  startedAt: string;
  updatedAt: string;
  jobs: JobView[];
}

export type Trouble = "limit" | "auth" | "unavailable";

/** The runs of one workflow, or why they could not be read: an empty list never means GitHub failed. */
export interface RunList {
  runs: RunView[];
  trouble?: Trouble;
}

/** One provider tried for the newest change, when GitHub or Azure could not build it. */
export interface BuildAttempt {
  provider: "github" | "azure";
  sha: string;
  at: string;
  note: string;
}

export interface AppStatus {
  attempts: BuildAttempt[];
  checkedAt: string;
  iphone: RunList;
  testflight?: RunList;
  checks: RunList;
  githubConnected: boolean;
}

const Job = z.object({
  name: z.string(),
  steps: z.array(z.object({ conclusion: z.string().nullable() })).default([]),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  runner_name: z.string().nullable().optional(),
});
const Run = z.object({
  id: z.number().int(),
  run_attempt: z.number().int().default(1),
  run_number: z.number().int(),
  head_sha: z.string(),
  head_branch: z.string().nullable(),
  display_title: z.string().default(""),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  html_url: z.string(),
  run_started_at: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
const Runs = z.object({ workflow_runs: z.array(Run) });
const Jobs = z.object({ jobs: z.array(Job) });

const JOB_NAMES: Record<string, string> = { simulator: "Pruebas en el simulador", archive: "Armado de la app" };

/** What a GitHub job is doing in the owner's terms: «searching» is queued with no Mac taken yet. */
export function jobState(status: string, conclusion: string | null): StepState {
  if (status === "completed") return conclusion === "success" || conclusion === "skipped" ? "passed" : conclusion === "cancelled" ? "cancelled" : "failed";
  if (status === "in_progress") return "testing";
  return "searching";
}

function runState(status: string | null, conclusion: string | null, jobs: JobView[]): StepState {
  if (status === "completed") return conclusion === "success" || conclusion === "skipped" || conclusion === "neutral" ? "passed" : conclusion === "cancelled" ? "cancelled" : "failed";
  if (jobs.some((job) => job.state === "testing")) return "testing";
  if (jobs.some((job) => job.state === "searching")) return "searching";
  return status === "in_progress" ? "testing" : "waiting";
}

type Fetch = typeof fetch;

function startedSteps(steps: { conclusion: string | null }[]): boolean {
  return steps.some((step) => step.conclusion !== null && step.conclusion !== "skipped");
}

/** Reads GitHub Actions for what is waiting on a Mac, being tested or signed, and what the checks of each change said. */
export class AppStatusSource {
  private cache?: { at: number; value: AppStatus };
  private inflight?: Promise<AppStatus>;

  constructor(
    private readonly token: () => string | undefined,
    private readonly fetchFn: Fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly attempts: () => BuildAttempt[] = () => [],
  ) {}

  read(): Promise<AppStatus> {
    if (this.cache && this.now() - this.cache.at < CACHE_MS) return Promise.resolve(this.cache.value);
    this.inflight ??= this.load().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  /** Runs the failed jobs of the newest iPhone run again; the owner's GitHub token is what allows it. */
  async retry(): Promise<"started" | "no_token" | "nothing_to_retry" | "refused"> {
    const auth = this.token();
    if (!auth) return "no_token";
    this.cache = undefined;
    const run = (await this.read()).iphone.runs[0];
    if (!run || !(run.state === "failed" || run.state === "cancelled")) return "nothing_to_retry";
    try {
      const response = await this.fetchFn(`${API}${SOURCE}/actions/runs/${run.id}/rerun-failed-jobs`, {
        method: "POST",
        headers: { ...HEADERS, Authorization: `Bearer ${auth}` },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 409 || response.status === 422) {
        this.cache = undefined;
        return "started";
      }
      if (!response.ok) return "refused";
    } catch {
      return "refused";
    }
    this.cache = undefined;
    return "started";
  }

  private async load(): Promise<AppStatus> {
    const auth = this.token();
    const [iphone, testflight, checks] = await Promise.all([
      this.workflow(SOURCE, "ios.yml", auth, true),
      auth ? this.workflow(SIGNING, "testflight.yml", auth, false) : Promise.resolve(undefined),
      this.workflow(SOURCE, "ci.yml", auth, false),
    ]);
    const value: AppStatus = {
      attempts: this.attempts(),
      checkedAt: new Date(this.now()).toISOString(),
      iphone,
      ...(testflight ? { testflight } : {}),
      checks,
      githubConnected: Boolean(auth),
    };
    this.cache = { at: this.now(), value };
    return value;
  }

  private async get<T>(url: string, schema: z.ZodType<T>, auth: string | undefined): Promise<{ data: T } | { trouble: Trouble }> {
    try {
      const response = await this.fetchFn(url, {
        headers: auth ? { ...HEADERS, Authorization: `Bearer ${auth}` } : HEADERS,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")) return { trouble: "limit" };
      if (response.status === 401 || response.status === 403 || response.status === 404) return { trouble: "auth" };
      if (!response.ok) return { trouble: "unavailable" };
      const parsed = schema.safeParse(await response.json());
      return parsed.success ? { data: parsed.data } : { trouble: "unavailable" };
    } catch {
      return { trouble: "unavailable" };
    }
  }

  private async workflow(repo: string, file: string, auth: string | undefined, withJobs: boolean): Promise<RunList> {
    const found = await this.get(`${API}${repo}/actions/workflows/${file}/runs?per_page=${RUNS_PER_WORKFLOW}`, Runs, auth);
    if ("trouble" in found) return { runs: [], trouble: found.trouble };
    const runs = await Promise.all(
      found.data.workflow_runs.map(async (run, index): Promise<RunView> => {
        const live = run.status !== "completed";
        const failed = !live && run.conclusion !== "success" && index === 0;
        const detail = withJobs && (live || failed) ? await this.get(`${API}${repo}/actions/runs/${run.id}/jobs?per_page=20`, Jobs, auth) : undefined;
        const unfinished = failed && detail !== undefined && "data" in detail ? detail.data.jobs.filter((job) => job.conclusion !== "success") : [];
        const noMac = unfinished.length > 0 && unfinished.every((job) => !startedSteps(job.steps));
        const jobs = (detail && "data" in detail ? detail.data.jobs : []).map((job): JobView => {
          const state = jobState(job.status, job.conclusion);
          return { name: JOB_NAMES[job.name] ?? job.name, state, ...(state === "searching" ? { since: job.created_at } : {}) };
        });
        return {
          id: run.id,
          attempt: run.run_attempt,
          ...(noMac ? { noMac } : {}),
          number: run.run_number,
          sha: run.head_sha.slice(0, 7),
          title: run.display_title.slice(0, 120),
          branch: run.head_branch ?? "",
          state: runState(run.status, run.conclusion, jobs),
          url: run.html_url,
          startedAt: run.run_started_at ?? run.created_at,
          updatedAt: run.updated_at,
          jobs,
        };
      }),
    );
    return { runs };
  }
}

/** Configuración's «App» section: the iPhone tests, their signing and the checks of each change. */
export function registerAppStatusRoutes(app: FastifyInstance, helpers: RouteHelpers, source: AppStatusSource): void {
  app.get("/api/app/status", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return source.read();
  });
  app.post("/api/app/retry", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const result = await source.retry();
    if (result === "started") return source.read();
    return reply.code(result === "refused" ? 502 : 409).send({ error: result });
  });
}
