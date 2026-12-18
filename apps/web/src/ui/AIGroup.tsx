import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { MODEL_PROVIDERS, providerEnabledKey, type ModelProviderId, type ProviderEnabledKey } from "@jarvis/contracts";
import { resetLabel } from "./UsageGroup.js";
import { StatusDot, type DotStatus } from "./SettingsParts.js";
import { ClaudeAccounts, type ClaudeAccountsData } from "./ClaudeAccounts.js";

export type ProviderId = ModelProviderId;
type AntigravityFamily = "auto" | "gemini" | "claude";
const ALL_PROVIDERS: readonly ProviderId[] = MODEL_PROVIDERS;

export interface Settings extends Record<ProviderEnabledKey, boolean> {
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

/** The one word each engine shows until it is opened. */
export function engineStatus(state: ProviderVisualState, enabled: boolean): Lane {
  if (!enabled) return { status: "off", text: "Apagado" };
  return state.tone === "connected" ? { status: "connected", text: "Disponible" } : { status: state.exhausted ? "exhausted" : "warning", text: "No disponible" };
}

const ENGINE_DOT: Record<Lane["status"], DotStatus> = { connected: "on", warning: "warning", exhausted: "warning", off: "off" };

export interface Lane {
  status: "connected" | "warning" | "exhausted" | "off";
  text: string;
}

/** How an engine does for Construir, apps and tasks, which keep their own record of what failed: they can pause an engine the chat still uses. */
export function buildLane(id: ProviderId, snapshot: AISnapshot | null, state: ProviderVisualState): Lane {
  const circuit = snapshot?.agents?.[id];
  if (state.tone === "off") return { status: "off", text: state.text };
  if (circuit && isFuture(circuit.retryAt)) return { status: "warning", text: `En pausa: ${AGENT_REASON[circuit.lastError] ?? "no responde"} · reintenta ${resetLabel(circuit.retryAt)}` };
  return state.exhausted ? { status: "exhausted", text: state.text } : { status: "connected", text: "Disponible" };
}

/**
 * The settings after switching an engine on or off. An engine that is switched off cannot stay as the
 * first choice: the work moves to the next one that is on, so a priority never points at a dead engine.
 */
export function settingsAfterToggle(settings: Settings, id: ProviderId, on: boolean): Partial<Settings> {
  const patch: Partial<Settings> = { [providerEnabledKey(id)]: on };
  if (on) return patch;
  const stillOn = (other: ProviderId) => other !== id && settings[providerEnabledKey(other)] !== false;
  const next = (order: readonly ProviderId[]) => order.find(stillOn);
  const chat = normalizeOrder(settings.primary, settings.fallbackOrder);
  const buildOrder = settings.creationOrder ?? settings.fallbackOrder;
  const build = normalizeOrder(buildOrder[0] ?? settings.primary, buildOrder);
  if (settings.mode === id) {
    const first = next(chat);
    return { ...patch, mode: "automatic", ...(first ? { primary: first, fallbackOrder: normalizeOrder(first, chat) } : {}), ...(first ? { creationOrder: normalizeOrder(first, build) } : {}) };
  }
  if (settings.primary === id) {
    const first = next(chat);
    if (first) {
      patch.primary = first;
      patch.fallbackOrder = normalizeOrder(first, chat);
    }
  }
  if (build[0] === id) {
    const first = next(build);
    if (first) patch.creationOrder = normalizeOrder(first, build);
  }
  return patch;
}

export type PriorityKind = "chat" | "build";

/** The settings that make `id` the first choice for one kind of work; the others stay behind it as the automatic fallback. */
export function prioritySettings(settings: Settings, kind: PriorityKind, id: ProviderId): Partial<Settings> {
  if (kind === "chat") {
    const fallbackOrder = normalizeOrder(id, settings.fallbackOrder);
    return { mode: "automatic", primary: id, fallbackOrder };
  }
  return { mode: "automatic", creationOrder: normalizeOrder(id, settings.creationOrder ?? settings.fallbackOrder) };
}

/** The provider the owner put first for this kind of work. */
export function priorityOf(settings: Settings, kind: PriorityKind): ProviderId {
  if (settings.mode !== "automatic") return settings.mode;
  return kind === "chat" ? settings.primary : (settings.creationOrder ?? settings.fallbackOrder)[0] ?? settings.primary;
}

/** The order of fallback behind the first choice. */
export function priorityOrder(settings: Settings, kind: PriorityKind): ProviderId[] {
  const first = priorityOf(settings, kind);
  return normalizeOrder(first, kind === "chat" ? settings.fallbackOrder : (settings.creationOrder ?? settings.fallbackOrder));
}

/** Who really takes the work now: the first in line that is on, linked and not out of quota. */
export function takesWork(order: readonly ProviderId[], visual: Record<ProviderId, ProviderVisualState>, enabled: (id: ProviderId) => boolean): ProviderId | undefined {
  return order.find((id) => enabled(id) && visual[id].tone !== "off" && !visual[id].exhausted);
}

function PriorityTile({ id, chosen, focusable, state, switchedOff, busy, onChoose }: { id: ProviderId; chosen: boolean; focusable: boolean; state: ProviderVisualState; switchedOff: boolean; busy: boolean; onChoose(): void }) {
  const unusable = state.tone === "off" || switchedOff;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      className="ai-tile"
      data-provider={id}
      data-chosen={chosen}
      data-exhausted={state.exhausted}
      tabIndex={focusable ? 0 : -1}
      disabled={unusable || busy}
      onClick={onChoose}
    >
      <ProviderLogo id={id} size={44} on={!unusable} />
      <span className="ai-tile-name">{PROVIDER_NAME[id]}</span>
      <small className="ai-tile-state">{switchedOff ? "Apagado" : state.exhausted ? "Sin cuota" : unusable ? state.text : chosen ? "Primera opción" : "Disponible"}</small>
      <span className="ai-tile-check" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="12" height="12">
          <path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z" />
        </svg>
      </span>
    </button>
  );
}

/** What the card says under the engines, for each way the first choice can be doing. */
export function priorityNote(chosen: ProviderId, using: ProviderId | undefined, behind: readonly ProviderId[], exclusive: boolean, state: ProviderVisualState): string {
  if (exclusive) return `Hasta ahora estaba fijado solo en ${PROVIDER_NAME[chosen]}, sin respaldo. Elegí una prioridad para activar el respaldo automático.`;
  if (!using) return "Ningún motor está disponible ahora. Los pedidos esperan a que vuelva el primero.";
  if (using !== chosen) {
    return state.exhausted ? `${PROVIDER_NAME[chosen]} no tiene cuota: ${PROVIDER_NAME[using]} trabaja en su lugar hasta que vuelva.` : `${PROVIDER_NAME[chosen]} no está disponible ahora: ${PROVIDER_NAME[using]} trabaja en su lugar.`;
  }
  return behind.length > 0 ? `Si ${PROVIDER_NAME[chosen]} se queda sin cuota, pasa solo a ${behind.map((id) => PROVIDER_NAME[id]).join(" y después a ")}.` : "No hay otro motor activo de respaldo.";
}

function PriorityCard({ title, caption, kind, snapshot, visual, busy, onChoose }: { title: string; caption: string; kind: PriorityKind; snapshot: AISnapshot; visual: Record<ProviderId, ProviderVisualState>; busy: boolean; onChoose(id: ProviderId): void }) {
  const chosen = priorityOf(snapshot.settings, kind);
  const order = priorityOrder(snapshot.settings, kind);
  const enabled = (id: ProviderId) => snapshot.settings[providerEnabledKey(id)] !== false;
  const skipped = (id: ProviderId) => kind === "build" && isFuture(snapshot.agents?.[id]?.retryAt);
  const using = takesWork(order, visual, (id) => enabled(id) && !skipped(id));
  const behind = order.filter((id) => id !== chosen && enabled(id));
  const group = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step || busy) return;
    event.preventDefault();
    const options = ALL_PROVIDERS.filter((id) => visual[id].tone !== "off" && enabled(id));
    const next = options[(options.indexOf(chosen) + step + options.length) % options.length];
    if (!next || next === chosen) return;
    onChoose(next);
    window.setTimeout(() => group.current?.querySelector<HTMLElement>(`[data-provider="${next}"]`)?.focus(), 0);
  };
  return (
    <div className="ai-card ai-priority">
      <header className="ai-priority-head">
        <div>
          <h4>{title}</h4>
          <small>{caption}</small>
        </div>
        {using && (
          <span className="ai-active-pill" data-live="true">
            <ProviderLogo id={using} size={20} />
            <span>{using === chosen ? "Usando" : "Reemplaza"} {PROVIDER_NAME[using]}</span>
          </span>
        )}
      </header>
      <div ref={group} className="ai-tiles" role="radiogroup" aria-label={`Prioridad para ${title}`} onKeyDown={move}>
        {ALL_PROVIDERS.map((id) => (
          <PriorityTile key={id} id={id} chosen={chosen === id} focusable={chosen === id} state={visual[id]} switchedOff={!enabled(id)} busy={busy} onChoose={() => onChoose(id)} />
        ))}
      </div>
      <p className="ai-priority-foot">{priorityNote(chosen, using, behind, snapshot.settings.mode !== "automatic", visual[chosen])}</p>
    </div>
  );
}

function ProviderLogo({ id, size = 30, on = true }: { id: ProviderId; size?: number; on?: boolean }) {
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
export function AIGroup({ initialSnapshot = null, initialClaude = null, initialAccounts = null }: { initialSnapshot?: AISnapshot | null; initialClaude?: ClaudeUsageData | null; initialAccounts?: ClaudeAccountsData | null } = {}) {
  const [snapshot, setSnapshot] = useState<AISnapshot | null>(initialSnapshot);
  const [claude, setClaude] = useState<ClaudeUsageData | null>(initialClaude);
  const [accounts, setAccounts] = useState<ClaudeAccountsData | null>(initialAccounts);
  const [expanded, setExpanded] = useState<ProviderId | null>(null);
  const [refreshing, setRefreshing] = useState<ProviderId | null>(null);
  const [login, setLogin] = useState<{ verificationUrl: string; userCode: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = async () => {
    const [next, usage, linked] = await Promise.all([json<AISnapshot>("/api/ai"), json<ClaudeUsageData>("/api/usage"), json<ClaudeAccountsData>("/api/ai/claude/accounts")]);
    if (next) setSnapshot(next);
    if (usage) setClaude(usage);
    if (linked) setAccounts(linked);
  };

  const changeAccounts = (next: ClaudeAccountsData) => {
    setAccounts(next);
    void Promise.all([json<AISnapshot>("/api/ai"), json<ClaudeUsageData>("/api/usage")]).then(([nextSnapshot, usage]) => {
      if (nextSnapshot) setSnapshot(nextSnapshot);
      if (usage) setClaude(usage);
    });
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

  const [saving, setSaving] = useState(false);

  const save = async (patch: Partial<Settings>) => {
    if (!snapshot || saving) return;
    setSaving(true);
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
    setSaving(false);
  };

  const choose = (kind: PriorityKind, id: ProviderId) => {
    if (!snapshot) return;
    void save(prioritySettings(snapshot.settings, kind, id));
  };

  const refreshProvider = async (id: ProviderId) => {
    setRefreshing(id);
    if (id === "claude") {
      const [next, linked] = await Promise.all([json<ClaudeUsageData>("/api/usage/refresh", { method: "POST" }), json<ClaudeAccountsData>("/api/ai/claude/accounts/refresh", { method: "POST" })]);
      if (next) setClaude(next);
      if (linked) setAccounts(linked);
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

  const activeId = snapshot?.active;
  const enabledCount = ALL_PROVIDERS.filter((id) => snapshot?.settings[providerEnabledKey(id)]).length;

  const codexFiveHour = snapshot?.codex.windows?.find((w) => (w.durationMinutes !== undefined && w.durationMinutes <= 360) || w.name === "primary");
  const codexWeekly = snapshot?.codex.windows?.find((w) => (w.durationMinutes !== undefined && w.durationMinutes >= 1440) || w.name === "secondary");

  return (
    <div className="ai-section">
      {snapshot ? (
        <>
          <PriorityCard title="Charla" caption="Chat, voz, WhatsApp y resúmenes" kind="chat" snapshot={snapshot} visual={visual} busy={saving} onChoose={(id) => choose("chat", id)} />
          <PriorityCard title="Construir" caption="Construir, apps, tareas, páginas y mails a clientes" kind="build" snapshot={snapshot} visual={visual} busy={saving} onChoose={(id) => choose("build", id)} />
        </>
      ) : (
        <div className="ai-card ai-priority">
          <p className="ai-priority-foot">Cargando…</p>
        </div>
      )}

      <header className="ai-engines-head">
        <h4>Encendido y cuotas</h4>
        <small>Prendé o apagá cada uno. Un motor apagado no se usa ni se puede elegir como prioridad.</small>
      </header>
      <div className="ai-card ai-providers-card">
        {ALL_PROVIDERS.map((id) => {
          const state = visual[id];
          const status = snapshot?.providers.find((item) => item.id === id);
          const enabled = snapshot?.settings[providerEnabledKey(id)] ?? false;
          const isOpen = expanded === id || (id === "codex" && snapshot?.codex.connected === false);
          const isActive = activeId === id;
          const simple = engineStatus(state, enabled);
          const togglePatch = (checked: boolean): Partial<Settings> => (snapshot ? settingsAfterToggle(snapshot.settings, id, checked) : { [providerEnabledKey(id)]: checked });

          return (
            <div key={id} className="ai-provider-item">
              <div className="ai-row ai-provider-row">
                <button type="button" className="ai-provider-trigger" aria-expanded={isOpen} aria-label={`${PROVIDER_NAME[id]}: ver las cuotas`} onClick={() => setExpanded(expanded === id ? null : id)}>
                  <ProviderLogo id={id} size={36} on={state.tone === "connected" && enabled} />
                  <span className="connection-name">
                    <span className="ai-provider-title">
                      <span className="connection-account">{PROVIDER_NAME[id]}</span>
                      <StatusDot status={ENGINE_DOT[simple.status]} label={simple.text} />
                      {isActive && <span className="ai-live-tag">En uso</span>}
                    </span>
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
                      {accounts && <ClaudeAccounts data={accounts} onChange={changeAccounts} />}
                      {accounts && accounts.accounts.length > 1 && <span className="ai-limit-label">Límites de la cuenta en uso</span>}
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

                  {buildLane(id, snapshot, state).status === "warning" && <p className="ai-limit-note">Para Construir está en pausa: {buildLane(id, snapshot, state).text.replace(/^En pausa: /, "")}. La charla lo sigue usando.</p>}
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
    </div>
  );
}
