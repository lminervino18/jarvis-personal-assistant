import { useEffect, useState } from "react";
import { RowIcon } from "./SettingsParts.js";

type Service = "server" | "elevenlabs" | "groq";

interface SpendItem {
  service: Service;
  name: string;
  amountUsd?: number;
  measured: boolean;
  paidAt?: string;
  detail: string[];
  warning?: string;
}

/** `GET /api/spend`: the month's three paid services, what is paid and what is still missing. */
export interface SpendData {
  month: string;
  items: SpendItem[];
  totalUsd: number;
  paidUsd: number;
  missingUsd: number;
  withoutAmount: Service[];
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** «2026-12» as «diciembre 2026». */
export function monthName(key: string): string {
  const [year, month] = key.split("-");
  return `${MONTHS[Number(month) - 1] ?? key} ${year}`;
}

export function usd(value: number): string {
  return `USD ${value.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

async function call(path: string, body?: unknown): Promise<SpendData | undefined> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => undefined);
  if (!response?.ok) return undefined;
  return (await response.json().catch(() => undefined)) as SpendData | undefined;
}

function Row({ item, onChange }: { item: SpendItem; onChange(next: SpendData | undefined): void }) {
  const [amount, setAmount] = useState(item.amountUsd === undefined ? "" : String(item.amountUsd));
  const [failed, setFailed] = useState(false);
  useEffect(() => setAmount(item.amountUsd === undefined ? "" : String(item.amountUsd)), [item.amountUsd]);
  const paid = Boolean(item.paidAt);
  const apply = (next: SpendData | undefined) => {
    setFailed(!next);
    onChange(next);
  };
  const saveAmount = async () => {
    const typed = amount.trim().replace(",", ".");
    const value = typed === "" ? null : /^\d+(\.\d{1,2})?$/.test(typed) ? Number(typed) : undefined;
    if (value === undefined) return setFailed(true);
    if (value === (item.amountUsd ?? null)) return setFailed(false);
    apply(await call(`/api/spend/${item.service}/amount`, { amountUsd: value }));
  };
  return (
    <div className="row spend-row">
      <div className="usage-head">
        <span className="row-name">{item.name}</span>
        <span className="row-value" data-paid={paid}>
          {paid ? `Pagado el ${new Date(item.paidAt as string).toLocaleDateString("es-AR", { day: "numeric", month: "numeric" })}` : "Falta pagar"}
        </span>
      </div>
      {item.detail.map((line) => (
        <small key={line}>{line}</small>
      ))}
      {item.warning && <small role="alert">{item.warning}</small>}
      {failed && <small role="alert">No pude guardarlo. Escribí el monto con números, por ejemplo 24 o 22,50.</small>}
      <div className="usage-head">
        {item.measured ? (
          <span>{usd(item.amountUsd ?? 0)} este mes (medido; sin las notas de voz de archivos)</span>
        ) : (
          <label>
            USD{" "}
            <input
              type="text"
              inputMode="decimal"
              aria-label={`Monto mensual de ${item.name}`}
              placeholder="monto"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              onBlur={() => void saveAmount()}
              size={6}
            />
          </label>
        )}
        <button type="button" className="pill-button" aria-label={`${paid ? "Desmarcar" : "Marcar"} ${item.name} como pagado`} onClick={() => void call(`/api/spend/${item.service}/paid`, { paid: !paid }).then(apply)}>
          {paid ? "Deshacer" : "Marcar pagado"}
        </button>
      </div>
    </div>
  );
}

/** Configuración › Gastos: the three paid services, whether this month is paid and how much it adds up to. */
export function SpendGroup({ initialData }: { initialData?: SpendData } = {}) {
  const [data, setData] = useState<SpendData | "loading" | "failed">(initialData ?? "loading");
  useEffect(() => {
    if (initialData) return;
    let alive = true;
    void call("/api/spend").then((next) => alive && setData(next ?? "failed"));
    return () => {
      alive = false;
    };
  }, [initialData]);
  if (data === "loading") return <p className="group-footer">Sumando…</p>;
  if (data === "failed") return <p className="group-footer">No pude leer los gastos. Probá de nuevo en un rato.</p>;
  const update = (next: SpendData | undefined) => next && setData(next);
  return (
    <div className="group">
      <div className="row">
        <span className="row-lead">
          <RowIcon glyph="chip" tone="orange" />
          <span>{monthName(data.month)}</span>
        </span>
        <span className="row-value">{usd(data.totalUsd)}</span>
      </div>
      <p className="group-footer">
        Pagado {usd(data.paidUsd)} · Falta pagar {usd(data.missingUsd)}
        {data.withoutAmount.length > 0 ? ` · Falta cargar el monto de ${data.withoutAmount.map((service) => data.items.find((item) => item.service === service)?.name ?? service).join(" y ")}.` : ""}
      </p>
      {data.items.map((item) => (
        <Row key={item.service} item={item} onChange={update} />
      ))}
      <p className="group-footer">Solo cuenta el servidor, ElevenLabs y Groq. Cada mes empieza en «Falta pagar».</p>
    </div>
  );
}
