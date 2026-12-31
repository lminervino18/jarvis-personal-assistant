import { useEffect, useState, type ReactNode } from "react";
import { RowIcon, type RowGlyph, type RowTone } from "./SettingsParts.js";

/** `GET /api/product-providers`: the studio's accounts where each customer's product gets a database and a bucket. */
export interface ProductProviders {
  available: boolean;
  /** The Neon organization the key belongs to. */
  neon: string | null;
  /** The Cloudflare account id. */
  r2: string | null;
  /** The address the products send their mail from. */
  resend?: string | null;
  /** The id of the Google app the customers give access to. */
  google?: string | null;
}

type Provider = "neon" | "r2" | "resend" | "google-client";
type State = "idle" | "busy" | "invalid" | "failed";

const NEON_KEYS = "https://console.neon.tech/app/settings/api-keys";
const CLOUDFLARE_TOKENS = "https://dash.cloudflare.com/?to=/:account/api-tokens";
const GOOGLE_CLIENTS = "https://console.cloud.google.com/auth/clients";
const GOOGLE_RETURN = "https://ovante.com.ar/api/productos/google";
const RESEND_KEYS = "https://resend.com/api-keys";

const PROVIDERS: Record<Provider, { name: string; what: string; glyph: RowGlyph; tone: RowTone; refused: string }> = {
  neon: { name: "Neon", what: "La base de datos de cada producto", glyph: "chip", tone: "green", refused: "Neon no aceptó esa clave. Tiene que ser una clave de la organización, no una personal." },
  r2: { name: "Cloudflare R2", what: "Las fotos y los archivos de cada producto", glyph: "devices", tone: "orange", refused: "Cloudflare no aceptó esos datos. Revisá el Account ID, que R2 esté activado y los dos permisos del token." },
  resend: { name: "Resend", what: "Los correos que manda cada producto", glyph: "bell", tone: "violet", refused: "Resend no aceptó esos datos. Revisá la clave y que la dirección sea de un dominio verificado en esa cuenta." },
  "google-client": { name: "Google", what: "Las planillas y archivos que crean las automatizaciones", glyph: "devices", tone: "blue", refused: "Google no reconoció esa aplicación. Revisá el ID de cliente y el secreto." },
};

async function call(path: string, body?: unknown): Promise<{ status: number; data?: ProductProviders }> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => undefined);
  if (!response?.ok) return { status: response?.status ?? 0 };
  return { status: response.status, data: (await response.json().catch(() => undefined)) as ProductProviders | undefined };
}

interface CardProps {
  provider: Provider;
  account: string | null;
  steps: ReactNode;
  ready: boolean;
  fields: ReactNode;
  body(): unknown;
  onChange(next: ProductProviders): void;
  onSent(): void;
}

function ProviderCard({ provider, account, steps, ready, fields, body, onChange, onSent }: CardProps) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>("idle");
  const info = PROVIDERS[provider];
  const connect = async () => {
    setState("busy");
    const { status, data } = await call(`/api/product-providers/${provider}`, body());
    onSent();
    if (!data) return setState(status === 400 ? "invalid" : "failed");
    setOpen(false);
    setState("idle");
    onChange(data);
  };
  const disconnect = async () => {
    const { data } = await call(`/api/product-providers/${provider}/disconnect`, {});
    if (data) onChange(data);
  };
  const head = (
    <div className="spend-card-head">
      <RowIcon glyph={info.glyph} tone={info.tone} />
      <div className="spend-card-name">
        <strong>{info.name}</strong>
        <small>{account ? `${info.what} · ${account}` : info.what}</small>
      </div>
      <span className="spend-badge" data-status={account ? "paid" : "later"}>
        {account ? "Conectado" : "Sin conectar"}
      </span>
    </div>
  );
  if (account) {
    return (
      <div className="spend-card" data-status="paid">
        {head}
        <button type="button" className="spend-unlink" onClick={() => void disconnect()}>
          Desconectar {info.name}
        </button>
      </div>
    );
  }
  if (!open) {
    return (
      <div className="spend-card" data-status="later">
        {head}
        <button type="button" className="tone-pill" data-tone="blue" onClick={() => setOpen(true)}>
          Conectar {info.name}
        </button>
      </div>
    );
  }
  return (
    <form
      className="spend-card spend-connect"
      data-status="later"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      {head}
      <ol>{steps}</ol>
      {fields}
      <div className="spend-actions">
        <button type="submit" className="tone-pill" data-tone="green" disabled={state === "busy" || !ready}>
          {state === "busy" ? "Conectando…" : "Conectar"}
        </button>
        <button type="button" className="tone-pill" data-tone="gray" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      {state === "invalid" && <p className="spend-warning" role="alert">{info.refused}</p>}
      {state === "failed" && <p className="spend-warning" role="alert">No pude hablar con {info.name}. Probá de nuevo en un rato.</p>}
    </form>
  );
}

/** Connects the studio's Neon, Cloudflare R2 and Resend accounts and its Google app: each key is pasted here, stored encrypted and never shown again. */
export function ProductProvidersGroup({ initial }: { initial?: ProductProviders } = {}) {
  const [providers, setProviders] = useState<ProductProviders | "loading" | "failed">(initial ?? "loading");
  const [neonKey, setNeonKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [token, setToken] = useState("");
  const [mailKey, setMailKey] = useState("");
  const [mailFrom, setMailFrom] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  useEffect(() => {
    if (initial) return;
    let alive = true;
    void call("/api/product-providers").then(({ data }) => alive && setProviders(data ?? "failed"));
    return () => {
      alive = false;
    };
  }, [initial]);
  if (providers === "loading") return <p className="group-footer">Mirando las cuentas…</p>;
  if (providers === "failed") return <p className="group-footer">No pude leer las cuentas. Probá de nuevo en un rato.</p>;
  if (!providers.available) return <p className="group-footer">El servidor no tiene activado el cifrado de cuentas.</p>;
  return (
    <>
      <ProviderCard
        provider="neon"
        account={providers.neon}
        ready={neonKey.trim().length >= 20}
        body={() => ({ key: neonKey.trim() })}
        onChange={setProviders}
        onSent={() => setNeonKey("")}
        steps={
          <>
            <li>
              En <a href={NEON_KEYS} target="_blank" rel="noopener noreferrer">Neon</a>, entrá a la organización Ovante › Settings › API keys y creá una clave de la organización.
            </li>
            <li>Pegala acá. Queda guardada cifrada y no se vuelve a mostrar.</li>
          </>
        }
        fields={<input type="password" autoComplete="off" aria-label="Clave de la organización de Neon" placeholder="Pegá la clave" value={neonKey} onChange={(event) => setNeonKey(event.target.value)} />}
      />
      <ProviderCard
        provider="r2"
        account={providers.r2}
        ready={/^[0-9a-f]{32}$/i.test(accountId.trim()) && token.trim().length >= 20}
        body={() => ({ accountId: accountId.trim(), token: token.trim() })}
        onChange={setProviders}
        onSent={() => setToken("")}
        steps={
          <>
            <li>
              En <a href={CLOUDFLARE_TOKENS} target="_blank" rel="noopener noreferrer">Cloudflare › Manage account › Account API tokens</a> creá un token propio de la cuenta con dos permisos: Workers R2 Storage (Edit) y Account API Tokens (Edit).
            </li>
            <li>Pegalo acá con el Account ID. Queda guardado cifrado y no se vuelve a mostrar.</li>
          </>
        }
        fields={
          <>
            <input aria-label="Account ID de Cloudflare" placeholder="Account ID" autoComplete="off" value={accountId} onChange={(event) => setAccountId(event.target.value)} />
            <input type="password" autoComplete="off" aria-label="Token de Cloudflare" placeholder="Pegá el token" value={token} onChange={(event) => setToken(event.target.value)} />
          </>
        }
      />
      <ProviderCard
        provider="resend"
        account={providers.resend ?? null}
        ready={mailKey.trim().length >= 20 && /^\S+@\S+\.\S+$/.test(mailFrom.trim())}
        body={() => ({ key: mailKey.trim(), from: mailFrom.trim() })}
        onChange={setProviders}
        onSent={() => setMailKey("")}
        steps={
          <>
            <li>
              En <a href={RESEND_KEYS} target="_blank" rel="noopener noreferrer">Resend › API keys</a> creá una clave con permiso «Sending access».
            </li>
            <li>Pegala acá con la dirección desde la que escriben los productos, de un dominio verificado en esa cuenta. Mando un correo de prueba a la casilla de prueba de Resend para comprobarla.</li>
          </>
        }
        fields={
          <>
            <input type="email" aria-label="Dirección desde la que escriben los productos" placeholder="pedidos@tudominio.com" autoComplete="off" value={mailFrom} onChange={(event) => setMailFrom(event.target.value)} />
            <input type="password" autoComplete="off" aria-label="Clave de Resend" placeholder="Pegá la clave" value={mailKey} onChange={(event) => setMailKey(event.target.value)} />
          </>
        }
      />
      <ProviderCard
        provider="google-client"
        account={providers.google ?? null}
        ready={/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId.trim()) && clientSecret.trim().length >= 20}
        body={() => ({ clientId: clientId.trim(), secret: clientSecret.trim() })}
        onChange={setProviders}
        onSent={() => setClientSecret("")}
        steps={
          <>
            <li>
              En <a href={GOOGLE_CLIENTS} target="_blank" rel="noopener noreferrer">Google Cloud › Clientes</a> creá un cliente «Aplicación web» con esta URI de redireccionamiento: {GOOGLE_RETURN}
            </li>
            <li>Pegá acá el ID de cliente y el secreto. Quedan guardados cifrados y el secreto no se vuelve a mostrar.</li>
          </>
        }
        fields={
          <>
            <input aria-label="ID de cliente de Google" placeholder="ID de cliente" autoComplete="off" value={clientId} onChange={(event) => setClientId(event.target.value)} />
            <input type="password" autoComplete="off" aria-label="Secreto del cliente de Google" placeholder="Pegá el secreto" value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} />
          </>
        }
      />
    </>
  );
}
