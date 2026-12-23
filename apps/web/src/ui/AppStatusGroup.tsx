import { useEffect, useState } from "react";
import { GlyphIcon, glyphPath } from "../activity/glyphs.js";
import { safeHref } from "../format.js";
import { RowIcon, type RowTone } from "./SettingsParts.js";

type StepState = "searching" | "testing" | "passed" | "failed" | "cancelled" | "waiting";

export interface RunView {
  id: number;
  attempt: number;
  noMac?: boolean;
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

/** A provider JARVIS tried for the change when the other could not build it. */
export interface BuildAttempt {
  provider: "github" | "azure";
  sha: string;
  at: string;
  note: string;
}

/** `GET /api/app/status`: the iPhone tests and their signing, as GitHub reports them. */
export interface AppStatusData {
  attempts?: BuildAttempt[];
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
  /** The owner can run the failed tests again. */
  retry?: boolean;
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

const PROVIDERS = { github: "GitHub Actions", azure: "Azure Pipelines" } as const;

/** The providers tried for the newest change, in order, with how each went: «GitHub Actions (falló) → Azure Pipelines (pedido)». */
export function attemptsLine(status: AppStatusData): string | undefined {
  const run = status.iphone.runs[0];
  const tried = (status.attempts ?? []).filter((attempt) => run && attempt.sha === run.sha);
  if (tried.length === 0) return undefined;
  return `Probé con: ${tried.map((attempt) => `${PROVIDERS[attempt.provider]} (${attempt.note.replace(/^pedido a .*/, "pedido")})`).join(" → ")}.`;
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
    const again = run.attempt > 1 ? `Es el intento ${run.attempt}. ` : "";
    return { ...base, stage: "searching", title: "Esperando una Mac", detail: `${again}GitHub busca una Mac libre para probar tu cambio. Espera ${ago(since, now)}.`, tone: "orange", steps: way(0, false, signing) };
  }
  if (run.state === "testing") return { ...base, stage: "testing", title: run.attempt > 1 ? "Reintentando las pruebas" : "Probando tu cambio", detail: `Una Mac está probando ${version} ahora mismo${run.attempt > 1 ? ` (intento ${run.attempt})` : ""}.`, tone: "cyan", steps: way(1, false, signing) };
  const handedOver = (status.attempts ?? []).some((attempt) => attempt.sha === run.sha && attempt.provider === "azure" && attempt.note.startsWith("pedido"));
  if (handedOver && (run.state === "failed" || run.state === "cancelled")) {
    return { ...base, stage: "testing", title: "Probando con Azure", detail: `GitHub no pudo armar ${version}, así que la pedí a Azure Pipelines. Cuando termine, sube sola a TestFlight.`, tone: "cyan", steps: way(1, false, signing) };
  }
  if (run.state === "cancelled" && !run.noMac) {
    return { ...base, stage: "failed", title: "Se cortaron las pruebas", detail: `Las pruebas de ${version} se cancelaron (${ago(run.updatedAt, now)}).`, tone: "orange", steps: way(1, true, signing), retry: true };
  }
  if (run.noMac) {
    return { ...base, stage: "failed", title: "No había una Mac libre", detail: `GitHub no consiguió una Mac para probar ${version} (intento ${run.attempt}, ${ago(run.updatedAt, now)}). Se reintenta solo en unos minutos.`, tone: "orange", steps: way(0, true, signing), retry: true };
  }
  if (run.state === "failed") return { ...base, stage: "failed", title: "Las pruebas no pasaron", detail: `${name} falló ${ago(run.updatedAt, now)}.`, tone: "red", steps: way(1, true, signing), retry: true };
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

async function retryRun(): Promise<AppStatusData | "no_github" | "failed"> {
  const response = await fetch("/api/app/retry", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
  if (response?.ok) return ((await response.json().catch(() => undefined)) as AppStatusData | undefined) ?? "failed";
  return response?.status === 409 ? "no_github" : "failed";
}

/** Configuración › App: where the owner's latest change to the iPhone app is on its way, in plain words. */
export function AppStatusGroup({ initialStatus }: { initialStatus?: AppStatusData } = {}) {
  const [status, setStatus] = useState<AppStatusData | "loading" | "failed">(initialStatus ?? "loading");
  const [attempt, setAttempt] = useState<{ key: string; state: "busy" | "sent" | "no_github" | "failed" } | undefined>();

  const load = () => void fetchStatus().then((next) => setStatus((current) => next ?? (typeof current === "string" ? "failed" : current)));
  useEffect(() => {
    if (initialStatus) return;
    let alive = true;
    const refresh = () => alive && load();
    refresh();
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [initialStatus]);

  if (status === "loading") return <p className="group-footer">Mirando cómo va tu app…</p>;
  if (status === "failed") return <p className="group-footer">No pude consultar el estado. Se reintenta solo.</p>;
  const summary = summarize(status, new Date());
  const tried = attemptsLine(status);
  const attemptKey = `${summary.run?.id}-${summary.run?.attempt}`;
  const retrying = attempt?.key === attemptKey ? attempt.state : "idle";
  const setRetrying = (state: "busy" | "sent" | "no_github" | "failed") => setAttempt({ key: attemptKey, state });
  const href = summary.link ? safeHref(summary.link) : undefined;
  const retry = async () => {
    setRetrying("busy");
    const result = await retryRun();
    if (typeof result === "string") return setRetrying(result);
    setStatus(result);
    setRetrying("sent");
    setTimeout(load, 4_000);
  };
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
        {tried && <p className="app-hero-note">{tried}</p>}
        {summary.retry && (
          <p className="app-hero-note" role="status">
            {retrying === "sent" && "Listo, lo mandé a probar de nuevo. En unos segundos se actualiza."}
            {retrying === "no_github" && "Para reintentar tengo que tener GitHub conectado. Conectalo en Conexiones."}
            {retrying === "failed" && "GitHub no me dejó reintentar. Probá de nuevo en un rato."}
          </p>
        )}
        <div className="app-hero-actions">
          {summary.retry && (
            <button type="button" className="tone-pill" data-tone="cyan" disabled={retrying === "busy" || retrying === "sent"} onClick={() => void retry()}>
              <GlyphIcon path={glyphPath("retry")} size={15} />
              {retrying === "busy" ? "Reintentando…" : "Reintentar ahora"}
            </button>
          )}
          {href && summary.stage !== "idle" && summary.stage !== "done" && (
            <a className="tone-pill" data-tone="gray" href={href} target="_blank" rel="noopener noreferrer">
              <GlyphIcon path={glyphPath("open")} size={15} />
              Ver en GitHub
            </a>
          )}
        </div>
      </div>
      <p className="group-footer">Se actualiza sola mientras está abierta.{status.githubConnected ? "" : " Conectá GitHub en Conexiones para poder reintentar y ver la firma."}</p>
    </>
  );
}
