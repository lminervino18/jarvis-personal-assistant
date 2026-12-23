import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";

const SOURCE = "https://api.github.com/repos/lminervino18/jarvis-personal-assistant";
const SIGNING = "https://api.github.com/repos/lminervino18/jarvis-signing";
const HEADERS = {
  Accept: "application/vnd.github+json",
  "User-Agent": "jarvis-server",
  "X-GitHub-Api-Version": "2022-11-28",
};

const Runs = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number().int().positive(),
      run_number: z.number().int().positive(),
      head_sha: z.string().regex(/^[0-9a-f]{40}$/),
      status: z.string(),
      conclusion: z.string().nullable(),
    }),
  ),
});

export interface TestflightDispatch {
  build: number;
  status: number;
}

const Jobs = z.object({ jobs: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })) });
const BROKEN = new Set(["failure", "timed_out", "action_required"]);

/** The archive is what gets signed: a run whose simulator tests were cut short (cancelled, no Mac) still has it, but one with any job that failed does not go out. */
async function archiveBuilt(run: number, headers: Record<string, string>, request: typeof fetch): Promise<boolean> {
  const response = await request(`${SOURCE}/actions/runs/${run}/jobs?per_page=20`, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return false;
  const jobs = Jobs.parse(await response.json()).jobs;
  return jobs.some((job) => job.name === "archive" && job.conclusion === "success") && !jobs.some((job) => job.conclusion !== null && BROKEN.has(job.conclusion));
}

function retryLater(response: Response): boolean {
  const limited = response.status === 403 && (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0");
  return response.status === 401 || response.status === 429 || response.status >= 500 || limited;
}

/**
 * Sends the newest green iOS build of main to TestFlight as soon as it exists, instead of waiting for the
 * signing repository's schedule, which GitHub runs only every few hours. Each build is sent once; the signing
 * workflow still asks Apple first, so a build already uploaded is never signed twice. Returns what GitHub
 * answered when a build was sent, and nothing when there was nothing to send or it must be tried again.
 */
export function testflightRelease(file: string, token: () => string | undefined, request = fetch) {
  let busy = false;
  return async (): Promise<TestflightDispatch | undefined> => {
    const auth = token();
    if (busy || !auth) return undefined;
    busy = true;
    try {
      const headers = { ...HEADERS, Authorization: `Bearer ${auth}` };
      const runs = await request(`${SOURCE}/actions/workflows/ios.yml/runs?branch=main&per_page=1`, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (!runs.ok) return undefined;
      const run = Runs.parse(await runs.json()).workflow_runs[0];
      if (!run || run.status !== "completed") return undefined;
      if (run.conclusion !== "success" && !(await archiveBuilt(run.id, headers, request))) return undefined;
      if (existsSync(file) && readFileSync(file, "utf8") === String(run.id)) return undefined;
      const sent = await request(`${SIGNING}/actions/workflows/testflight.yml/dispatches`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ref: "main", inputs: { sha: run.head_sha, upload: "true" } }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if (retryLater(sent)) return undefined;
      writeFileSync(`${file}.tmp`, String(run.id));
      renameSync(`${file}.tmp`, file);
      return { build: run.run_number, status: sent.status };
    } finally {
      busy = false;
    }
  };
}
