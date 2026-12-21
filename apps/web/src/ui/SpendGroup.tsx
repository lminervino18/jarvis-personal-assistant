import { useEffect, useState } from "react";
import { GlyphIcon, glyphPath } from "../activity/glyphs.js";
import { RowIcon, type RowGlyph, type RowTone } from "./SettingsParts.js";

type Service = "server" | "elevenlabs" | "groq";

interface SpendItem {
  service: string;
  watched?: boolean;
  what?: string;
  payUrl?: string;
  name: string;
  amountUsd?: number;
  status: "paid" | "unpaid" | "later" | "free";
  paidAt?: string;
  source: "provider" | "manual";
  detail: string[];
  warning?: string;
  link?: { provider: "vultr" | "cloudflare"; linked: boolean };
}

/** `GET /api/spend`: the month's three paid services, what is paid and what is still missing. */
export interface SpendData {
  month: string;
  items: SpendItem[];
  totalUsd: number;
  paidUsd: number;
  missingUsd: number;
  withoutAmount: string[];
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

const BADGE = { paid: "Pagado", unpaid: "Falta pagar", later: "Se cobra a fin de mes", free: "Gratis" } as const;
const VULTR_API_PAGE = "https://my.vultr.com/settings/#settingsapi";

function ConnectVultr({ onChange }: { onChange(next: SpendData | undefined): void }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "invalid" | "failed">("idle");
  const connect = async () => {
    setState("busy");
    const response = await fetch("/api/spend/vultr/key", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: key.trim() }) }).catch(() => undefined);
    if (response?.ok) {
      setKey("");
      onChange((await response.json().catch(() => undefined)) as SpendData | undefined);
      return setState("idle");
    }
    setState(response?.status === 400 ? "invalid" : "failed");
  };
  if (!open) {
    return (
      <button type="button" className="tone-pill" data-tone="blue" onClick={() => setOpen(true)}>
        Conectar Vultr para verlo solo
      </button>
    );
  }
  return (
    <form
      className="spend-connect"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <ol>
        <li>
          Abrí tu <a href={VULTR_API_PAGE} target="_blank" rel="noopener noreferrer">cuenta de Vultr › API</a> y activá el acceso.
        </li>
        <li>Dejá permitido el acceso desde cualquier IP y copiá la clave.</li>
        <li>Pegala acá. Queda guardada cifrada y solo sirve para ver tu facturación.</li>
      </ol>
      <input type="password" autoComplete="off" aria-label="Clave de la API de Vultr" placeholder="Pegá la clave" value={key} onChange={(event) => setKey(event.target.value)} />
      <div className="spend-actions">
        <button type="submit" className="tone-pill" data-tone="green" disabled={state === "busy" || key.trim().length < 20}>
          {state === "busy" ? "Conectando…" : "Conectar"}
        </button>
        <button type="button" className="tone-pill" data-tone="gray" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      {state === "invalid" && <p className="spend-warning" role="alert">Vultr no aceptó esa clave. Revisá que esté completa y que permita cualquier IP.</p>}
      {state === "failed" && <p className="spend-warning" role="alert">No pude hablar con Vultr. Probá de nuevo en un rato.</p>}
    </form>
  );
}

function ConnectCloudflare({ onChange }: { onChange(next: SpendData | undefined): void }) {
  const [open, setOpen] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [token, setToken] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "invalid" | "no_bucket" | "failed">("idle");
  const connect = async () => {
    setState("busy");
    const response = await fetch("/api/spend/cloudflare/key", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: accountId.trim(), token: token.trim() }),
    }).catch(() => undefined);
    if (response?.ok) {
      setToken("");
      onChange((await response.json().catch(() => undefined)) as SpendData | undefined);
      return setState("idle");
    }
    const error = ((await response?.json().catch(() => undefined)) as { error?: string } | undefined)?.error;
    setState(error === "no_bucket" ? "no_bucket" : response?.status === 400 ? "invalid" : "failed");
  };
  if (!open) {
    return (
      <button type="button" className="tone-pill" data-tone="blue" onClick={() => setOpen(true)}>
        Conectar Cloudflare para ver el uso
      </button>
    );
  }
  return (
    <form
      className="spend-connect"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <ol>
        <li>
          En Cloudflare abrí <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer">Mi perfil › API Tokens</a> y tocá «Create Token» › «Create Custom Token».
        </li>
        <li>Dale solo lectura: «Account › Account Analytics › Read» y «Account › Workers R2 Storage › Read», limitado a tu cuenta.</li>
        <li>Pegá acá el ID de tu cuenta (está en la dirección del panel) y el token. Quedan guardados cifrados.</li>
      </ol>
      <input type="text" autoComplete="off" aria-label="ID de la cuenta de Cloudflare" placeholder="ID de la cuenta (32 letras y números)" value={accountId} onChange={(event) => setAccountId(event.target.value)} />
      <input type="password" autoComplete="off" aria-label="Token de la API de Cloudflare" placeholder="Pegá el token" value={token} onChange={(event) => setToken(event.target.value)} />
      <div className="spend-actions">
        <button type="submit" className="tone-pill" data-tone="green" disabled={state === "busy" || accountId.trim().length !== 32 || token.trim().length < 20}>
          {state === "busy" ? "Conectando…" : "Conectar"}
        </button>
        <button type="button" className="tone-pill" data-tone="gray" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      {state === "invalid" && <p className="spend-warning" role="alert">Cloudflare no aceptó esos datos. Revisá el ID de la cuenta y que el token tenga los permisos de lectura.</p>}
      {state === "no_bucket" && <p className="spend-warning" role="alert">El token sirve, pero no encuentro el bucket «jarvis-backups» en esa cuenta. Revisá que sea la cuenta correcta.</p>}
      {state === "failed" && <p className="spend-warning" role="alert">No pude hablar con Cloudflare. Probá de nuevo en un rato.</p>}
    </form>
  );
}

function Card({ item, onChange }: { item: SpendItem; onChange(next: SpendData | undefined): void }) {
  const info = SERVICES[item.service as Service];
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
  const editable = item.service !== "groq";
  const paid = item.status === "paid";
  return (
    <div className="spend-card" data-status={item.status}>
      <div className="spend-card-head">
        <RowIcon glyph={info.glyph} tone={info.tone} />
        <div className="spend-card-name">
          <strong>{item.name}</strong>
          <small>{[info.what, ...item.detail].join(" · ")}</small>
        </div>
        <span className="spend-badge" data-status={item.status}>
          {BADGE[item.status]}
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
            {item.amountUsd !== undefined && (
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
          editable && (
            <button type="button" className="tone-pill" data-tone="blue" onClick={() => setEditing(true)}>
              Poné cuánto pagás por mes
            </button>
          )
        ) : (
          <button
            type="button"
            className="spend-amount"
            disabled={!editable}
            aria-label={editable ? `${usd(item.amountUsd)} por mes, tocá para cambiarlo` : `${usd(item.amountUsd)}`}
            onClick={() => {
              setAmount(String(item.amountUsd).replace(".", ","));
              setEditing(true);
            }}
          >
            {usd(item.amountUsd)}
            <small>{item.service === "groq" ? "lo que va este mes" : "por mes"}</small>
          </button>
        )}
        {item.status === "unpaid" && (
          <div className="spend-actions">
            <a className="tone-pill" data-tone="cyan" href={info.payUrl} target="_blank" rel="noopener noreferrer">
              <GlyphIcon path={glyphPath("open")} size={15} />
              {info.payLabel}
            </a>
            {item.source === "manual" && (
              <button type="button" className="tone-pill" data-tone="green" onClick={() => void call(`/api/spend/${item.service}/paid`, { paid: true }).then(apply)}>
                Ya pagué
              </button>
            )}
          </div>
        )}
        {paid && item.source === "manual" && (
          <button type="button" className="tone-pill" data-tone="gray" onClick={() => void call(`/api/spend/${item.service}/paid`, { paid: false }).then(apply)}>
            Deshacer
          </button>
        )}
      </div>
      {item.link?.provider === "vultr" && !item.link.linked && <ConnectVultr onChange={apply} />}
      {item.link?.provider === "vultr" && item.link.linked && (
        <button type="button" className="spend-unlink" onClick={() => void fetch("/api/spend/vultr/disconnect", { method: "POST", credentials: "same-origin" }).then((response) => (response.ok ? response.json().then((next) => apply(next as SpendData)) : undefined))}>
          Desconectar Vultr
        </button>
      )}
      {failed && (
        <p className="spend-warning" role="alert">
          No pude guardarlo. Escribí el monto con números, por ejemplo 24 o 22,50.
        </p>
      )}
    </div>
  );
}

function WatchRow({ item, onChange }: { item: SpendItem; onChange(next: SpendData | undefined): void }) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState("");
  const [failed, setFailed] = useState(false);
  const costs = item.status !== "free";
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
    <div className="spend-watch" data-status={item.status}>
      <div className="spend-watch-main">
        <div className="spend-card-name">
          <strong>{item.name}</strong>
          <small>{[item.what, ...item.detail].filter(Boolean).join(" · ")}</small>
        </div>
        {editing ? null : (
          <button
            type="button"
            className="spend-watch-amount"
            data-status={item.status}
            aria-label={`${item.name}: ${costs ? usd(item.amountUsd ?? 0) : "gratis"}. Tocá para cargar cuánto pagás`}
            onClick={() => {
              setAmount(item.amountUsd ? String(item.amountUsd).replace(".", ",") : "");
              setEditing(true);
            }}
          >
            {costs ? (item.amountUsd ? usd(item.amountUsd) : "Cargar monto") : "Gratis"}
          </button>
        )}
      </div>
      {item.warning && (
        <p className="spend-warning" role="alert">
          {item.warning}
        </p>
      )}
      {editing && (
        <form
          className="spend-edit"
          onKeyDown={(event) => event.key === "Escape" && setEditing(false)}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <span>USD por mes</span>
          <input autoFocus type="text" inputMode="decimal" aria-label={`Cuánto pagás por ${item.name} cada mes`} placeholder="0" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <button type="submit" className="tone-pill" data-tone="green">
            Guardar
          </button>
          <button type="button" className="tone-pill" data-tone="gray" onClick={() => setEditing(false)}>
            Cancelar
          </button>
        </form>
      )}
      {costs && Boolean(item.amountUsd) && (
        <div className="spend-actions">
          {item.status === "unpaid" && item.payUrl && (
            <a className="tone-pill" data-tone="cyan" href={item.payUrl} target="_blank" rel="noopener noreferrer">
              <GlyphIcon path={glyphPath("open")} size={15} />
              Pagar
            </a>
          )}
          <button type="button" className="tone-pill" data-tone={item.status === "paid" ? "gray" : "green"} onClick={() => void call(`/api/spend/${item.service}/paid`, { paid: item.status !== "paid" }).then(apply)}>
            {item.status === "paid" ? "Deshacer" : "Ya pagué"}
          </button>
        </div>
      )}
      {item.link?.provider === "cloudflare" && !item.link.linked && <ConnectCloudflare onChange={apply} />}
      {item.link?.provider === "cloudflare" && item.link.linked && (
        <button type="button" className="spend-unlink" onClick={() => void fetch("/api/spend/cloudflare/disconnect", { method: "POST", credentials: "same-origin" }).then((response) => (response.ok ? response.json().then((next) => apply(next as SpendData)) : undefined))}>
          Desconectar Cloudflare
        </button>
      )}
      {failed && (
        <p className="spend-warning" role="alert">
          No pude guardarlo. Escribí el monto con números, por ejemplo 5 o 12,50.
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
  const later = Math.round((data.totalUsd - data.paidUsd - data.missingUsd) * 100) / 100;
  const settled = data.totalUsd > 0 && data.missingUsd === 0;
  const atEnd = later > 0 ? ` · ${usd(later)} se cobran a fin de mes` : "";
  return (
    <>
      <div className="group spend-hero" data-settled={settled}>
        <p className="spend-month">{monthName(data.month)}</p>
        <p className="spend-total">{usd(data.totalUsd)}</p>
        <div className="usage-bar" role="meter" aria-label="Pagado del mes" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <div className="usage-fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="spend-summary">
          {data.totalUsd === 0 ? "Todavía no hay montos para sumar." : settled ? `Todo pagado este mes${atEnd}.` : `Ya pagaste ${usd(data.paidUsd)} · falta ${usd(data.missingUsd)}${atEnd}`}
        </p>
      </div>
      {data.items
        .filter((item) => !item.watched)
        .map((item) => (
          <Card key={item.service} item={item} onChange={update} />
        ))}
      <div className="spend-watchlist">
        <h4>Gratis, pero los vigilo</h4>
        <p>Hoy no pagás nada por estos. Si alguno empieza a cobrarte, tocalo y cargá cuánto, así entra en el total.</p>
        {data.items
          .filter((item) => item.watched)
          .map((item) => (
            <WatchRow key={item.service} item={item} onChange={update} />
          ))}
      </div>
      <p className="group-footer">Cada mes empieza en «Falta pagar».</p>
    </>
  );
}
