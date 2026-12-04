import { useEffect, useState } from "react";

type ProviderId = "claude" | "codex";
interface Settings { mode: "automatic" | ProviderId; primary: ProviderId; claudeEnabled: boolean; codexEnabled: boolean }
interface Window { bucket: string; name: string; usedPercent: number; durationMinutes?: number; resetsAt?: string }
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
}
interface ClaudeWindow { utilization: number; resetsAt?: string; checkedAt: string; stale?: boolean }
interface ClaudeUsage { session?: ClaudeWindow; week?: ClaudeWindow; opusWeek?: ClaudeWindow; sonnetWeek?: ClaudeWindow; checkedAt: string; allowed?: boolean; stale?: boolean }

const label = (id: ProviderId) => id === "claude" ? "Claude" : "Codex";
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

function availability(id: ProviderId, status: Snapshot["providers"][number] | undefined, codex: Snapshot["codex"] | undefined): string {
  if (!status?.enabled || !status.available) return "No disponible";
  if (id === "codex" && codex?.stale) return "Último dato conocido";
  if (id === "codex") return codex?.ordinaryUsageAllowed === true ? "Cuota disponible" : codex?.ordinaryUsageAllowed === false && codex.credits?.hasCredits ? "Créditos disponibles" : "No verificado";
  return status.turns > 0 ? "Último turno correcto" : "No verificado";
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
    const settings = { ...snapshot.settings, ...patch };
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

  return <section className="group ai-group" aria-label="Inteligencia artificial">
    <h3 className="ai-title">Inteligencia artificial</h3>
    <div className="row"><span>Motor</span><select aria-label="Motor de inteligencia artificial" value={snapshot?.settings.mode ?? "automatic"} onChange={(e) => void save({ mode: e.target.value as Settings["mode"] })} disabled={!snapshot}>
      <option value="automatic">Automático</option><option value="claude">Solo Claude</option><option value="codex" disabled={!snapshot?.providers.find((item) => item.id === "codex")?.installed}>Solo Codex</option>
    </select></div>
    {snapshot?.settings.mode === "automatic" && <div className="row"><span>Principal</span><select aria-label="Proveedor principal" value={snapshot.settings.primary} onChange={(e) => void save({ primary: e.target.value as ProviderId })}><option value="claude">Claude</option><option value="codex">Codex</option></select></div>}
    <div className="row"><span>Activo</span><span className="row-value">{snapshot?.active ? `${label(snapshot.active)} · ${snapshot.activeModel ?? "No disponible"}` : "No disponible"}</span></div>
    {!!snapshot?.pending && (snapshot.pending.queued > 0 || snapshot.pending.running > 0 || snapshot.pending.blocked > 0) && <div className="row"><span>Solicitudes conservadas</span><span className="row-value">{snapshot.pending.queued} pendientes · {snapshot.pending.running} retomando · {snapshot.pending.blocked} requieren revisión</span></div>}
    {(["claude", "codex"] as const).map((id) => {
      const status = snapshot?.providers.find((item) => item.id === id);
      const enabled = id === "claude" ? snapshot?.settings.claudeEnabled : snapshot?.settings.codexEnabled;
      return <div key={id} className="ai-provider">
        <div className="row"><button type="button" className="ai-expand" aria-expanded={expanded === id} onClick={() => setExpanded(expanded === id ? null : id)}>{expanded === id ? "⌄" : "›"} {label(id)}</button><span className="row-value">{availability(id, status, snapshot?.codex)}</span><input type="checkbox" role="switch" className="switch" aria-label={`Habilitar ${label(id)}`} checked={enabled ?? false} onChange={(e) => void save(id === "claude" ? { claudeEnabled: e.target.checked } : { codexEnabled: e.target.checked })} /></div>
        {expanded === id && <div className="ai-detail">
          <div className="usage-head"><span>Cuenta</span><span className="row-value">{id === "codex" ? snapshot?.codex.account ?? "No disponible" : "No disponible"}</span></div>
          <div className="usage-head"><span>Plan</span><span className="row-value">{id === "codex" ? snapshot?.codex.plan ?? "No disponible" : "No disponible"}</span></div>
          <div className="usage-head"><span>Modelo en uso</span><span className="row-value">{snapshot?.active === id ? snapshot.activeModel ?? "No disponible" : "No disponible"}</span></div>
          {id === "claude" ? <><UsageWindow title="Sesión" percent={claude?.session ? claude.session.utilization * 100 : undefined} reset={claude?.session?.resetsAt} staleAt={claude?.session?.stale ? claude.session.checkedAt : undefined} /><UsageWindow title="Semana" percent={claude?.week ? claude.week.utilization * 100 : undefined} reset={claude?.week?.resetsAt} staleAt={claude?.week?.stale ? claude.week.checkedAt : undefined} />{claude?.opusWeek && <UsageWindow title="Semana Opus" percent={claude.opusWeek.utilization * 100} reset={claude.opusWeek.resetsAt} staleAt={claude.opusWeek.stale ? claude.opusWeek.checkedAt : undefined} />}{claude?.sonnetWeek && <UsageWindow title="Semana Sonnet" percent={claude.sonnetWeek.utilization * 100} reset={claude.sonnetWeek.resetsAt} staleAt={claude.sonnetWeek.stale ? claude.sonnetWeek.checkedAt : undefined} />}</>
            : snapshot?.codex.windows?.length ? snapshot.codex.windows.map((window) => <UsageWindow key={`${window.bucket}-${window.name}`} title={`${window.bucket} · ${window.durationMinutes ?? "?"} min`} percent={window.usedPercent} reset={window.resetsAt} staleAt={snapshot.codex.stale ? snapshot.codex.checkedAt ?? undefined : undefined} />) : <UsageWindow title="Consumo" />}
          {id === "codex" && <div className="usage-head"><span>Créditos disponibles</span><span className="row-value">{snapshot?.codex.credits?.unlimited ? "Ilimitados (según Codex)" : snapshot?.codex.credits?.balance ? snapshot.codex.credits.balance : snapshot?.codex.credits?.hasCredits === false ? "Sin créditos" : "No disponible"}</span></div>}
          <div className="usage-head"><span>{id === "claude" && claude?.stale || id === "codex" && snapshot?.codex.stale ? "Último dato conocido" : "Última actualización"}</span><span className="row-value">{stamp(id === "claude" ? claude?.checkedAt : snapshot?.codex.checkedAt)}</span></div>
          <div className="ai-actions"><button type="button" className="row-link" onClick={() => void refreshUsage(id)}>Actualizar consumo</button>{id === "codex" && (snapshot?.codex.connected ? <button type="button" className="row-link" onClick={() => void disconnect()}>Desvincular</button> : <button type="button" className="row-link" onClick={() => void connect()}>Conectar ChatGPT</button>)}</div>
          {id === "codex" && login && <p className="group-footer">Abrí <a href={login.verificationUrl} target="_blank" rel="noreferrer">ChatGPT</a> e ingresá el código <strong>{login.userCode}</strong>.</p>}
          {id === "claude" && <p className="group-footer">El consumo se actualiza con los eventos del SDK durante turnos normales; consultar aquí no gasta cuota.</p>}
          {id === "codex" && <p className="group-footer">Codex usa las herramientas personales y adjuntos compatibles del chat; Construir y las tareas de desarrollo también disponen de un adaptador Codex.</p>}
          {id === "codex" && <details className="ai-history"><summary>Cuota y créditos</summary><p className="group-footer">Las barras muestran solo datos publicados por Codex; «No disponible» no significa 0 %. JARVIS usa primero la cuota incluida y, si Codex informa créditos existentes disponibles, puede seguir con ellos. No compra créditos ni usa facturación por API, pero una recarga automática que ya tengas activada en ChatGPT puede generar cargos. Revisá tu saldo y esa opción en <a href="https://chatgpt.com/codex/settings/usage" target="_blank" rel="noreferrer">Uso de Codex</a>.</p></details>}
        </div>}
      </div>;
    })}
    <p className="group-footer">{snapshot ? `${snapshot.switches} cambios automáticos. ${snapshot.lastSwitch ? `Último: ${label(snapshot.lastSwitch.from)} → ${label(snapshot.lastSwitch.to)} (${snapshot.lastSwitch.reason}).` : "Sin cambios registrados."}` : "Cargando…"} {message}</p>
    {!!snapshot?.history?.length && <details className="ai-history"><summary>Historial de disponibilidad</summary><ul>{snapshot.history.slice(-5).reverse().map((event, index) => <li key={`${event.at}-${index}`}>{stamp(event.at)} · {label(event.provider)} · {event.event}</li>)}</ul></details>}
  </section>;
}
