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
  { key: "endpoint", label: "Fin de turno (espera del servidor)" },
  { key: "transcript", label: "Transcripción" },
  { key: "firstText", label: "Primer texto" },
  { key: "firstAudio", label: "Primer audio generado" },
  { key: "heardOnPhone", label: "Primer audio en el teléfono" },
  { key: "turnDone", label: "Turno completo" },
];

export function ms(value: number | undefined): string {
  if (value === undefined) return "–";
  return value >= 1000 ? `${(value / 1000).toFixed(1).replace(".", ",")} s` : `${value} ms`;
}

function Lane({ title, what, tone, report }: { title: string; what: string; tone: "green" | "blue"; report: LaneReport }) {
  const reasons = Object.entries(report.cancelledBy).map(([reason, count]) => `${count} ${reason}`);
  return (
    <div className="spend-card">
      <div className="spend-card-head">
        <RowIcon glyph="mic" tone={tone} />
        <div className="spend-card-name">
          <strong>{title}</strong>
          <small>{[what, `${report.turns} turnos`, report.cancelled ? `${report.cancelled} cortados` : undefined, ...reasons].filter(Boolean).join(" · ")}</small>
        </div>
      </div>
      {report.turns === 0 ? (
        <p className="group-footer">Sin turnos en este período.</p>
      ) : (
        <table className="voice-diag">
          <thead>
            <tr>
              <th scope="col">Etapa</th>
              <th scope="col">P50</th>
              <th scope="col">P95</th>
              <th scope="col">P99</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(({ key, label }) => (
              <tr key={key}>
                <th scope="row">
                  {label}
                  <small> n={report[key].n}</small>
                </th>
                <td>{ms(report[key].p50)}</td>
                <td>{ms(report[key].p95)}</td>
                <td>{ms(report[key].p99)}</td>
              </tr>
            ))}
          </tbody>
        </table>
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
  return (
    <>
      <p className="group-footer">
        Últimos {data.days} días · {data.calls.count} llamadas, {data.calls.minutes.toLocaleString("es-AR")} min. Los tiempos cuentan desde que terminás de hablar.
      </p>
      <Lane title="Carril rápido" what="Responde solo lo simple" tone="green" report={data.lanes.fast} />
      <Lane title="Motor principal" what="Herramientas, memoria y agentes" tone="blue" report={data.lanes.main} />
    </>
  );
}
