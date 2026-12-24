import { useEffect, useState } from "react";
import { RowIcon } from "./SettingsParts.js";

interface Percentiles {
  n: number;
  p50?: number;
  p95?: number;
  p99?: number;
}

interface LaneReport {
  turns: number;
  completed: number;
  cancelled: number;
  heardOnPhone: Percentiles;
  firstText: Percentiles;
  firstAudio: Percentiles;
  transcript: Percentiles;
  endpoint: Percentiles;
  turnDone: Percentiles;
  cancelledBy: Record<string, number>;
}

/** `GET /api/voice/diagnostics`: the call turns of the last days, by the lane that answered. */
export interface VoiceDiagnosticsData {
  days: number;
  calls: { count: number; minutes: number };
  lanes: { fast: LaneReport; main: LaneReport };
}

const ROWS: { key: keyof Pick<LaneReport, "endpoint" | "transcript" | "firstText" | "firstAudio" | "heardOnPhone" | "turnDone">; label: string }[] = [
  { key: "endpoint", label: "Esperar que termines" },
  { key: "transcript", label: "Entender lo que dijiste" },
  { key: "firstText", label: "Empezar a responder" },
  { key: "firstAudio", label: "Generar la voz" },
  { key: "heardOnPhone", label: "Oír la respuesta" },
  { key: "turnDone", label: "Turno completo" },
];

export function ms(value: number | undefined): string {
  if (value === undefined) return "–";
  return value >= 1000 ? `${(value / 1000).toFixed(1).replace(".", ",")} s` : `${value} ms`;
}

/** What the owner waits to hear the reply, in the best number the lane has. */
export function waitOf(report: LaneReport): { typical?: number; slow?: number } {
  const source = report.heardOnPhone.n > 0 ? report.heardOnPhone : report.firstAudio.n > 0 ? report.firstAudio : report.firstText;
  return { typical: source.p50, slow: source.p95 };
}

function Lane({ title, what, tone, report }: { title: string; what: string; tone: "green" | "blue"; report: LaneReport }) {
  const { typical, slow } = waitOf(report);
  const cut = report.cancelled ? ` · ${report.cancelled} cortado${report.cancelled === 1 ? "" : "s"}` : "";
  return (
    <div className="spend-card voice-lane">
      <div className="spend-card-head">
        <RowIcon glyph="mic" tone={tone} />
        <div className="spend-card-name">
          <strong>{title}</strong>
          <small>{what}</small>
        </div>
        <span className="spend-badge" data-status={report.turns === 0 ? "later" : "paid"}>
          {report.turns} {report.turns === 1 ? "turno" : "turnos"}
        </span>
      </div>
      {report.turns === 0 ? (
        <p className="group-footer">Todavía no hay turnos en este período.</p>
      ) : (
        <>
          <p className="voice-lane-big">
            {ms(typical)}
            <small>
              en responderte, normalmente{slow !== undefined ? ` · hasta ${ms(slow)} los más lentos` : ""}
              {cut}
            </small>
          </p>
          <details className="voice-lane-more">
            <summary>Ver por etapa</summary>
            <table className="voice-diag">
              <thead>
                <tr>
                  <th scope="col">Etapa</th>
                  <th scope="col" title="La mitad de los turnos tarda esto o menos">Normal</th>
                  <th scope="col" title="1 de cada 20 turnos tarda más que esto">Lento</th>
                  <th scope="col" title="1 de cada 100 turnos tarda más que esto">Peor</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.map(({ key, label }) => (
                  <tr key={key}>
                    <th scope="row">{label}</th>
                    <td>{ms(report[key].p50)}</td>
                    <td>{ms(report[key].p95)}</td>
                    <td>{ms(report[key].p99)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </div>
  );
}

interface FastLaneState {
  available: boolean;
  enabled: boolean;
}

export function FastLaneSwitch({ initialState }: { initialState?: FastLaneState } = {}) {
  const [state, setState] = useState<FastLaneState | "loading" | "failed">(initialState ?? "loading");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    if (initialState) return;
    let alive = true;
    void fetch("/api/voice/fast-lane", { credentials: "same-origin" })
      .then((response) => (response.ok ? (response.json() as Promise<FastLaneState>) : undefined))
      .catch(() => undefined)
      .then((next) => alive && setState(next ?? "failed"));
    return () => {
      alive = false;
    };
  }, [initialState]);
  if (state === "loading") return null;
  if (state === "failed") return <p className="group-footer">No pude leer si el carril rápido está prendido.</p>;
  const change = async (enabled: boolean) => {
    setBusy(true);
    const response = await fetch("/api/voice/fast-lane", { method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }) }).catch(() => undefined);
    setBusy(false);
    setProblem(!response?.ok);
    if (response?.ok) setState((await response.json().catch(() => state)) as FastLaneState);
  };
  return (
    <div className="group">
      <label className="row">
        <span className="row-lead">
          <RowIcon glyph="mic" tone="green" />
          <span>Carril rápido</span>
        </span>
        <input type="checkbox" role="switch" className="switch" checked={state.enabled && state.available} disabled={!state.available || busy} onChange={(event) => void change(event.target.checked)} />
      </label>
      <p className="group-footer">
        {state.available
          ? "Las preguntas simples (charla, cuentas, traducciones) las contesto enseguida. Lo que necesita tu agenda, tus mensajes o una acción sigue yendo al motor de siempre. Se aplica desde la próxima respuesta."
          : "No está disponible: falta la clave de Groq en el servidor."}
      </p>
      {problem && (
        <p className="spend-warning" role="alert">
          No pude cambiarlo. Probá de nuevo.
        </p>
      )}
    </div>
  );
}

export function VoiceDiagnosticsGroup({ initialData }: { initialData?: VoiceDiagnosticsData } = {}) {
  const [data, setData] = useState<VoiceDiagnosticsData | "loading" | "failed">(initialData ?? "loading");
  useEffect(() => {
    if (initialData) return;
    let alive = true;
    void fetch("/api/voice/diagnostics?days=7", { credentials: "same-origin" })
      .then((response) => (response.ok ? (response.json() as Promise<VoiceDiagnosticsData>) : undefined))
      .catch(() => undefined)
      .then((next) => alive && setData(next ?? "failed"));
    return () => {
      alive = false;
    };
  }, [initialData]);
  if (data === "loading") return <p className="group-footer">Midiendo…</p>;
  if (data === "failed") return <p className="group-footer">No pude leer las métricas de voz. Probá de nuevo en un rato.</p>;
  const minutes = data.calls.minutes.toLocaleString("es-AR");
  return (
    <>
      <p className="group-footer">
        Últimos {data.days} días: {data.calls.count} {data.calls.count === 1 ? "llamada" : "llamadas"}, {minutes} min. Cuenta desde que dejás de hablar hasta que oís la respuesta.
      </p>
      <Lane title="Carril rápido" what="Contesta lo simple" tone="green" report={data.lanes.fast} />
      <Lane title="Motor principal" what="Agenda, mensajes, acciones y memoria" tone="blue" report={data.lanes.main} />
    </>
  );
}
