import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

const API = "https://api.github.com";
const WORKFLOW = "ci.yml";
const POLL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_DETAIL_LINES = 12;
const MAX_LINE_CHARS = 200;

/** What GitHub Actions concluded for a commit: passed, failed with what explains it, or nothing yet when time ran out. */
export type CiOutcome = { status: "passed" } | { status: "failed"; details: string } | { status: "timeout" };

export interface CiChecks {
  wait(commit: string, timeoutMs: number): Promise<CiOutcome>;
}

const Runs = z.object({
  workflow_runs: z.array(z.object({ id: z.number(), status: z.string().nullable(), conclusion: z.string().nullable(), html_url: z.string() })),
});
type Run = z.infer<typeof Runs>["workflow_runs"][number];

const Jobs = z.object({
  jobs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      conclusion: z.string().nullable(),
      steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })).default([]),
    }),
  ),
});

const Annotations = z.array(z.object({ path: z.string(), start_line: z.number().nullable(), annotation_level: z.string().nullable(), message: z.string() }));

/** The `owner/name` of a GitHub repository, read from its clone URL. */
export function githubRepo(url: string): string {
  const match = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
  if (!match) throw new Error("not a GitHub repository URL");
  return match[1] as string;
}

/**
 * Waits for the `ci` workflow of a pushed commit through GitHub's public API, with no token: the
 * repository is public. A failed run answers its failed steps and the error annotations (lint,
 * type and test failures with file and line), so whoever asked can fix the change.
 */
export class GithubActions implements CiChecks {
  constructor(
    private readonly repo: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly pause: (ms: number) => Promise<unknown> = sleep,
    private readonly now: () => number = Date.now,
  ) {}

  async wait(commit: string, timeoutMs: number): Promise<CiOutcome> {
    const deadline = this.now() + timeoutMs;
    for (;;) {
      const run = await this.latestRun(commit);
      if (run?.status === "completed") return run.conclusion === "success" ? { status: "passed" } : { status: "failed", details: await this.failure(run) };
      if (this.now() + POLL_MS > deadline) return { status: "timeout" };
      await this.pause(POLL_MS);
    }
  }

  private async latestRun(commit: string): Promise<Run | undefined> {
    const runs = await this.get(`/repos/${this.repo}/actions/workflows/${WORKFLOW}/runs?head_sha=${commit}&event=push&per_page=5`, Runs);
    return runs?.workflow_runs[0];
  }

  private async failure(run: Run): Promise<string> {
    const lines: string[] = [];
    const jobs = (await this.get(`/repos/${this.repo}/actions/runs/${run.id}/jobs?per_page=50`, Jobs))?.jobs ?? [];
    for (const job of jobs.filter((candidate) => candidate.conclusion === "failure")) {
      for (const step of job.steps.filter((candidate) => candidate.conclusion === "failure")) lines.push(`${job.name} › ${step.name}`);
      const annotations = (await this.get(`/repos/${this.repo}/check-runs/${job.id}/annotations?per_page=50`, Annotations)) ?? [];
      for (const note of annotations.filter((candidate) => candidate.annotation_level === "failure" && candidate.path !== ".github")) {
        lines.push(`${note.path}${note.start_line ? `:${note.start_line}` : ""} ${note.message.split("\n").slice(0, 2).join(" ")}`);
      }
    }
    if (lines.length === 0) lines.push(run.conclusion === "cancelled" ? "La comprobación se canceló." : "Falló la comprobación.");
    return [run.html_url, ...[...new Set(lines)].slice(0, MAX_DETAIL_LINES).map((line) => line.slice(0, MAX_LINE_CHARS))].join("\n");
  }

  private async get<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
    try {
      const response = await this.fetchFn(`${API}${path}`, {
        headers: { accept: "application/vnd.github+json", "user-agent": "jarvis-publisher" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) return undefined;
      const parsed = schema.safeParse(await response.json());
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
}
