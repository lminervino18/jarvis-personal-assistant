import { useEffect, useState } from "react";
import { GlyphIcon, glyphPath } from "../activity/glyphs.js";
import { safeHref } from "../format.js";
import { RowIcon, type RowTone } from "./SettingsParts.js";

type StepState = "searching" | "testing" | "passed" | "failed" | "cancelled" | "waiting";

export interface RunView {
  number: number;
  sha: string;
  title: string;
  branch: string;
  state: StepState;
  url: string;
  startedAt: string;
  updatedAt: string;
  jobs: { name: string; state: StepState; since?: string }[];
}

export interface RunList {
  runs: RunView[];
  trouble?: "limit" | "auth" | "unavailable";
}

/** `GET /api/app/status`: the iPhone tests and their signing, as GitHub reports them. */
export interface AppStatusData {
  checkedAt: string;
  iphone: RunList;
  testflight?: RunList;
  checks: RunList;
  githubConnected: boolean;
}

export type Stage = "idle" | "searching" | "testing" | "signing" | "done" | "failed";

export interface AppSummary {
  stage: Stage;
  title: string;
  detail: string;
  tone: RowTone;
  /** The steps of the way, shown while the change is on it or when it stopped. */
  steps: { label: string; state: "done" | "current" | "failed" | "todo" }[];
  link?: string;
  run?: RunView;
}

const REFRESH_MS = 45_000;
const SIGN_START_MS = 30 * 60_000;
const TROUBLE = {
  limit: "GitHub limitó las consultas por un rato. Probá de nuevo en unos minutos.",
  auth: "GitHub no me dejó ver el estado. Volvé a conectar GitHub en Conexiones.",
  unavailable: "No pude consultar GitHub ahora. Se reintenta solo.",
};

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

/** A commit title without its type: «feat(ios): add the widget» as «Add the widget». */
export function plainTitle(title: string): string {
  const text = title.replace(/^\w+(\([^)]*\))?!?:\s*/, "").trim();
  return text ? text[0]!.toUpperCase() + text.slice(1) : "Cambio de la app";
}

const WAYS = ["Esperar una Mac", "Probar el cambio", "Firmar para TestFlight", "Listo"] as const;

function way(position: number, failed: boolean, signing: boolean): AppSummary["steps"] {
  const labels = signing ? WAYS : WAYS.filter((label) => label !== "Firmar para TestFlight");
  return labels.map((label, index) => ({ label, state: index < position ? "done" : index === position ? (failed ? "failed" : "current") : "todo" }));
}

/** What to tell the owner about his latest change to the app, in one sentence and the steps it is on. */
export function summarize(status: AppStatusData, now = new Date()): AppSummary {
  const signing = status.githubConnected && Boolean(status.testflight);
  const run = status.iphone.runs[0];
  if (status.iphone.trouble) return { stage: "idle", title: "No pude ver el estado", detail: TROUBLE[status.iphone.trouble], tone: "gray", steps: [] };
  if (!run) return { stage: "idle", title: "Sin cambios en la app", detail: "Cuando cambies algo de la app, acá vas a ver cómo avanza hasta tu iPhone.", tone: "gray", steps: [] };
  const version = `la versión ${run.number}`;
  const name = `La versión ${run.number}`;
  const lastStep = signing ? 3 : 2;
  const base = { run, link: run.url };
  if (run.state === "searching" || run.state === "waiting") {
    const since = run.jobs.find((job) => job.since)?.since ?? run.startedAt;
    return { ...base, stage: "searching", title: "Esperando una Mac", detail: `GitHub busca una Mac libre para probar tu cambio. Espera ${ago(since, now)}.`, tone: "orange", steps: way(0, false, signing) };
  }
  if (run.state === "testing") return { ...base, stage: "testing", title: "Probando tu cambio", detail: `Una Mac está probando ${version} ahora mismo.`, tone: "cyan", steps: way(1, false, signing) };
  if (run.state === "failed") return { ...base, stage: "failed", title: "Algo falló", detail: `${name} no pasó las pruebas (${ago(run.updatedAt, now)}).`, tone: "red", steps: way(1, true, signing) };
  if (run.state === "cancelled") return { ...base, stage: "failed", title: "Se canceló", detail: `Las pruebas de ${version} se cortaron (${ago(run.updatedAt, now)}). Se reintentan solas.`, tone: "orange", steps: way(1, true, signing) };
  const sign = status.testflight?.trouble ? undefined : status.testflight?.runs[0];
  if (signing && sign && sign.startedAt >= run.startedAt) {
    if (sign.state === "searching" || sign.state === "testing" || sign.state === "waiting") return { ...base, stage: "signing", title: "Firmando para TestFlight", detail: `${name} pasó las pruebas y se está firmando.`, tone: "cyan", steps: way(2, false, signing), link: sign.url };
    if (sign.state === "failed" || sign.state === "cancelled") return { ...base, stage: "failed", title: "No se pudo firmar", detail: `${name} pasó las pruebas, pero la firma no terminó (${ago(sign.updatedAt, now)}).`, tone: "red", steps: way(2, true, signing), link: sign.url };
    return { ...base, stage: "done", title: "Todo al día", detail: `${name} pasó las pruebas y se firmó (${ago(sign.updatedAt, now)}).`, tone: "green", steps: way(lastStep + 1, false, signing) };
  }
  const waitingSign = signing && sign && now.getTime() - new Date(run.updatedAt).getTime() < SIGN_START_MS;
  if (waitingSign) return { ...base, stage: "signing", title: "Preparando la firma", detail: `${name} pasó las pruebas. En unos minutos empieza la firma para TestFlight.`, tone: "cyan", steps: way(2, false, signing) };
  return { ...base, stage: "done", title: "Todo al día", detail: `${name} pasó las pruebas (${ago(run.updatedAt, now)}).`, tone: "green", steps: way(lastStep + 1, false, signing) };
}

const WORDS: Record<StepState, string> = { searching: "Esperando Mac", testing: "Probando", passed: "Listo", failed: "Falló", cancelled: "Cancelado", waiting: "En cola" };
const WORD_TONE: Record<StepState, string> = { searching: "orange", testing: "cyan", passed: "green", failed: "red", cancelled: "gray", waiting: "gray" };

function Steps({ steps }: { steps: AppSummary["steps"] }) {
  return (
    <ol className="project-steps" aria-label="Pasos">
      {steps.map((step) => (
        <li key={step.label} data-state={step.state}>
          <span className="project-mark" aria-hidden="true">
            {step.state === "done" && <GlyphIcon path={glyphPath("check")} size={12} />}
            {step.state === "failed" && <GlyphIcon path={glyphPath("cross")} size={12} />}
          </span>
          <span className="project-step-label">{step.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** Configuración › App: where the owner's latest change to the iPhone app is on its way, in plain words. */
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

  if (status === "loading") return <p className="group-footer">Mirando cómo va tu app…</p>;
  if (status === "failed") return <p className="group-footer">No pude consultar el estado. Se reintenta solo.</p>;
  const now = new Date();
  const summary = summarize(status, now);
  const href = summary.link ? safeHref(summary.link) : undefined;
  const earlier = status.iphone.runs.slice(1, 4);
  return (
    <>
      <div className="group app-hero" data-stage={summary.stage}>
        <div className="app-hero-head">
          <RowIcon glyph="phone" tone={summary.tone} />
          <div>
            <h4>{summary.title}</h4>
            <p>{summary.detail}</p>
          </div>
        </div>
        {summary.run && summary.stage !== "done" && <p className="app-hero-change">{plainTitle(summary.run.title)}</p>}
        {summary.steps.length > 0 && summary.stage !== "done" && <Steps steps={summary.steps} />}
        {href && summary.stage !== "idle" && (
          <a className="tone-pill" data-tone={summary.stage === "failed" ? "red" : "cyan"} href={href} target="_blank" rel="noopener noreferrer">
            <GlyphIcon path={glyphPath("open")} size={15} />
            {summary.stage === "failed" ? "Ver qué pasó" : "Ver en GitHub"}
          </a>
        )}
      </div>
      {earlier.length > 0 && (
        <div className="group">
          <p className="group-title">Versiones anteriores</p>
          {earlier.map((run) => (
            <a key={run.number} className="row" href={safeHref(run.url) ?? "#"} target="_blank" rel="noopener noreferrer">
              <span className="row-name">{plainTitle(run.title)}</span>
              <span className="row-value" data-tone={WORD_TONE[run.state]}>
                {WORDS[run.state]} · {ago(run.updatedAt, now)}
              </span>
            </a>
          ))}
        </div>
      )}
      <p className="group-footer">Se actualiza sola mientras está abierta.{status.githubConnected ? "" : " Conectá GitHub en Conexiones para ver también la firma."}</p>
    </>
  );
}
