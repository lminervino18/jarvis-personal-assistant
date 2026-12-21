import { useEffect, useState } from "react";
import { GlyphIcon, glyphPath } from "../activity/glyphs.js";
import { RowIcon, type RowGlyph, type RowTone } from "./SettingsParts.js";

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

/** What each service is for, its colors and where its payment is made. */
export const SERVICES: Record<Service, { what: string; glyph: RowGlyph; tone: RowTone; payUrl: string; payLabel: string }> = {
  server: { what: "Donde vive JARVIS", glyph: "devices", tone: "blue", payUrl: "https://my.vultr.com/billing/", payLabel: "Pagar en Vultr" },
  elevenlabs: { what: "La voz de JARVIS", glyph: "speaker", tone: "violet", payUrl: "https://elevenlabs.io/app/subscription", payLabel: "Pagar en ElevenLabs" },
  groq: { what: "Entiende lo que le hablás", glyph: "mic", tone: "orange", payUrl: "https://console.groq.com/settings/billing", payLabel: "Pagar en Groq" },
};

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** «2026-12» as «Diciembre 2026». */
export function monthName(key: string): string {
  const [year, month] = key.split("-");
  const name = MONTHS[Number(month) - 1] ?? key;
  return `${name[0]!.toUpperCase()}${name.slice(1)} ${year}`;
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

function Card({ item, onChange }: { item: SpendItem; onChange(next: SpendData | undefined): void }) {
  const info = SERVICES[item.service];
  const paid = Boolean(item.paidAt);
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState("");
  const [failed, setFailed] = useState(false);
  const apply = (next: SpendData | undefined) => {
    setFailed(!next);
    onChange(next);
  };
  const save = async () => {
    const typed = amount.trim().replace(",", ".");
    if (!/^\d+(\.\d{1,2})?$/.test(typed)) return setFailed(true);
    setEditing(false);
    apply(await call(`/api/spend/${item.service}/amount`, { amountUsd: Number(typed) }));
  };
  return (
    <div className="spend-card" data-paid={paid}>
      <div className="spend-card-head">
        <RowIcon glyph={info.glyph} tone={info.tone} />
        <div className="spend-card-name">
          <strong>{item.name}</strong>
          <small>{[info.what, ...item.detail].join(" · ")}</small>
        </div>
        <span className="spend-badge" data-paid={paid}>
          {paid ? "Pagado" : "Falta pagar"}
        </span>
      </div>
      {item.warning && (
        <p className="spend-warning" role="alert">
          {item.warning}
        </p>
      )}
      <div className="spend-card-money">
        {editing ? (
          <form
            className="spend-edit"
            onKeyDown={(event) => event.key === "Escape" && setEditing(false)}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <span>USD</span>
            <input autoFocus type="text" inputMode="decimal" aria-label={`Cuánto pagás por ${item.name} cada mes`} placeholder="24" value={amount} onChange={(event) => setAmount(event.target.value)} />
            <button type="submit" className="tone-pill" data-tone="green">
              Guardar
            </button>
            <button type="button" className="tone-pill" data-tone="gray" onClick={() => setEditing(false)}>
              Cancelar
            </button>
            {item.amountUsd !== undefined && !item.measured && (
              <button
                type="button"
                className="tone-pill"
                data-tone="red"
                onClick={() => {
                  setEditing(false);
                  void call(`/api/spend/${item.service}/amount`, { amountUsd: null }).then(apply);
                }}
              >
                Quitar
              </button>
            )}
          </form>
        ) : item.amountUsd === undefined ? (
          <button type="button" className="tone-pill" data-tone="blue" onClick={() => setEditing(true)}>
            Poné cuánto pagás por mes
          </button>
        ) : (
          <button
            type="button"
            className="spend-amount"
            disabled={item.measured}
            aria-label={item.measured ? `${usd(item.amountUsd)} este mes` : `${usd(item.amountUsd)} por mes, tocá para cambiarlo`}
            onClick={() => {
              setAmount(String(item.amountUsd).replace(".", ","));
              setEditing(true);
            }}
          >
            {usd(item.amountUsd)}
            <small>{item.measured ? "lo que va este mes" : "por mes"}</small>
          </button>
        )}
        <div className="spend-actions">
          {!paid && (
            <a className="tone-pill" data-tone="cyan" href={info.payUrl} target="_blank" rel="noopener noreferrer">
              <GlyphIcon path={glyphPath("open")} size={15} />
              {info.payLabel}
            </a>
          )}
          <button type="button" className="tone-pill" data-tone={paid ? "gray" : "green"} onClick={() => void call(`/api/spend/${item.service}/paid`, { paid: !paid }).then(apply)}>
            {paid ? "Deshacer" : "Ya pagué"}
          </button>
        </div>
      </div>
      {failed && (
        <p className="spend-warning" role="alert">
          No pude guardarlo. Escribí el monto con números, por ejemplo 24 o 22,50.
        </p>
      )}
    </div>
  );
}

/** Configuración › Gastos: what the month adds up to, what is already paid, and a button to pay each service. */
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
  const percent = data.totalUsd > 0 ? Math.round((data.paidUsd / data.totalUsd) * 100) : 0;
  const settled = data.totalUsd > 0 && data.missingUsd === 0;
  return (
    <>
      <div className="group spend-hero" data-settled={settled}>
        <p className="spend-month">{monthName(data.month)}</p>
        <p className="spend-total">{usd(data.totalUsd)}</p>
        <div className="usage-bar" role="meter" aria-label="Pagado del mes" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <div className="usage-fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="spend-summary">
          {data.totalUsd === 0 ? "Cargá lo que pagás por mes para ver el total." : settled ? "Todo pagado este mes." : `Ya pagaste ${usd(data.paidUsd)} · falta ${usd(data.missingUsd)}`}
        </p>
      </div>
      {data.items.map((item) => (
        <Card key={item.service} item={item} onChange={update} />
      ))}
      <p className="group-footer">Solo cuenta el servidor, la voz y la transcripción. Cada mes empieza en «Falta pagar».</p>
    </>
  );
}
