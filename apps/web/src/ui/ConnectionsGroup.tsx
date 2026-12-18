import { useEffect, useState, type ReactNode } from "react";
import type { CardActions } from "../cards/actions.js";
import { CardView } from "../cards/Cards.js";
import { nativeApp } from "../native/app.js";
import { RowIcon, StatusDot, type DotStatus } from "./SettingsParts.js";
import { disconnect, fetchConnections, GITHUB_CONNECT_URL, gmailConnectUrl, unlinkWhatsApp, wakeWhatsApp, type ConnectionsState } from "../connections/api.js";

const GMAIL_LABELS = [
  { label: "personal", name: "Gmail personal" },
  { label: "work", name: "Gmail de trabajo" },
] as const;

const NO_ACTIONS: CardActions = {
  taskAction: () => {},
  issueInvoice: () => false,
  registerPlayer: () => () => {},
  reportPlayer: () => {},
  enablePush: async () => ({ ok: true }),
  say: () => {},
};

type Provider = "github" | "gmail-personal" | "gmail-work" | "drive" | "calendar" | "whatsapp";
type Step = "idle" | "armed" | "busy";
type Status = "connected" | "warning" | "off";

const DOT: Record<Status, DotStatus> = { connected: "on", warning: "warning", off: "off" };

const ARMED_MS = 4000;
const WHATSAPP_POLL_MS = 3000;
const ASKED_MS = 10_000;
const CONNECTING_DETAIL = "Conectando…";

const STATUS_TEXT: Record<Status, string> = { connected: "Conectado", warning: "Con problemas", off: "Sin conectar" };

const whatsappStatus: Record<string, { status: Status; text: string }> = {
  connected: { status: "connected", text: "Conectado" },
  needs_action: { status: "warning", text: "Hay que vincularlo" },
  disconnected: { status: "warning", text: "Reconectando" },
  error: { status: "warning", text: "Con problemas" },
  disabled: { status: "off", text: "Sin conectar" },
};

/** What the footer explains while a «Desconectar» waits for its second tap. */
const ARMED_HELP: Record<Provider, string> = {
  github: "Tocá «Confirmar» para desconectar GitHub. Después hay que volver a conectarlo.",
  "gmail-personal": "Tocá «Confirmar» para desconectar tu Google personal: Gmail personal, Drive y el calendario van juntos.",
  "gmail-work": "Tocá «Confirmar» para desconectar el Gmail de trabajo.",
  drive: "Drive usa tu Google personal: «Confirmar» desconecta Gmail personal, Drive y el calendario juntos.",
  calendar: "El calendario usa tu Google personal: «Confirmar» desconecta Gmail personal, Drive y el calendario juntos.",
  whatsapp: "Tocá «Confirmar» para sacar a JARVIS de tu WhatsApp. Para volver, tocá «Vincular» y escribí en el celu el código que te llega.",
};

/** What the WhatsApp line says: waiting for the code or the QR, connecting while the code is asked for, or the plain status. */
function whatsappText(whatsapp: NonNullable<ConnectionsState["whatsapp"]>, asked: boolean): string {
  const card = whatsapp.pairing?.kind === "pairing" ? whatsapp.pairing : null;
  if (card?.code) return "Esperando el código";
  if (card?.qr) return "Esperando el QR";
  if (whatsapp.status === "needs_action" && (asked || whatsapp.detail === CONNECTING_DETAIL)) return CONNECTING_DETAIL;
  return whatsappStatus[whatsapp.status]?.text ?? whatsapp.status;
}

/**
 * One account, laid out the same for every service: logo, account with its status as a colored dot, and one small
 * button. A line underneath appears only when the status says more than connected or not.
 */
function ConnectionRow({ logo, app, account, status, statusText, action }: { logo: string; app: string; account?: string | null; status: Status; statusText?: string; action?: ReactNode }) {
  const said = statusText ?? STATUS_TEXT[status];
  return (
    <div className="row connection-row">
      <img className="connection-logo" src={`/logos/${logo}.png`} alt={app} width={30} height={30} data-on={status === "connected"} />
      <span className="connection-name">
        <span className="connection-account-line">
          <span className="connection-account">{account || app}</span>
          <StatusDot status={DOT[status]} label={said} />
        </span>
        {said !== STATUS_TEXT[status] && (
          <small className="connection-note" data-status={status}>
            {said}
          </small>
        )}
      </span>
      {action}
    </div>
  );
}

function MarketConnection() {
  const [connected, setConnected] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    const app = nativeApp();
    if (!app?.marketSession) return;
    void app.info().then(async (info) => {
      if (info.phoneActions?.includes("market_read")) setConnected((await app.marketSession?.({ action: "status" }))?.connected);
    }).catch(() => undefined);
  }, []);
  if (connected === undefined) return null;
  async function change() {
    setBusy(true);
    setError(false);
    try {
      const result = await nativeApp()?.marketSession?.({ action: connected ? "disconnect" : "connect" });
      if (result) setConnected(result.connected);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="row connection-row">
      <RowIcon glyph="link" tone="orange" />
      <span className="connection-name">
        <span className="connection-account-line">
          <span className="connection-account">Mercado Libre</span>
          <StatusDot status={connected ? "on" : "off"} label={connected ? "Sesión guardada" : "Sin conectar"} />
        </span>
        <small className="connection-note">{error ? "No se pudo cambiar la sesión." : connected ? "Sesión guardada en este iPhone" : "Solo para consultar productos"}</small>
      </span>
      <button type="button" className="connection-button" disabled={busy} onClick={() => void change()}>{busy ? "Esperá…" : connected ? "Desconectar" : "Conectar"}</button>
    </div>
  );
}

function ConnectButton({ href, label = "Conectar" }: { href: string; label?: string }) {
  return (
    <a className="connection-button" href={href}>
      {label}
    </a>
  );
}

function DisconnectButton({ app, step, onClick }: { app: string; step: Step; onClick(): void }) {
  return (
    <button type="button" className="connection-button" data-danger="true" data-armed={step === "armed"} disabled={step === "busy"} aria-label={`Desconectar ${app}`} onClick={onClick}>
      {step === "busy" ? "…" : step === "armed" ? "Confirmar" : "Desconectar"}
    </button>
  );
}

/** One line per account: whether it is connected, and connect or disconnect right there. */
export function ConnectionsGroup({ initialState }: { initialState?: ConnectionsState } = {}) {
  const [state, setState] = useState<ConnectionsState | "loading" | "failed">(initialState ?? "loading");
  const [armed, setArmed] = useState<Provider | null>(null);
  const [busy, setBusy] = useState<Provider | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [asked, setAsked] = useState(false);

  const refresh = () => void fetchConnections().then((next) => setState(next ?? "failed"));
  useEffect(() => {
    if (!initialState) refresh();
  }, [initialState]);

  const whatsappDown = typeof state === "object" && state.whatsapp !== null && !["connected", "disabled"].includes(state.whatsapp.status);
  const [unlinking, setUnlinking] = useState(false);
  const link = () => {
    setAsked(true);
    void wakeWhatsApp().then(refresh);
  };
  const picked = typeof state === "object" && Boolean(state.whatsapp?.pairing);
  useEffect(() => {
    if (!asked) return;
    const timer = setTimeout(() => setAsked(false), ASKED_MS);
    return () => clearTimeout(timer);
  }, [asked]);
  useEffect(() => {
    if (picked) setAsked(false);
  }, [picked]);
  useEffect(() => {
    if (whatsappDown) setUnlinking(false);
    if (!whatsappDown && !unlinking) return;
    const timer = setInterval(refresh, WHATSAPP_POLL_MS);
    return () => clearInterval(timer);
  }, [whatsappDown, unlinking]);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(null), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const remove = async (provider: Provider) => {
    if (busy) return;
    if (armed !== provider) return setArmed(provider);
    setArmed(null);
    setBusy(provider);
    setError(null);
    const done = provider === "whatsapp" ? await unlinkWhatsApp() : await disconnect(provider === "drive" || provider === "calendar" ? "gmail-personal" : provider);
    setBusy(null);
    if (!done) setError("No pude desconectarla. Probá de nuevo.");
    else if (provider === "whatsapp") setUnlinking(true);
    refresh();
  };
  const step = (provider: Provider): Step => (busy === provider || (provider === "whatsapp" && unlinking) ? "busy" : armed === provider ? "armed" : "idle");

  if (state === "loading") {
    return (
      <div className="group">
        <MarketConnection />
        <p className="row row-muted">Cargando conexiones…</p>
      </div>
    );
  }
  if (state === "failed") {
    return (
      <div className="group">
        <MarketConnection />
        <div className="row">
          <span className="row-muted">No pude ver las conexiones.</span>
          <button type="button" className="row-link" onClick={() => (setState("loading"), refresh())}>
            Reintentar
          </button>
        </div>
      </div>
    );
  }
  const { whatsapp, gmail, github } = state;
  const whatsappShown = whatsapp ? { ...(whatsappStatus[whatsapp.status] ?? { status: "warning" as const, text: whatsapp.status }), text: whatsappText(whatsapp, asked) } : undefined;
  const whatsappAccount = whatsapp?.account ? (whatsapp.account.name ? `${whatsapp.account.name} · +${whatsapp.account.number}` : `+${whatsapp.account.number}`) : null;
  const personal = gmail.accounts.find((item) => item.label === "personal");
  const driveConnected = personal?.status === "connected" && personal.drive;
  const calendarConnected = personal?.status === "connected" && personal.calendar;

  return (
    <div className="group">
      <MarketConnection />
      {whatsapp && whatsappShown && (
        <ConnectionRow
          logo="whatsapp"
          app="WhatsApp"
          account={whatsappAccount}
          status={whatsappShown.status}
          statusText={whatsappShown.text}
          action={
            whatsappShown.status === "connected" ? (
              <DisconnectButton app="WhatsApp" step={step("whatsapp")} onClick={() => void remove("whatsapp")} />
            ) : (
              whatsappDown &&
              !whatsapp.pairing && (
                <button type="button" className="connection-button" disabled={asked} onClick={link}>
                  {whatsapp.status === "needs_action" ? "Vincular" : "Reintentar"}
                </button>
              )
            )
          }
        />
      )}
      {whatsapp?.pairing && <CardView card={whatsapp.pairing} actions={NO_ACTIONS} />}

      {gmail.available &&
        GMAIL_LABELS.map(({ label, name }) => {
          const account = gmail.accounts.find((item) => item.label === label);
          const connected = account?.status === "connected";
          const needsPermissions = connected && account.manage === false;
          return (
            <ConnectionRow
              key={label}
              logo="gmail"
              app={name}
              account={account?.email}
              status={connected && !needsPermissions ? "connected" : account ? "warning" : "off"}
              statusText={needsPermissions ? "Reconectar para ordenar y borrar" : account && !connected ? "Hay que reconectar" : undefined}
              action={
                connected && !needsPermissions ? (
                  <DisconnectButton app={name} step={step(`gmail-${label}`)} onClick={() => void remove(`gmail-${label}`)} />
                ) : (
                  <ConnectButton href={gmailConnectUrl(label)} label={account ? "Reconectar" : "Conectar"} />
                )
              }
            />
          );
        })}

      {gmail.available && (
        <ConnectionRow
          logo="drive"
          app="Google Drive"
          account={driveConnected ? personal.email : null}
          status={driveConnected ? "connected" : "off"}
          action={driveConnected ? <DisconnectButton app="Google Drive" step={step("drive")} onClick={() => void remove("drive")} /> : <ConnectButton href={gmailConnectUrl("personal")} />}
        />
      )}

      {gmail.available && (
        <ConnectionRow
          logo="calendar"
          app="Google Calendar"
          account={calendarConnected ? personal.email : null}
          status={calendarConnected ? "connected" : "off"}
          statusText={calendarConnected ? "Tu agenda en el calendario «JARVIS»" : undefined}
          action={
            calendarConnected ? (
              <DisconnectButton app="Google Calendar" step={step("calendar")} onClick={() => void remove("calendar")} />
            ) : (
              <ConnectButton href={gmailConnectUrl("personal")} />
            )
          }
        />
      )}

      <ConnectionRow
        logo="github"
        app="GitHub"
        account={github.account}
        status={github.account ? "connected" : "off"}
        action={github.account ? <DisconnectButton app="GitHub" step={step("github")} onClick={() => void remove("github")} /> : github.available && <ConnectButton href={GITHUB_CONNECT_URL} />}
      />

      <p className="group-footer" role="status">
        {error ?? (armed ? ARMED_HELP[armed] : null) ?? (whatsapp && whatsapp.status !== "connected" ? whatsapp.detail : "Jarvis usa estas cuentas solo para lo que le pedís.")}
      </p>
    </div>
  );
}
