import { useEffect, useState } from "react";

type ProviderId = "claude" | "codex" | "antigravity";
type AntigravityFamily = "auto" | "gemini" | "claude";
const ALL_PROVIDERS: readonly ProviderId[] = ["claude", "codex", "antigravity"];

interface Settings {
  mode: "automatic" | ProviderId;
  primary: ProviderId;
  claudeEnabled: boolean;
  codexEnabled: boolean;
  antigravityEnabled: boolean;
  antigravityFamily: AntigravityFamily;
  fallbackOrder: ProviderId[];
}
interface Window { bucket: string; name: string; usedPercent: number; durationMinutes?: number; resetsAt?: string }
interface AntigravityWindow { pool: "gemini" | "claude"; group: string; bucket: string; name: string; window: string; usedPercent: number; remainingFraction: number; resetsAt?: string }
interface AntigravityPool { pool: "gemini" | "claude"; name: string; available: boolean; retryAfterMs?: number; windows: AntigravityWindow[] }
interface AntigravityStatus {
  installed: boolean;
  connected: boolean;
  stale?: boolean;
  plan?: string | null;
  pools?: Partial<Record<"gemini" | "claude", AntigravityPool>>;
  windows?: AntigravityWindow[];
  models?: { id: string; label: string; pool: "gemini" | "claude" }[];
  checkedAt?: string | null;
}
interface Snapshot {
  settings: Settings;
  active?: ProviderId;
  activeModel?: string;
  switches: number;
  lastSwitch?: { from: ProviderId; to: ProviderId; reason: string; at: string };
  history?: { provider: ProviderId; event: string; at: string }[];
  pending?: { queued: number; running: number; blocked: number };
  providers: { id: ProviderId; installed: boolean; enabled: boolean; available: boolean; retryAt?: string; turns: number; averageResponseMs?: number; capabilities?: { streaming: boolean; sessions: boolean; jarvisTools: boolean; attachments: boolean; codeExecution: boolean } }[];
  codex: { connected: boolean; stale?: boolean; ordinaryUsageAllowed?: boolean; account?: string | null; plan?: string | null; windows?: Window[]; credits?: { hasCredits: boolean; unlimited: boolean; balance?: string }; checkedAt?: string | null };
  antigravity?: AntigravityStatus;
}
interface ClaudeWindow { utilization: number; resetsAt?: string; checkedAt: string; stale?: boolean }
interface ClaudeUsage { session?: ClaudeWindow; week?: ClaudeWindow; opusWeek?: ClaudeWindow; sonnetWeek?: ClaudeWindow; checkedAt: string; allowed?: boolean; stale?: boolean }

const label = (id: ProviderId) => id === "claude" ? "Claude" : id === "codex" ? "Codex" : "Antigravity";
const stamp = (iso?: string | null) => iso ? new Date(iso).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" }) : "No disponible";

async function json<T>(url: string, init?: RequestInit): Promise<T | null> {
  try { const response = await fetch(url, { credentials: "same-origin", ...init }); return response.ok ? await response.json() as T : null; } catch { return null; }
}

function UsageWindow({ title, percent, reset, staleAt }: { title: string; percent?: number; reset?: string; staleAt?: string }) {
  const valid = percent !== undefined && Number.isFinite(percent);
  const used = valid ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
  return <div className="ai-window">
    <div className="usage-head"><span>{title}</span><span className="row-value">{valid ? `${used} %` : "No disponible"}{reset ? ` · reinicia ${stamp(reset)}` : ""}{staleAt ? ` · dato de ${stamp(staleAt)}` : ""}</span></div>
    {valid && <div className="usage-bar" role="meter" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used}><div className="usage-fill" data-level={used >= 90 ? "high" : used >= 70 ? "mid" : "low"} style={{ width: `${used}%` }} /></div>}
  </div>;
}

function availability(id: ProviderId, status: Snapshot["providers"][number] | undefined, snapshot: Snapshot | null): string {
  if (!status?.installed) return "No instalado";
  if (!status.enabled || !status.available) return "No disponible";
  if (id === "codex") {
    const codex = snapshot?.codex;
    if (codex?.stale) return "Último dato conocido";
    return codex?.ordinaryUsageAllowed === true ? "Cuota disponible" : codex?.ordinaryUsageAllowed === false && codex.credits?.hasCredits ? "Créditos disponibles" : "No verificado";
  }
  if (id === "antigravity") {
    const agy = snapshot?.antigravity;
    if (!agy?.installed) return "No instalado";
    if (!agy.connected) return "Sin vincular";
    if (agy.stale) return "Último dato conocido";
    const family = snapshot?.settings.antigravityFamily ?? "auto";
    const pools = family === "gemini" ? (["gemini"] as const) : family === "claude" ? (["claude"] as const) : (["gemini", "claude"] as const);
    return pools.some((pool) => agy.pools?.[pool]?.available !== false) ? "Cuota disponible" : "Cuota agotada";
  }
  return status.turns > 0 ? "Último turno correcto" : "No verificado";
}

function normalizeOrder(primary: ProviderId, current: readonly ProviderId[] | undefined): ProviderId[] {
  const result: ProviderId[] = [primary];
  for (const id of current ?? []) if (!result.includes(id)) result.push(id);
  for (const id of ALL_PROVIDERS) if (!result.includes(id)) result.push(id);
  return result;
}

/** Owner-only provider controls. Unknown plan and quota values are never synthesized. */
export function AIGroup() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [claude, setClaude] = useState<ClaudeUsage | null>(null);
  const [expanded, setExpanded] = useState<ProviderId | null>(null);
  const [login, setLogin] = useState<{ verificationUrl: string; userCode: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const refresh = async () => {
    const [next, usage] = await Promise.all([json<Snapshot>("/api/ai"), json<ClaudeUsage>("/api/usage")]);
    setSnapshot(next); setClaude(usage);
  };
  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (!login || snapshot?.codex.connected) return;
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(timer);
  }, [login, snapshot?.codex.connected]);
  useEffect(() => { if (snapshot?.codex.connected) setLogin(null); }, [snapshot?.codex.connected]);
  const save = async (patch: Partial<Settings>) => {
    if (!snapshot) return;
    setMessage(null);
    const primary = patch.primary ?? snapshot.settings.primary;
    const fallbackOrder = normalizeOrder(primary, patch.fallbackOrder ?? snapshot.settings.fallbackOrder);
    const settings: Settings = { ...snapshot.settings, ...patch, primary, fallbackOrder };
    const next = await json<Snapshot>("/api/ai/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) });
    if (next) setSnapshot({ ...snapshot, ...next }); else setMessage("No pude guardar la configuración.");
  };
  const connect = async () => {
    const result = await json<{ verificationUrl: string; userCode: string }>("/api/ai/codex/connect", { method: "POST" });
    if (result?.verificationUrl && result.userCode) setLogin(result); else setMessage("No pude iniciar la vinculación de Codex.");
  };
  const disconnect = async () => {
    if (!confirm("¿Desvincular la cuenta de ChatGPT del servidor?")) return;
    await json("/api/ai/codex/disconnect", { method: "POST" });
    setLogin(null); await refresh();
  };
  const refreshUsage = async (id: ProviderId) => {
    if (id === "claude") setClaude(await json<ClaudeUsage>("/api/usage/refresh", { method: "POST" }));
    else await json("/api/ai/refresh", { method: "POST" });
    setSnapshot(await json<Snapshot>("/api/ai"));
  };

  const order = snapshot ? normalizeOrder(snapshot.settings.primary, snapshot.settings.fallbackOrder) : [...ALL_PROVIDERS];
  const secondaryChoices = ALL_PROVIDERS.filter((id) => id !== order[0]);
  const secondary = order[1] ?? secondaryChoices[0]!;

  return <section className="group ai-group" aria-label="Inteligencia artificial">
    <h3 className="ai-title">Inteligencia artificial</h3>
    <div className="row"><span>Motor</span><select aria-label="Motor de inteligencia artificial" value={snapshot?.settings.mode ?? "automatic"} onChange={(e) => void save({ mode: e.target.value as Settings["mode"] })} disabled={!snapshot}>
      <option value="automatic">Automático</option>
      <option value="claude" disabled={!snapshot?.providers.find((item) => item.id === "claude")?.installed}>Solo Claude</option>
      <option value="codex" disabled={!snapshot?.providers.find((item) => item.id === "codex")?.installed}>Solo Codex</option>
      <option value="antigravity" disabled={!snapshot?.providers.find((item) => item.id === "antigravity")?.installed}>Solo Antigravity</option>
    </select></div>
    {snapshot?.settings.mode === "automatic" && <>
      <div className="row"><span>Principal</span><select aria-label="Proveedor principal" value={snapshot.settings.primary} onChange={(e) => void save({ primary: e.target.value as ProviderId })}>
        {ALL_PROVIDERS.map((id) => <option key={id} value={id} disabled={!snapshot.providers.find((item) => item.id === id)?.installed}>{label(id)}</option>)}
      </select></div>
      <div className="row"><span>Primer respaldo</span><select aria-label="Primer respaldo" value={secondary} onChange={(e) => {
        const picked = e.target.value as ProviderId;
        const rest = ALL_PROVIDERS.filter((id) => id !== order[0] && id !== picked);
        void save({ fallbackOrder: [order[0]!, picked, ...rest] });
      }}>
        {secondaryChoices.map((id) => <option key={id} value={id} disabled={!snapshot.providers.find((item) => item.id === id)?.installed}>{label(id)}</option>)}
      </select></div>
    </>}
    <div className="row"><span>Activo</span><span className="row-value">{snapshot?.active ? `${label(snapshot.active)} · ${snapshot.activeModel ?? "No disponible"}` : "No disponible"}</span></div>
    {!!snapshot?.pending && (snapshot.pending.queued > 0 || snapshot.pending.running > 0 || snapshot.pending.blocked > 0) && <div className="row"><span>Solicitudes conservadas</span><span className="row-value">{snapshot.pending.queued} pendientes · {snapshot.pending.running} retomando · {snapshot.pending.blocked} requieren revisión</span></div>}
    {ALL_PROVIDERS.map((id) => {
      const status = snapshot?.providers.find((item) => item.id === id);
      const enabled = id === "claude" ? snapshot?.settings.claudeEnabled : id === "codex" ? snapshot?.settings.codexEnabled : snapshot?.settings.antigravityEnabled;
      const togglePatch = (checked: boolean): Partial<Settings> => id === "claude" ? { claudeEnabled: checked } : id === "codex" ? { codexEnabled: checked } : { antigravityEnabled: checked };
      return <div key={id} className="ai-provider">
        <div className="row">
          <button type="button" className="ai-expand" aria-expanded={expanded === id} onClick={() => setExpanded(expanded === id ? null : id)}>{expanded === id ? "⌄" : "›"} {label(id)}</button>
          <span className="row-value">{availability(id, status, snapshot)}</span>
          <input type="checkbox" role="switch" className="switch" aria-label={`Habilitar ${label(id)}`} checked={enabled ?? false} disabled={!status?.installed} onChange={(e) => void save(togglePatch(e.target.checked))} />
        </div>
        {expanded === id && <div className="ai-detail">
          <div className="usage-head"><span>Cuenta</span><span className="row-value">{id === "codex" ? snapshot?.codex.account ?? "No disponible" : id === "antigravity" ? (snapshot?.antigravity?.connected ? "Google (sesión local agy)" : "Sin vincular") : "No disponible"}</span></div>
          <div className="usage-head"><span>Plan</span><span className="row-value">{id === "codex" ? snapshot?.codex.plan ?? "No disponible" : id === "antigravity" ? snapshot?.antigravity?.plan ?? "No disponible" : "No disponible"}</span></div>
          <div className="usage-head"><span>Modelo en uso</span><span className="row-value">{snapshot?.active === id ? snapshot.activeModel ?? "No disponible" : "No disponible"}</span></div>
          {id === "antigravity" && <div className="row"><span>Familia de modelos</span><select aria-label="Familia de modelos de Antigravity" value={snapshot?.settings.antigravityFamily ?? "auto"} onChange={(e) => void save({ antigravityFamily: e.target.value as AntigravityFamily })}>
            <option value="auto">Automático (Gemini → Claude)</option>
            <option value="gemini">Solo Gemini</option>
            <option value="claude">Solo Claude</option>
          </select></div>}
          {id === "claude" && <><UsageWindow title="Sesión" percent={claude?.session ? claude.session.utilization * 100 : undefined} reset={claude?.session?.resetsAt} staleAt={claude?.session?.stale ? claude.session.checkedAt : undefined} /><UsageWindow title="Semana" percent={claude?.week ? claude.week.utilization * 100 : undefined} reset={claude?.week?.resetsAt} staleAt={claude?.week?.stale ? claude.week.checkedAt : undefined} />{claude?.opusWeek && <UsageWindow title="Semana Opus" percent={claude.opusWeek.utilization * 100} reset={claude.opusWeek.resetsAt} staleAt={claude.opusWeek.stale ? claude.opusWeek.checkedAt : undefined} />}{claude?.sonnetWeek && <UsageWindow title="Semana Sonnet" percent={claude.sonnetWeek.utilization * 100} reset={claude.sonnetWeek.resetsAt} staleAt={claude.sonnetWeek.stale ? claude.sonnetWeek.checkedAt : undefined} />}</>}
          {id === "codex" && (snapshot?.codex.windows?.length ? snapshot.codex.windows.map((window) => <UsageWindow key={`${window.bucket}-${window.name}`} title={`${window.bucket} · ${window.durationMinutes ?? "?"} min`} percent={window.usedPercent} reset={window.resetsAt} staleAt={snapshot.codex.stale ? snapshot.codex.checkedAt ?? undefined : undefined} />) : <UsageWindow title="Consumo" />)}
          {id === "antigravity" && (snapshot?.antigravity?.windows?.length
            ? snapshot.antigravity.windows.map((window) => <UsageWindow key={window.bucket} title={`${window.pool === "claude" ? "Claude (AGY)" : "Gemini"} · ${window.window === "5h" ? "5 horas" : window.window === "weekly" ? "Semana" : window.name}`} percent={window.usedPercent} reset={window.resetsAt} staleAt={snapshot.antigravity?.stale ? snapshot.antigravity.checkedAt ?? undefined : undefined} />)
            : <UsageWindow title="Consumo" />)}
          {id === "codex" && <div className="usage-head"><span>Créditos disponibles</span><span className="row-value">{snapshot?.codex.credits?.unlimited ? "Ilimitados (según Codex)" : snapshot?.codex.credits?.balance ? snapshot.codex.credits.balance : snapshot?.codex.credits?.hasCredits === false ? "Sin créditos" : "No disponible"}</span></div>}
          <div className="usage-head"><span>{(id === "claude" && claude?.stale) || (id === "codex" && snapshot?.codex.stale) || (id === "antigravity" && snapshot?.antigravity?.stale) ? "Último dato conocido" : "Última actualización"}</span><span className="row-value">{stamp(id === "claude" ? claude?.checkedAt : id === "codex" ? snapshot?.codex.checkedAt : snapshot?.antigravity?.checkedAt)}</span></div>
          <div className="ai-actions">
            <button type="button" className="row-link" onClick={() => void refreshUsage(id)}>Actualizar consumo</button>
            {id === "codex" && (snapshot?.codex.connected ? <button type="button" className="row-link" onClick={() => void disconnect()}>Desvincular</button> : <button type="button" className="row-link" onClick={() => void connect()}>Conectar ChatGPT</button>)}
          </div>
          {id === "codex" && login && <p className="group-footer">Abrí <a href={login.verificationUrl} target="_blank" rel="noreferrer">ChatGPT</a> e ingresá el código <strong>{login.userCode}</strong>.</p>}
          {id === "claude" && <p className="group-footer">El consumo se actualiza con los eventos del SDK durante turnos normales; consultar aquí no gasta cuota.</p>}
          {id === "codex" && <p className="group-footer">Codex usa las herramientas personales y adjuntos compatibles del chat; Construir y las tareas de desarrollo también disponen de un adaptador Codex.</p>}
          {id === "antigravity" && <p className="group-footer">Usa la sesión oficial de Google AI Pro en Antigravity CLI (`agy`) sin API keys ni créditos pagos adicionales (`useG1Credits: false`). JARVIS asigna automáticamente el modelo adecuado por tarea (chat rápido, resúmenes, planificación, ejecución y revisión).</p>}
          {id === "codex" && <details className="ai-history"><summary>Cuota y créditos</summary><p className="group-footer">Las barras muestran solo datos publicados por Codex; «No disponible» no significa 0 %. JARVIS usa primero la cuota incluida y, si Codex informa créditos existentes disponibles, puede seguir con ellos. No compra créditos ni usa facturación por API, pero una recarga automática que ya tengas activada en ChatGPT puede generar cargos. Revisá tu saldo y esa opción en <a href="https://chatgpt.com/codex/settings/usage" target="_blank" rel="noreferrer">Uso de Codex</a>.</p></details>}
        </div>}
      </div>;
    })}
    <p className="group-footer">{snapshot ? `${snapshot.switches} cambios automáticos. ${snapshot.lastSwitch ? `Último: ${label(snapshot.lastSwitch.from)} → ${label(snapshot.lastSwitch.to)} (${snapshot.lastSwitch.reason}).` : "Sin cambios registrados."}` : "Cargando…"} {message}</p>
    {!!snapshot?.history?.length && <details className="ai-history"><summary>Historial de disponibilidad</summary><ul>{snapshot.history.slice(-5).reverse().map((event, index) => <li key={`${event.at}-${index}`}>{stamp(event.at)} · {label(event.provider)} · {event.event}</li>)}</ul></details>}
  </section>;
}
