import { useState } from "react";
import { resetLabel } from "./UsageGroup.js";

export const ORIGINAL_ACCOUNT = "original";

export interface ClaudeAccountView {
  id: string;
  enabled: boolean;
  email?: string;
  plan?: string;
  org?: string;
  inUse: boolean;
  resting?: { until: string; reason: "quota" | "login" };
}

export interface ClaudeAccountsData {
  accounts: ClaudeAccountView[];
}

const PLAN: Record<string, string> = { pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise", free: "Free" };

export function accountName(account: ClaudeAccountView): string {
  return account.email ?? (account.id === ORIGINAL_ACCOUNT ? "Cuenta original" : "Cuenta de Claude");
}

function resting(account: ClaudeAccountView): ClaudeAccountView["resting"] {
  return account.resting && Date.parse(account.resting.until) > Date.now() ? account.resting : undefined;
}

/** The line under an account: its plan and how it does now. */
export function accountState(account: ClaudeAccountView): { text: string; exhausted: boolean } {
  const plan = account.plan ? (PLAN[account.plan] ?? account.plan) : undefined;
  const rest = resting(account);
  const status = !account.enabled
    ? "Desactivada"
    : rest?.reason === "quota"
      ? `Sin cuota · vuelve ${resetLabel(rest.until)}`
      : rest?.reason === "login"
        ? "Sin sesión"
        : account.inUse
          ? "En uso"
          : "Disponible";
  return { text: plan ? `${plan} · ${status}` : status, exhausted: account.enabled && rest !== undefined };
}

/** What the card says under the accounts: who works when the chosen one cannot. */
export function accountsNote(accounts: readonly ClaudeAccountView[]): string | undefined {
  const enabled = accounts.filter((account) => account.enabled);
  if (accounts.length < 2) return undefined;
  const chosen = enabled[0];
  const using = accounts.find((account) => account.inUse);
  if (!chosen) return undefined;
  if (!using) return "Ninguna cuenta de Claude puede trabajar ahora: el trabajo pasa a los otros motores prendidos.";
  if (using.id !== chosen.id) return `${accountName(chosen)} ${resting(chosen)?.reason === "login" ? "perdió la sesión" : "no tiene cuota"}: ${accountName(using)} trabaja en su lugar hasta que vuelva.`;
  const next = enabled[1];
  return next ? `Si se queda sin cuota, pasa sola a ${accountName(next)}.` : "No hay otra cuenta prendida de respaldo.";
}

/** The order after the owner picks an account: it goes first and is switched on; the rest keep their places. */
export function orderWithFirst(accounts: readonly ClaudeAccountView[], id: string): { id: string; enabled: boolean }[] {
  const chosen = accounts.find((account) => account.id === id);
  if (!chosen) return accounts.map(({ id: other, enabled }) => ({ id: other, enabled }));
  return [{ id, enabled: true }, ...accounts.filter((account) => account.id !== id).map(({ id: other, enabled }) => ({ id: other, enabled }))];
}

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: true; body: T } | { ok: false; error?: string }> {
  try {
    const response = await fetch(url, { credentials: "same-origin", ...init });
    if (response.status === 204) return { ok: true, body: undefined as T };
    const body = (await response.json().catch(() => ({}))) as T & { error?: string };
    return response.ok ? { ok: true, body } : { ok: false, error: body.error };
  } catch {
    return { ok: false };
  }
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const LINK_ERROR: Record<string, string> = {
  login_failed: "Claude no aceptó el código. Empezá de nuevo.",
  already_linked: "Esa cuenta ya estaba vinculada.",
  invalid_code: "Ese código no parece completo. Copialo entero desde la página de Claude.",
  invalid_email: "Revisá el email.",
};

function ClaudeMark({ on }: { on: boolean }) {
  return (
    <span className="ai-logo" data-provider="claude" data-on={on} style={{ width: 34, height: 34 }} aria-hidden="true">
      <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor">
        <path d="M12 2.25 13.7 8.4l5.4-3.35-3.35 5.4L21.9 12l-6.15 1.55 3.35 5.4-5.4-3.35L12 21.75l-1.7-6.15-5.4 3.35 3.35-5.4L2.1 12l6.15-1.55-3.35-5.4 5.4 3.35L12 2.25Z" />
      </svg>
    </span>
  );
}

type Linking = { step: "email"; email: string } | { step: "code"; url: string; code: string };

/**
 * Configuración's Claude accounts. Every account is the same card with the same three actions in the
 * same places: prioritize it, switch it off or on, and unlink it (asked for again in place).
 */
export function ClaudeAccounts({ data, onChange }: { data: ClaudeAccountsData; onChange(next: ClaudeAccountsData): void }) {
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState<Linking | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const accounts = data.accounts;
  const chosen = accounts.find((account) => account.enabled)?.id;
  const enabledCount = accounts.filter((account) => account.enabled).length;

  const run = async <T,>(work: () => Promise<{ ok: true; body: T } | { ok: false; error?: string }>, failure: string, done?: (body: T) => void) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    setRemoving(null);
    const result = await work();
    if (result.ok) done?.(result.body);
    else setMessage((result.error && LINK_ERROR[result.error]) ?? failure);
    setBusy(false);
  };

  const order = (next: { id: string; enabled: boolean }[], saved: string) =>
    void run(() => call<ClaudeAccountsData>("/api/ai/claude/accounts", { ...json({ accounts: next }), method: "PUT" }), "No pude guardar el cambio.", (body) => {
      onChange(body);
      setMessage(saved);
    });

  const prioritize = (account: ClaudeAccountView) => order(orderWithFirst(accounts, account.id), `Listo: JARVIS usa primero ${accountName(account)}.`);

  const toggle = (account: ClaudeAccountView) =>
    order(
      accounts.map(({ id, enabled }) => ({ id, enabled: id === account.id ? !account.enabled : enabled })),
      `${accountName(account)} quedó ${account.enabled ? "desactivada" : "activada"}.`,
    );

  const start = (email: string) =>
    void run(() => call<{ url: string }>("/api/ai/claude/accounts/link", json(email.trim() ? { email: email.trim() } : {})), "No pude iniciar el login de Claude.", ({ url }) => setLinking({ step: "code", url, code: "" }));

  const finish = (code: string) =>
    void run(() => call<ClaudeAccountsData & { linked: string }>("/api/ai/claude/accounts/link/code", json({ code: code.trim() })), "No pude vincular la cuenta.", (body) => {
      setLinking(null);
      onChange({ accounts: body.accounts });
      const linked = body.accounts.find((account) => account.id === body.linked);
      setMessage(`Listo: ${linked ? accountName(linked) : "la cuenta"} quedó vinculada.`);
    });

  const cancel = () => {
    setLinking(null);
    setMessage(null);
    void call("/api/ai/claude/accounts/link", { method: "DELETE" });
  };

  const unlink = (account: ClaudeAccountView) => {
    if (removing !== account.id) {
      setRemoving(account.id);
      setMessage(`Tocá «Confirmar» para quitar ${accountName(account)} de JARVIS.`);
      return;
    }
    void run(() => call<ClaudeAccountsData>(`/api/ai/claude/accounts/${account.id}`, { method: "DELETE" }), "No pude quitar la cuenta.", (body) => {
      onChange(body);
      setMessage(`${accountName(account)} ya no está vinculada.`);
    });
  };

  const note = accountsNote(accounts);

  return (
    <div className="ai-accounts">
      <span className="ai-limit-label">Cuentas</span>
      <ul className="ai-account-list" aria-label="Cuentas de Claude">
        {accounts.map((account) => {
          const state = accountState(account);
          const name = accountName(account);
          const isChosen = account.id === chosen;
          const original = account.id === ORIGINAL_ACCOUNT;
          const confirming = removing === account.id;
          return (
            <li key={account.id} className="ai-account-card" data-chosen={isChosen} data-enabled={account.enabled} data-exhausted={state.exhausted}>
              <div className="ai-account-head">
                <ClaudeMark on={account.enabled && !state.exhausted} />
                <span className="ai-account-text">
                  <span className="ai-tile-name" title={name}>
                    {name}
                  </span>
                  <small className="ai-tile-state">{state.text}</small>
                </span>
              </div>
              <div className="ai-account-actions">
                <button type="button" className="ai-account-action" aria-pressed={isChosen} aria-label={isChosen ? `${name}: priorizada` : `Priorizar ${name}`} disabled={busy || isChosen} onClick={() => prioritize(account)}>
                  {isChosen ? "Priorizada" : "Priorizar"}
                </button>
                <button
                  type="button"
                  className="ai-account-action"
                  aria-label={`${account.enabled ? "Desactivar" : "Activar"} ${name}`}
                  title={account.enabled && enabledCount <= 1 ? "Es la única cuenta activa" : undefined}
                  disabled={busy || (account.enabled && enabledCount <= 1)}
                  onClick={() => toggle(account)}
                >
                  {account.enabled ? "Desactivar" : "Activar"}
                </button>
                <button
                  type="button"
                  className="ai-account-action"
                  data-tone="danger"
                  data-confirm={confirming}
                  aria-label={confirming ? `Confirmar: quitar ${name}` : `Quitar ${name}`}
                  title={original ? "La cuenta original no se quita desde acá" : undefined}
                  disabled={busy || original}
                  onClick={() => unlink(account)}
                >
                  {confirming ? "Confirmar" : "Quitar"}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {note && <p className="ai-priority-foot">{note}</p>}

      {!linking && (
        <div className="ai-limits-actions">
          <span className="ai-limit-note">Sumá otra cuenta y JARVIS la usa cuando la primera se queda sin cuota.</span>
          <button type="button" className="connection-button" disabled={busy} onClick={() => setLinking({ step: "email", email: "" })}>
            Agregar cuenta
          </button>
        </div>
      )}

      {linking?.step === "email" && (
        <form
          className="ai-link-form"
          onSubmit={(event) => {
            event.preventDefault();
            start(linking.email);
          }}
        >
          <input
            className="ai-input"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="Email de la cuenta (opcional)"
            aria-label="Email de la cuenta de Claude"
            value={linking.email}
            onChange={(event) => setLinking({ step: "email", email: event.target.value })}
          />
          <div className="ai-limits-actions">
            <button type="button" className="ai-subtle-action" onClick={cancel}>
              Cancelar
            </button>
            <button type="submit" className="connection-button" disabled={busy}>
              {busy ? "Preparando…" : "Seguir"}
            </button>
          </div>
        </form>
      )}

      {linking?.step === "code" && (
        <form
          className="ai-link-form"
          onSubmit={(event) => {
            event.preventDefault();
            finish(linking.code);
          }}
        >
          <p className="ai-login-note">
            1. Abrí{" "}
            <a href={linking.url} target="_blank" rel="noreferrer">
              Claude
            </a>{" "}
            con esa cuenta y autorizá. 2. Copiá el código que te muestra y pegalo acá.
          </p>
          <input
            className="ai-input"
            type="text"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Código de Claude"
            aria-label="Código de autorización de Claude"
            value={linking.code}
            onChange={(event) => setLinking({ ...linking, code: event.target.value })}
          />
          <div className="ai-limits-actions">
            <button type="button" className="ai-subtle-action" onClick={cancel}>
              Cancelar
            </button>
            <button type="submit" className="connection-button" disabled={busy || linking.code.trim().length < 10}>
              {busy ? "Vinculando…" : "Vincular"}
            </button>
          </div>
        </form>
      )}

      {message && <p className="ai-limit-note" role="status">{message}</p>}
    </div>
  );
}
