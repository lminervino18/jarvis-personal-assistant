import { useEffect, useState } from "react";
import { MODEL_PROVIDERS, providerEnabledKey, type ModelProviderId, type ProviderEnabledKey } from "@jarvis/contracts";
import { resetLabel } from "./UsageGroup.js";

export type ProviderId = ModelProviderId;
type AntigravityFamily = "auto" | "gemini" | "claude";
const ALL_PROVIDERS: readonly ProviderId[] = MODEL_PROVIDERS;

interface Settings extends Record<ProviderEnabledKey, boolean> {
  mode: "automatic" | ProviderId;
  primary: ProviderId;
  antigravityFamily: AntigravityFamily;
  fallbackOrder: ProviderId[];
  creationOrder?: ProviderId[];
}

interface CodexWindow {
  bucket: string;
  name: string;
  usedPercent: number;
  durationMinutes?: number;
  resetsAt?: string;
}

interface AntigravityWindow {
  pool: "gemini" | "claude";
  group: string;
  bucket: string;
  name: string;
  window: string;
  usedPercent: number;
  remainingFraction: number;
  resetsAt?: string;
}

interface AntigravityPool {
  pool: "gemini" | "claude";
  name: string;
  available: boolean;
  retryAfterMs?: number;
  windows: AntigravityWindow[];
}

interface AntigravityStatus {
  installed: boolean;
  connected: boolean;
  stale?: boolean;
  plan?: string | null;
  pools?: Partial<Record<"gemini" | "claude", AntigravityPool>>;
  windows?: AntigravityWindow[];
  checkedAt?: string | null;
}

export interface AISnapshot {
  settings: Settings;
  active?: ProviderId;
  activeModel?: string;
  switches: number;
  pending?: { queued: number; running: number; blocked: number };
  providers: {
    id: ProviderId;
    installed: boolean;
    enabled: boolean;
    available: boolean;
    retryAt?: string;
    lastError?: string;
    turns: number;
  }[];
  codex: {
    connected: boolean;
    stale?: boolean;
    ordinaryUsageAllowed?: boolean;
    account?: string | null;
    plan?: string | null;
    windows?: CodexWindow[];
    credits?: { hasCredits: boolean; unlimited: boolean; balance?: string };
    checkedAt?: string | null;
  };
  antigravity?: AntigravityStatus;
  /** Providers the agent runner (Construir, Apps, tasks) skips for now, and why. */
  agents?: Partial<Record<ProviderId, { retryAt: string; lastError: string }>>;
}

interface ClaudeWindow {
  utilization: number;
  resetsAt?: string;
  checkedAt: string;
  stale?: boolean;
}

export interface ClaudeUsageData {
  session?: ClaudeWindow;
  week?: ClaudeWindow;
  opusWeek?: ClaudeWindow;
  sonnetWeek?: ClaudeWindow;
  checkedAt: string;
  allowed?: boolean;
  stale?: boolean;
}

const PROVIDER_NAME: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "OpenAI",
  antigravity: "Antigravity",
};

async function json<T>(url: string, init?: RequestInit): Promise<T | null> {
  try {
    const response = await fetch(url, { credentials: "same-origin", ...init });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

function normalizeOrder(primary: ProviderId, current: readonly ProviderId[] | undefined): ProviderId[] {
  const result: ProviderId[] = [primary];
  for (const id of current ?? []) if (!result.includes(id)) result.push(id);
  for (const id of ALL_PROVIDERS) if (!result.includes(id)) result.push(id);
  return result;
}

function permutations(items: readonly ProviderId[]): ProviderId[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((first) => permutations(items.filter((id) => id !== first)).map((rest) => [first, ...rest]));
}

const ORDERS = permutations(ALL_PROVIDERS);

function OrderRow({ title, sub, order, onChange }: { title: string; sub: string; order: readonly ProviderId[]; onChange: (order: ProviderId[]) => void }) {
  return (
    <label className="ai-row ai-order-row">
      <span className="ai-active-copy">
        <span className="ai-row-title">{title}</span>
        <small className="ai-row-sub">{sub}</small>
      </span>
      <select className="ai-order-select" value={order.join(">")} onChange={(e) => onChange(e.target.value.split(">") as ProviderId[])}>
        {ORDERS.map((ids) => (
          <option key={ids.join(">")} value={ids.join(">")}>
            {ids.map((id) => PROVIDER_NAME[id]).join(" → ")}
          </option>
        ))}
      </select>
    </label>
  );
}

function isFuture(iso?: string): boolean {
  if (!iso) return false;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > Date.now();
}

export interface ProviderVisualState {
  tone: "connected" | "warning" | "exhausted" | "off";
  text: string;
  exhausted: boolean;
  selectable: boolean;
  resetAt?: string;
}

interface AccountView {
  unusable?: string;
  exhausted: boolean;
  resetAt?: string;
}

const ACCOUNT: Record<ProviderId, (snapshot: AISnapshot, claude: ClaudeUsageData | null) => AccountView> = {
  claude: (_snapshot, claude) => ({ exhausted: claude?.allowed === false, resetAt: claude?.week?.resetsAt ?? claude?.session?.resetsAt }),
  codex: ({ codex }) => {
    if (!codex?.connected) return { unusable: "Sin vincular", exhausted: false };
    return { exhausted: codex.ordinaryUsageAllowed === false && !codex.credits?.hasCredits, resetAt: codex.windows?.find((w) => w.usedPercent >= 100)?.resetsAt };
  },
  antigravity: ({ antigravity: agy, settings }) => {
    if (!agy?.installed) return { unusable: "No instalado", exhausted: false };
    if (!agy.connected) return { unusable: "Sin vincular", exhausted: false };
    const family = settings.antigravityFamily ?? "auto";
    const pools = family === "gemini" ? (["gemini"] as const) : family === "claude" ? (["claude"] as const) : (["gemini", "claude"] as const);
    return { exhausted: pools.every((pool) => agy.pools?.[pool]?.available === false), resetAt: agy.windows?.find((w) => w.usedPercent >= 100)?.resetsAt };
  },
};

/** Computes honest, real-data-only status and whether the provider can be manually selected. */
export function providerVisualState(id: ProviderId, snapshot: AISnapshot | null, claude: ClaudeUsageData | null): ProviderVisualState {
  if (!snapshot) return { tone: "off", text: "Cargando…", exhausted: false, selectable: false };
  const status = snapshot.providers.find((item) => item.id === id);
  if (!status?.installed) return { tone: "off", text: "No instalado", exhausted: false, selectable: false };
  const account = ACCOUNT[id](snapshot, claude);
  if (account.unusable) return { tone: "off", text: account.unusable, exhausted: false, selectable: false };
  const exhausted = (status.lastError === "quota_exceeded" && isFuture(status.retryAt)) || account.exhausted;
  const resetAt = status.retryAt ?? account.resetAt;
  if (exhausted) {
    return {
      tone: "exhausted",
      text: resetAt && isFuture(resetAt) ? `Cuota agotada · vuelve ${resetLabel(resetAt)}` : "Cuota agotada",
      exhausted: true,
      selectable: false,
      resetAt,
    };
  }
  if (!status.enabled) return { tone: "off", text: "Desactivado", exhausted: false, selectable: true };
  if (!status.available) return { tone: "warning", text: "Con demora", exhausted: false, selectable: true };
  return { tone: "connected", text: "Disponible", exhausted: false, selectable: true };
}

const AGENT_REASON: Record<string, string> = { auth: "sin sesión", usage_limit: "sin cuota" };

/** Why Construir, Apps and tasks are skipping this provider right now, if they are. */
export function agentNote(id: ProviderId, snapshot: AISnapshot | null): string | undefined {
  const circuit = snapshot?.agents?.[id];
  if (!circuit || !isFuture(circuit.retryAt)) return undefined;
  return `En Construir: ${AGENT_REASON[circuit.lastError] ?? "no responde"} · reintenta ${resetLabel(circuit.retryAt)}`;
}

function ProviderLogo({ id, size = 30, on = true }: { id: ProviderId | "automatic"; size?: number; on?: boolean }) {
  const iconSize = Math.round(size * 0.6);
  return (
    <span className="ai-logo" data-provider={id} data-on={on} style={{ width: size, height: size }} aria-hidden="true">
      {id === "claude" && (
        <svg viewBox="0 0 24 24" width={iconSize} height={iconSize} fill="currentColor">
          <path d="M12 2.25 13.7 8.4l5.4-3.35-3.35 5.4L21.9 12l-6.15 1.55 3.35 5.4-5.4-3.35L12 21.75l-1.7-6.15-5.4 3.35 3.35-5.4L2.1 12l6.15-1.55-3.35-5.4 5.4 3.35L12 2.25Z" />
        </svg>
      )}
      {id === "codex" && (
        <svg viewBox="0 0 24 24" width={iconSize} height={iconSize} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3.4a4.4 4.4 0 0 1 4.1 2.8 4.4 4.4 0 0 1 3.7 6.3 4.4 4.4 0 0 1-1.6 6 4.4 4.4 0 0 1-6.2 2.1 4.4 4.4 0 0 1-6.1-1.9 4.4 4.4 0 0 1-1.7-6.1A4.4 4.4 0 0 1 7.9 6.2 4.4 4.4 0 0 1 12 3.4Z" />
          <path d="M12 7.2v4.8l4.1 2.4M12 12l-4.1 2.4M12 12V7.2" />
        </svg>
      )}
      {id === "antigravity" && (
        <svg viewBox="0 0 24 24" width={iconSize} height={iconSize} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 18.5 12 4.2l7.5 14.3" />
          <path d="M7.6 14.2c2.5-1.5 6.3-1.5 8.8 0" />
          <circle cx="12" cy="9.5" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      )}
      {id === "automatic" && (
        <svg viewBox="0 0 24 24" width={iconSize} height={iconSize} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
        </svg>
      )}
    </span>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className="ai-chevron" data-open={open} viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

/** What a Claude meter says without a percentage: out of quota, available (no limit reached), or nothing known yet. */
export function claudeEmptyText(exhausted: boolean, claude: ClaudeUsageData | null): string {
  if (exhausted) return "Cuota agotada";
  return claude?.allowed === true && !claude.stale ? "Disponible, sin límite alcanzado" : "Sin porcentaje disponible";
}

function LimitMeter({ title, percent, resetAt, emptyText = "Sin datos" }: { title: string; percent?: number; resetAt?: string; emptyText?: string }) {
  const valid = percent !== undefined && Number.isFinite(percent);
  const used = valid ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
  const level = used >= 90 ? "high" : used >= 70 ? "mid" : "low";
  return (
    <div className="ai-limit-item">
      <div className="usage-head">
        <span className="ai-limit-label">{title}</span>
        <span className="ai-limit-value">
          {valid ? `${used} %` : emptyText}
          {resetAt && isFuture(resetAt) ? ` · vuelve ${resetLabel(resetAt)}` : ""}
        </span>
      </div>
      {valid && (
        <div className="usage-bar" role="meter" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used}>
          <div className="usage-fill" data-level={level} style={{ width: `${used}%` }} />
        </div>
      )}
    </div>
  );
}

/** Owner-only AI provider settings: active engine, clean switcher (exhausted disabled), and 2-limit quota meters per provider. */
export function AIGroup({ initialSnapshot = null, initialClaude = null }: { initialSnapshot?: AISnapshot | null; initialClaude?: ClaudeUsageData | null } = {}) {
  const [snapshot, setSnapshot] = useState<AISnapshot | null>(initialSnapshot);
  const [claude, setClaude] = useState<ClaudeUsageData | null>(initialClaude);
  const [expanded, setExpanded] = useState<ProviderId | null>(null);
  const [refreshing, setRefreshing] = useState<ProviderId | null>(null);
  const [login, setLogin] = useState<{ verificationUrl: string; userCode: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = async () => {
    const [next, usage] = await Promise.all([json<AISnapshot>("/api/ai"), json<ClaudeUsageData>("/api/usage")]);
    if (next) setSnapshot(next);
    if (usage) setClaude(usage);
  };

  useEffect(() => {
    if (!initialSnapshot) void refresh();
  }, []);

  useEffect(() => {
    if (!login || snapshot?.codex.connected) return;
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(timer);
  }, [login, snapshot?.codex.connected]);

  useEffect(() => {
    if (snapshot?.codex.connected) setLogin(null);
  }, [snapshot?.codex.connected]);

  const save = async (patch: Partial<Settings>) => {
    if (!snapshot) return;
    setMessage(null);
    const primary = patch.primary ?? snapshot.settings.primary;
    const fallbackOrder = normalizeOrder(primary, patch.fallbackOrder ?? snapshot.settings.fallbackOrder);
    const settings: Settings = { ...snapshot.settings, ...patch, primary, fallbackOrder };
    const next = await json<AISnapshot>("/api/ai/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    if (next) setSnapshot({ ...snapshot, ...next });
    else setMessage("No pude guardar el cambio.");
  };

  const selectMode = (mode: Settings["mode"]) => {
    if (!snapshot) return;
    if (mode === "automatic") {
      void save({ mode: "automatic" });
      return;
    }
    void save({ mode, primary: mode, [providerEnabledKey(mode)]: true });
  };

  const refreshProvider = async (id: ProviderId) => {
    setRefreshing(id);
    if (id === "claude") {
      const next = await json<ClaudeUsageData>("/api/usage/refresh", { method: "POST" });
      if (next) setClaude(next);
    } else {
      await json("/api/ai/refresh", { method: "POST" });
    }
    const nextSnapshot = await json<AISnapshot>("/api/ai");
    if (nextSnapshot) setSnapshot(nextSnapshot);
    setRefreshing(null);
  };

  const connectCodex = async () => {
    const result = await json<{ verificationUrl: string; userCode: string }>("/api/ai/codex/connect", { method: "POST" });
    if (result?.verificationUrl && result.userCode) setLogin(result);
    else setMessage("No pude iniciar la vinculación de OpenAI.");
  };

  const disconnectCodex = async () => {
    if (!confirm("¿Desvincular tu cuenta de OpenAI del servidor?")) return;
    await json("/api/ai/codex/disconnect", { method: "POST" });
    setLogin(null);
    await refresh();
  };

  const visual = Object.fromEntries(
    ALL_PROVIDERS.map((id) => [id, providerVisualState(id, snapshot, claude)]),
  ) as Record<ProviderId, ProviderVisualState>;

  const mode = snapshot?.settings.mode ?? "automatic";
  const activeId = snapshot?.active;
  const enabledCount = ALL_PROVIDERS.filter((id) => snapshot?.settings[providerEnabledKey(id)]).length;

  const codexFiveHour = snapshot?.codex.windows?.find((w) => (w.durationMinutes !== undefined && w.durationMinutes <= 360) || w.name === "primary");
  const codexWeekly = snapshot?.codex.windows?.find((w) => (w.durationMinutes !== undefined && w.durationMinutes >= 1440) || w.name === "secondary");

  return (
    <section className="group ai-section" aria-label="Inteligencia artificial">
      <h3 className="ai-section-heading">Inteligencia artificial</h3>

      <div className="ai-card">
        <div className="ai-row ai-active-row">
          <div className="ai-active-copy">
            <span className="ai-row-title">En uso ahora</span>
            <small className="ai-row-sub">
              {mode === "automatic" ? "Automático · cambia solo si se agota la cuota" : `Fijado en ${PROVIDER_NAME[mode]}`}
            </small>
          </div>
          <span className="ai-active-pill" data-live={Boolean(activeId)}>
            {activeId ? (
              <>
                <ProviderLogo id={activeId} size={20} on />
                <span>{PROVIDER_NAME[activeId]}</span>
              </>
            ) : (
              <span>{snapshot ? "Sin motor" : "…"}</span>
            )}
          </span>
        </div>

        <div className="ai-row ai-picker-row">
          <div className="ai-segmented" role="radiogroup" aria-label="Cambiar inteligencia artificial">
            <button
              type="button"
              role="radio"
              aria-checked={mode === "automatic"}
              className="ai-segment"
              data-active={mode === "automatic"}
              disabled={!snapshot}
              onClick={() => selectMode("automatic")}
            >
              <ProviderLogo id="automatic" size={18} on={mode === "automatic"} />
              <span>Auto</span>
            </button>
            {ALL_PROVIDERS.map((id) => {
              const state = visual[id];
              const isSelected = mode === id;
              const disabled = !snapshot || !state.selectable;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className="ai-segment"
                  data-active={isSelected}
                  data-exhausted={state.exhausted}
                  disabled={disabled}
                  title={state.exhausted ? `${PROVIDER_NAME[id]}: ${state.text}` : undefined}
                  onClick={() => selectMode(id)}
                >
                  <ProviderLogo id={id} size={18} on={!disabled} />
                  <span>{PROVIDER_NAME[id]}</span>
                  {state.exhausted && <small className="ai-segment-tag">Sin cuota</small>}
                </button>
              );
            })}
          </div>
        </div>

        {mode === "automatic" && snapshot && (
          <>
            <OrderRow
              title="Conversación"
              sub="Chat, voz, WhatsApp y resúmenes"
              order={snapshot.settings.fallbackOrder}
              onChange={(order) => void save({ primary: order[0], fallbackOrder: order })}
            />
            <OrderRow
              title="Creación"
              sub="Construir, apps, tareas, páginas y mails a clientes"
              order={snapshot.settings.creationOrder ?? snapshot.settings.fallbackOrder}
              onChange={(order) => void save({ creationOrder: order })}
            />
          </>
        )}
      </div>

      <div className="ai-card ai-providers-card">
        {ALL_PROVIDERS.map((id) => {
          const state = visual[id];
          const status = snapshot?.providers.find((item) => item.id === id);
          const enabled = snapshot?.settings[providerEnabledKey(id)] ?? false;
          const isOpen = expanded === id;
          const isActive = activeId === id;
          const togglePatch = (checked: boolean): Partial<Settings> => ({ [providerEnabledKey(id)]: checked });

          return (
            <div key={id} className="ai-provider-item">
              <div className="ai-row ai-provider-row">
                <button
                  type="button"
                  className="ai-provider-trigger"
                  aria-expanded={isOpen}
                  aria-label={`Ver límites de ${PROVIDER_NAME[id]}`}
                  onClick={() => setExpanded(isOpen ? null : id)}
                >
                  <ProviderLogo id={id} size={32} on={state.tone === "connected"} />
                  <span className="connection-name">
                    <span className="ai-provider-title">
                      <span className="connection-account">{PROVIDER_NAME[id]}</span>
                      {isActive && <span className="ai-live-tag">En uso</span>}
                    </span>
                    <small className="connection-status" data-status={state.tone}>
                      {state.text}
                    </small>
                    {agentNote(id, snapshot) && (
                      <small className="connection-status" data-status="warning">
                        {agentNote(id, snapshot)}
                      </small>
                    )}
                  </span>
                  <Chevron open={isOpen} />
                </button>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  aria-label={`Habilitar ${PROVIDER_NAME[id]}`}
                  checked={enabled}
                  disabled={!status?.installed || (enabled && enabledCount <= 1)}
                  onChange={(e) => void save(togglePatch(e.target.checked))}
                />
              </div>

              {isOpen && (
                <div className="ai-limits">
                  {id === "claude" && (
                    <>
                      <LimitMeter
                        title="Límite de sesión (5 h)"
                        percent={claude?.session ? claude.session.utilization * 100 : undefined}
                        resetAt={claude?.session?.resetsAt}
                        emptyText={claudeEmptyText(state.exhausted, claude)}
                      />
                      <LimitMeter
                        title="Límite semanal"
                        percent={claude?.week ? claude.week.utilization * 100 : undefined}
                        resetAt={claude?.week?.resetsAt ?? state.resetAt}
                        emptyText={claudeEmptyText(state.exhausted, claude)}
                      />
                      {!claude?.session && !claude?.week && !state.exhausted && (
                        <p className="ai-limit-note">La cuenta de Claude que usa JARVIS no deja ver el porcentaje, solo si llegó al límite. Si se agota, acá aparece «Cuota agotada» con la hora en que vuelve.</p>
                      )}
                    </>
                  )}

                  {id === "codex" && (
                    <>
                      <LimitMeter
                        title="Límite de sesión (5 h)"
                        percent={codexFiveHour?.usedPercent}
                        resetAt={codexFiveHour?.resetsAt}
                        emptyText={snapshot?.codex.connected ? "Sin datos todavía" : "Sin vincular"}
                      />
                      <LimitMeter
                        title="Límite semanal"
                        percent={codexWeekly?.usedPercent}
                        resetAt={codexWeekly?.resetsAt}
                        emptyText={snapshot?.codex.connected ? "Sin datos todavía" : "Sin vincular"}
                      />
                    </>
                  )}

                  {id === "antigravity" && (
                    <>
                      {snapshot?.antigravity?.windows?.length ? (
                        snapshot.antigravity.windows.map((window) => (
                          <LimitMeter
                            key={window.bucket}
                            title={`${window.pool === "claude" ? "Claude" : "Gemini"} · ${window.window === "5h" ? "5 horas" : window.window === "weekly" ? "Semanal" : window.name}`}
                            percent={window.usedPercent}
                            resetAt={window.resetsAt}
                          />
                        ))
                      ) : (
                        <>
                          <LimitMeter title="Límite de sesión (5 h)" emptyText={snapshot?.antigravity?.connected ? "Sin datos todavía" : "Sin vincular"} />
                          <LimitMeter title="Límite semanal" emptyText={snapshot?.antigravity?.connected ? "Sin datos todavía" : "Sin vincular"} />
                        </>
                      )}
                      {snapshot?.antigravity?.connected && (
                        <div className="ai-family-row">
                          <span className="ai-limit-label">Modelos</span>
                          <div className="ai-family-pills" role="radiogroup" aria-label="Modelos de Antigravity">
                            {(["auto", "gemini", "claude"] as const).map((family) => (
                              <button
                                key={family}
                                type="button"
                                role="radio"
                                aria-checked={(snapshot.settings.antigravityFamily ?? "auto") === family}
                                className="ai-mini-pill"
                                data-active={(snapshot.settings.antigravityFamily ?? "auto") === family}
                                onClick={() => void save({ antigravityFamily: family })}
                              >
                                {family === "auto" ? "Auto" : family === "gemini" ? "Gemini" : "Claude"}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  <div className="ai-limits-actions">
                    <button
                      type="button"
                      className="ai-subtle-action"
                      disabled={refreshing === id}
                      onClick={() => void refreshProvider(id)}
                    >
                      {refreshing === id ? "Actualizando…" : "Actualizar límites"}
                    </button>
                    {id === "codex" &&
                      (snapshot?.codex.connected ? (
                        <button type="button" className="ai-subtle-action ai-subtle-danger" onClick={() => void disconnectCodex()}>
                          Desvincular
                        </button>
                      ) : (
                        <button type="button" className="connection-button" onClick={() => void connectCodex()}>
                          Conectar
                        </button>
                      ))}
                  </div>

                  {id === "codex" && login && (
                    <p className="ai-login-note">
                      Abrí{" "}
                      <a href={login.verificationUrl} target="_blank" rel="noreferrer">
                        ChatGPT
                      </a>{" "}
                      e ingresá el código <strong>{login.userCode}</strong>.
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!!snapshot?.pending && (snapshot.pending.queued > 0 || snapshot.pending.running > 0 || snapshot.pending.blocked > 0) && (
        <p className="group-footer">
          {snapshot.pending.queued + snapshot.pending.running} pedidos en espera · se retoman automáticamente.
        </p>
      )}
      {message && <p className="group-footer ai-error-text">{message}</p>}
    </section>
  );
}
