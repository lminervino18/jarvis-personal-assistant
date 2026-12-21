import { useEffect, useState } from "react";
import { RowIcon, StatusDot, type DotStatus } from "./SettingsParts.js";

type StepState = "searching" | "testing" | "passed" | "failed" | "cancelled" | "waiting";

interface JobView {
  name: string;
  state: StepState;
  since?: string;
}

export interface RunView {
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

/** `GET /api/app/status`: the iPhone tests, their signing and the checks of each change. */
export interface RunList {
  runs: RunView[];
  trouble?: "limit" | "auth" | "unavailable";
}

export interface AppStatusData {
  checkedAt: string;
  iphone: RunList;
  testflight?: RunList;
  checks: RunList;
  githubConnected: boolean;
}

const REFRESH_MS = 45_000;

const TROUBLE = {
  limit: "GitHub limitó las consultas por un rato. Conectá GitHub en Conexiones para evitarlo.",
  auth: "GitHub no me dejó ver esto. Volvé a conectar GitHub en Conexiones.",
  unavailable: "No pude consultar GitHub ahora. Se reintenta solo.",
};

const LABEL: Record<StepState, string> = {
  searching: "Buscando una Mac",
  testing: "Probando",
  passed: "Listo",
  failed: "Falló",
  cancelled: "Cancelado",
  waiting: "En cola",
};

const DOT: Record<StepState, DotStatus> = { searching: "warning", testing: "warning", passed: "on", failed: "off", cancelled: "idle", waiting: "idle" };

async function fetchStatus(): Promise<AppStatusData | undefined> {
  const response = await fetch("/api/app/status", { credentials: "same-origin" }).catch(() => undefined);
  if (!response?.ok) return undefined;
  return (await response.json().catch(() => undefined)) as AppStatusData | undefined;
}

/** How long ago, in the owner's words: «hace 3 min», «hace 2 h». */
export function ago(iso: string, now = new Date()): string {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "recién";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `hace ${hours} h` : `hace ${Math.round(hours / 24)} d`;
}

/** The one line that says what a run is doing: waiting for a Mac says since when. */
export function runDetail(run: RunView, now = new Date()): string {
  const searching = run.jobs.find((job) => job.state === "searching" && job.since);
  if (run.state === "searching" && searching?.since) return `${LABEL.searching} desde ${ago(searching.since, now)}`;
  if (run.state === "passed" || run.state === "failed" || run.state === "cancelled") return `${LABEL[run.state]} ${ago(run.updatedAt, now)}`;
  return `${LABEL[run.state]} · empezó ${ago(run.startedAt, now)}`;
}

function Runs({ list, empty, now }: { list: RunList; empty: string; now: Date }) {
  const { runs } = list;
  if (list.trouble) return <p className="group-footer">{TROUBLE[list.trouble]}</p>;
  if (runs.length === 0) return <p className="group-footer">{empty}</p>;
  return (
    <>
      {runs.map((run) => (
        <a key={run.number} className="row" href={run.url} target="_blank" rel="noreferrer">
          <span className="row-lead">
            <span className="row-name">
              {run.title || `Versión ${run.number}`}
              <StatusDot status={DOT[run.state]} label={LABEL[run.state]} />
            </span>
          </span>
          <span className="row-value">
            #{run.number} · {runDetail(run, now)}
          </span>
        </a>
      ))}
      {runs.flatMap((run) => run.jobs.filter((job) => job.state !== "passed").map((job) => <p key={`${run.number}-${job.name}`} className="group-footer">{`#${run.number} · ${job.name}: ${LABEL[job.state]}`}</p>))}
    </>
  );
}

/** Configuración › App: whether a change waits for a Mac to be tested, is being tested or signed, and how it ended. */
export function AppStatusGroup({ initialStatus }: { initialStatus?: AppStatusData } = {}) {
  const [status, setStatus] = useState<AppStatusData | "loading" | "failed">(initialStatus ?? "loading");

  useEffect(() => {
    if (initialStatus) return;
    let alive = true;
    const load = () => void fetchStatus().then((next) => alive && setStatus((current) => next ?? (typeof current === "string" ? "failed" : current)));
    load();
    const timer = setInterval(() => document.visibilityState === "visible" && load(), REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [initialStatus]);

  if (status === "loading") return <p className="group-footer">Mirando GitHub…</p>;
  if (status === "failed") return <p className="group-footer">No pude consultar GitHub. Se reintenta solo.</p>;
  const now = new Date();
  return (
    <>
      <div className="group">
        <div className="row">
          <span className="row-lead">
            <RowIcon glyph="phone" tone="green" />
            <span>Pruebas del iPhone (en una Mac de GitHub)</span>
          </span>
        </div>
        <Runs list={status.iphone} empty="Ningún cambio de la app esperó pruebas todavía." now={now} />
      </div>
      {status.testflight && (
        <div className="group">
          <div className="row">
            <span className="row-lead">
              <RowIcon glyph="devices" tone="blue" />
              <span>Firma y TestFlight</span>
            </span>
          </div>
          <Runs list={status.testflight} empty="Todavía no se firmó ninguna versión." now={now} />
        </div>
      )}
      <div className="group">
        <div className="row">
          <span className="row-lead">
            <RowIcon glyph="chip" tone="cyan" />
            <span>Chequeos de JARVIS</span>
          </span>
        </div>
        <Runs list={status.checks} empty="Sin chequeos recientes." now={now} />
        <p className="group-footer">
          Se actualiza solo mientras está abierta.{status.githubConnected ? "" : " Conectá GitHub en Conexiones para ver también la firma."}
        </p>
      </div>
    </>
  );
}
