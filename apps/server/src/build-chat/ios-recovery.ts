import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";

const API = "https://api.github.com/repos/lminervino18/jarvis-personal-assistant";
const HEADERS = {
  Accept: "application/vnd.github+json",
  "User-Agent": "jarvis-server",
  "X-GitHub-Api-Version": "2022-11-28",
};
const waits = [30, 120, 360];
const id = z.number().int().positive();
const runs = z.object({
  workflow_runs: z.array(
    z.object({
      id,
      run_number: id,
      run_attempt: id,
      status: z.string(),
      conclusion: z.string().nullable(),
      updated_at: z.iso.datetime(),
    }),
  ),
});
const jobs = z.object({
  total_count: z.number().int().nonnegative(),
  jobs: z.array(
    z.object({
      id,
      name: z.string(),
      conclusion: z.string().nullable(),
      steps: z.array(z.unknown()).default([]),
    }),
  ),
});
const annotations = z.array(z.object({ message: z.string() }));

const retryState = z.object({
  key: z.string(),
  reason: z.string().optional(),
  expired: z.string().optional(),
  count: z.number().optional(),
  after: z.number().optional(),
});

function readRetry(file: string) {
  if (!existsSync(file)) return undefined;
  const raw = readFileSync(file, "utf8");
  try {
    return retryState.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

function started(steps: unknown[]): boolean {
  return steps.some(
    (step) => typeof step !== "object" || step === null || ("conclusion" in step && step.conclusion !== null && step.conclusion !== "skipped"),
  );
}

function persist(path: string, value: string) {
  writeFileSync(path + ".tmp", value);
  renameSync(path + ".tmp", path);
}

/** Retries failed iOS workflow jobs on main with bounded backoff when GitHub could not acquire a macOS runner. */
export function iosRecovery(
  file: string,
  token: () => string | undefined,
  notify: (message: string) => boolean,
  request = fetch,
  connectedAt = () => "",
) {
  let busy = false;
  const get = async (path: string) => {
    const res = await request(API + path, { headers: HEADERS, redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error("iOS status unavailable");
    return res.json() as Promise<unknown>;
  };
  const latest = async () => runs.parse(await get("/actions/workflows/ios.yml/runs?branch=main&per_page=1")).workflow_runs[0];
  return async (now: Date) => {
    if (busy) return;
    busy = true;
    try {
      const run = await latest();
      if (!run || run.status !== "completed" || !["failure", "cancelled"].includes(run.conclusion ?? "")) return;
      const key = run.id + "-" + run.run_attempt;
      if (existsSync(file) && readFileSync(file, "utf8") === key) return;
      const remember = () => persist(file, key);
      const pending = (reason: string) => notify("La versión " + run.run_number + " de iPhone quedó pendiente. " + reason);
      const retryFile = file + ".retry";
      const save = (state: { reason?: string; expired?: string; count?: number; after?: number }) =>
        persist(retryFile, JSON.stringify({ key, ...state }));
      const stop = (reason: string) => {
        if (pending(reason)) remember();
        else save({ reason });
      };
      const state = readRetry(retryFile);
      const retry = state?.key === key ? state : undefined;
      if (retry?.reason) return stop(retry.reason);
      if (retry?.after && now.getTime() < retry.after) return;
      const wait = waits[run.run_attempt - 1];
      if (wait !== undefined && now.getTime() - Date.parse(run.updated_at) < wait * 60_000) return;
      const path = "/actions/runs/" + run.id;
      const result = jobs.parse(await get(path + "/jobs"));
      const failed = result.jobs.filter((job) => job.conclusion !== "success");
      if (!failed.length || result.total_count !== result.jobs.length) return;
      for (const job of failed) {
        if (!["archive", "simulator"].includes(job.name) || started(job.steps) || !["cancelled", "failure"].includes(job.conclusion ?? "")) {
          if (run.conclusion === "cancelled") {
            remember();
            return;
          }
          return stop("Falló la compilación o la verificación. Hace falta revisar el resultado en GitHub.");
        }
        const notes = annotations.parse(await get("/check-runs/" + job.id + "/annotations"));
        if (!notes.some((note) => note.message.includes("The job was not acquired by Runner"))) {
          if (run.conclusion === "cancelled") {
            remember();
            return;
          }
          return stop("GitHub interrumpió las pruebas sin confirmar que faltara una Mac.");
        }
      }
      if (wait === undefined) return stop("GitHub siguió sin conseguir una Mac. Se agotaron los reintentos automáticos.");
      const current = await latest();
      if (
        current?.id !== run.id ||
        current.run_attempt !== run.run_attempt ||
        current.status !== "completed" ||
        current.conclusion !== run.conclusion
      ) {
        return;
      }
      const connection = connectedAt();
      const auth = retry?.expired === connection ? undefined : token();
      const reconnect = () => {
        const notice = file + ".notice";
        const noticeKey = key + ":" + connection;
        if (!existsSync(notice) || readFileSync(notice, "utf8") !== noticeKey) {
          if (pending("Conectá GitHub y voy a reintentar las pruebas.")) persist(notice, noticeKey);
        }
      };
      if (!auth) return reconnect();
      const response = await request(API + path + "/rerun-failed-jobs", {
        method: "POST",
        headers: { ...HEADERS, Authorization: "Bearer " + auth },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      }).catch(() => undefined);
      if (response?.status === 401) {
        save({ expired: connection });
        return reconnect();
      }
      if (
        !response ||
        response.status === 429 ||
        response.status >= 500 ||
        (response.status === 403 && (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0"))
      ) {
        const count = retry?.count ?? 0;
        const delay = waits[count];
        if (!delay) return stop("No pude confirmar el reintento después de varios intentos. Revisá GitHub Actions.");
        const seconds = Number(response?.headers.get("retry-after")) || 0;
        const reset = Number(response?.headers.get("x-ratelimit-reset")) || 0;
        save({ count: count + 1, after: Math.max(now.getTime() + Math.max(delay * 60, seconds) * 1000, reset * 1000) });
        return;
      }
      if (!response.ok) return stop("GitHub rechazó el reintento. Revisá la ejecución en GitHub Actions.");
      remember();
    } finally {
      busy = false;
    }
  };
}
