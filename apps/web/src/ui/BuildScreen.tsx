import { useCallback, useEffect, useRef, useState } from "react";
import type { BuildChatMessage, BuildChatState } from "@jarvis/contracts";
import { Markdown } from "../conversation/markdown.js";
import type { BuildChat, BuildRepos, Notice, SessionSnapshot } from "../conversation/session.js";
import { useDialogFocus } from "../hooks.js";
import type { AttachmentCard, ChatUpload } from "../attachments/upload.js";
import { ActivityBlock, groupThread } from "./BuildActivity.js";
import { BuildTabs, sessionStatusLabel } from "./BuildTabs.js";
import { Composer } from "./Composer.js";

export type BuildSessionAction = "create" | "rename" | "end" | "retry";

interface Props {
  chat: BuildChat | null;
  online: boolean;
  notice: Notice | null;
  dictation: SessionSnapshot["dictation"];
  dictated: SessionSnapshot["dictated"];
  dictationPartial?: string;
  levels: () => { input: number };
  onDictate(): void | Promise<void>;
  onDictationStop(send: boolean): void;
  onDictationCancel(): void;
  /** Asks for a session whole, or for the latest one. */
  onRefresh(sessionId?: string): void;
  onRequest(text: string, attachments: AttachmentCard[]): boolean;
  /** Uploads a file to send with the request; without it, Construir takes text only (demo). */
  onAttach?(file: File): Promise<ChatUpload>;
  onPickTransfer?(id: string): Promise<ChatUpload>;
  onTransfer?(files: File[]): void;
  /** Interrupts the turn of the session on screen. */
  onStop(): void;
  onSession?(action: BuildSessionAction, input?: { sessionId?: string; name?: string; repo?: string }): void;
  /** The owner's repositories «Nueva» offers besides JARVIS; null while they arrive. */
  repos?: BuildRepos | null;
  /** Asks for them when «Nueva» opens; without it, «Nueva» opens a session on JARVIS at once. */
  onListRepos?(): void;
  /** Says which session is on screen, so its notifications stay quiet; `null` when Construir is hidden. */
  onView?(sessionId: string | null): void;
  onClose(): void;
  /** Shown inside the wide layout's main panel instead of covering the screen. */
  embedded?: boolean;
}

const VIEW_MS = 15_000;
const HIDDEN_KEY = "jarvis.build.hidden";
const PANEL_ID = "build-panel";

const publishSteps: Record<string, string> = {
  verify: "verificando",
  prepare: "preparando",
  apply: "aplicando el cambio",
  checks: "chequeo completo",
  commit: "creando el commit",
  push: "subiendo a GitHub",
  deploy: "desplegando",
};

/** How far the agent is, from 0 to 1: its finished steps, and the publication once it publishes. */
export function buildProgress(state: BuildChatState): number | null {
  if (state.publication?.status === "queued") return 0.9;
  if (state.publication?.status === "running") return 0.95;
  if (state.steps.length === 0) return null;
  return state.steps.filter((step) => step.status === "completed").length / state.steps.length;
}

/** One line on what is happening, in the owner's words. */
export function buildStatusLine(state: BuildChatState, now = new Date()): string | null {
  if (state.status === "offline") return "El constructor no está corriendo en el servidor: tu mensaje queda guardado y lo leo cuando arranque.";
  if (state.publication && (state.publication.status === "queued" || state.publication.status === "running")) {
    const step = state.publication.step ? publishSteps[state.publication.step] ?? state.publication.step : "en cola";
    return `Publicando: ${step}…`;
  }
  if (state.status === "waiting" && state.resumeAt) {
    const at = new Date(state.resumeAt);
    const time = at.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
    const day = at.toDateString() === now.toDateString() ? "" : ` del ${at.toLocaleDateString("es-AR", { weekday: "long" })}`;
    return `Esperando que se renueve el plan: sigo solo a las ${time}${day}.`;
  }
  if (state.status === "queued") return "En cola: arranca en cuanto termine otra sesión.";
  if (state.status === "error") return `${state.error ?? "Se trabó."} Tu pedido quedó guardado.`;
  if (state.status === "working") return state.activity ?? "Trabajando…";
  if (state.status === "thinking") return state.activity ?? "Pensando…";
  return null;
}

/** The agent's last message when it is a question the owner has not answered yet. */
export function pendingQuestion(chat: BuildChat | null): BuildChatMessage | undefined {
  const last = chat?.messages.filter((message) => message.role !== "tool").at(-1);
  return last?.role === "assistant" && last.options?.length ? last : undefined;
}

const running = (state: BuildChatState) => state.status === "thinking" || state.status === "working" || state.status === "queued";

function Progress({ state, onStop, onRetry }: { state: BuildChatState; onStop(): void; onRetry?(): void }) {
  const line = buildStatusLine(state);
  const progress = buildProgress(state);
  const publishing = state.publication?.status === "queued" || state.publication?.status === "running";
  const busy = running(state) || publishing;
  if (!line && !busy) return null;
  const tone = state.status === "error" || state.status === "offline" ? "red" : state.status === "queued" || state.status === "waiting" ? "orange" : "cyan";
  return (
    <div className="build-progress surface" data-tone={tone} data-status={state.status}>
      {progress !== null && busy && (
        <div className="build-bar" role="progressbar" aria-label="Avance" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          <div className="build-bar-fill" style={{ width: `${Math.max(4, Math.round(progress * 100))}%` }} />
        </div>
      )}
      <div className="build-progress-line">
        {line && <p>{line}</p>}
        {running(state) && (
          <button type="button" className="tone-pill" data-tone="orange" onClick={onStop}>
            Interrumpir
          </button>
        )}
        {state.status === "error" && onRetry && (
          <button type="button" className="tone-pill" onClick={onRetry}>
            Reintentar
          </button>
        )}
      </div>
      {busy && state.steps.length > 0 && (
        <ol className="build-steps">
          {state.steps.map((step, index) => (
            <li key={index} data-status={step.status}>
              {step.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function SessionName({ name, onRename }: { name: string; onRename?(name: string): void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  if (!onRename) return <h3 className="build-session-name">{name}</h3>;
  if (!editing) {
    return (
      <h3 className="build-session-name">
        <button
          type="button"
          aria-label={`${name}: renombrar`}
          onClick={() => {
            setValue(name);
            setEditing(true);
          }}
        >
          {name}
          <svg viewBox="0 0 24 24" width={14} height={14} aria-hidden="true">
            <path fill="currentColor" d="M3 17.3V21h3.7L17.8 9.9l-3.7-3.7L3 17.3Zm17.7-10.2a1 1 0 0 0 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.7 3.7 1.8-1.8Z" />
          </svg>
        </button>
      </h3>
    );
  }
  const save = () => {
    setEditing(false);
    const next = value.trim();
    if (next && next !== name) onRename(next);
  };
  return (
    <input
      className="build-session-input"
      value={value}
      maxLength={60}
      aria-label="Nombre de la sesión"
      autoFocus
      onChange={(event) => setValue(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") save();
        if (event.key === "Escape") setEditing(false);
      }}
    />
  );
}

function readHidden(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** The tabs the owner closed on this device. Closing a tab never stops its session. */
function useHiddenTabs(): [string[], (next: string[]) => void] {
  const [hidden, setHidden] = useState(readHidden);
  const save = useCallback((next: string[]) => {
    setHidden(next);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
    } catch {
      return;
    }
  }, []);
  return [hidden, save];
}

/** Keeps the server told which session is on screen while Construir is visible. */
function useViewing(sessionId: string | undefined, onView?: (sessionId: string | null) => void): void {
  useEffect(() => {
    if (!onView) return;
    const report = () => onView(document.hidden ? null : (sessionId ?? null));
    report();
    const timer = setInterval(report, VIEW_MS);
    document.addEventListener("visibilitychange", report);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", report);
      onView(null);
    };
  }, [sessionId, onView]);
}

/**
 * Construir: Claude Code sessions on the server, one per tab. A question gets an answer in place; a
 * request to build shows its activity while it works, has it reviewed and publishes on its own.
 * Closing a tab only hides it; «Interrumpir» stops the current turn; «Terminar sesión» stops it and
 * archives its copy.
 */
export function BuildScreen(props: Props) {
  const { chat, online, notice, dictation, dictated, dictationPartial, levels, onDictate, onDictationStop, onDictationCancel, onRefresh, onRequest, onAttach, onPickTransfer, onTransfer, onStop, onSession, onView, onClose, embedded, repos, onListRepos } = props;
  const list = useRef<HTMLOListElement>(null);
  const dialog = useRef<HTMLElement>(null);
  useDialogFocus(dialog, !embedded);
  const [hidden, setHidden] = useHiddenTabs();
  const messages = chat?.messages ?? [];
  const sessions = chat?.sessions ?? [];
  const current = sessions.find((session) => session.id === chat?.sessionId);
  const question = pendingQuestion(chat);
  const lastLength = messages.at(-1)?.text.length ?? 0;
  const entries = groupThread(messages);
  const live = chat ? chat.state.status === "thinking" || chat.state.status === "working" : false;
  const [preparing, setPreparing] = useState<{ repo: string; from?: string; notice: Notice | null }>();
  const waitingFor = preparing && preparing.from === chat?.sessionId && preparing.notice === notice ? preparing.repo : undefined;
  useViewing(chat?.sessionId, onView);

  useEffect(() => {
    if (online) onRefresh();
  }, [onRefresh, online]);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);

  useEffect(() => {
    list.current?.lastElementChild?.scrollIntoView({ block: "end" });
  }, [messages.length, lastLength]);

  const hasMessages = messages.length > 0;
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    let atEnd = true;
    const track = () => {
      atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    };
    const follow = new ResizeObserver(() => {
      if (atEnd) element.scrollTop = element.scrollHeight;
    });
    element.addEventListener("scroll", track, { passive: true });
    follow.observe(element);
    return () => {
      element.removeEventListener("scroll", track);
      follow.disconnect();
    };
  }, [hasMessages]);

  const visible = sessions.filter((session) => !hidden.includes(session.id));
  const other = (id: string) => visible.find((session) => session.id !== id);
  const select = (id: string) => {
    setHidden(hidden.filter((item) => item !== id));
    if (id !== chat?.sessionId) onRefresh(id);
  };
  const hide = (id: string) => {
    const next = other(id);
    if (!next) return;
    setHidden([...hidden.filter((item) => item !== id), id]);
    if (id === chat?.sessionId) onRefresh(next.id);
  };
  const create = (repo?: string) => {
    if (!onSession) return;
    if (repo) setPreparing({ repo, ...(chat?.sessionId ? { from: chat.sessionId } : {}), notice });
    onSession("create", repo ? { repo } : {});
  };
  const end = () => {
    if (!current || !onSession) return;
    if (!confirm(`¿Terminar «${current.name}»? Se frena lo que esté haciendo y su copia del código se archiva; el historial queda guardado.`)) return;
    onSession("end", { sessionId: current.id });
    onRefresh(other(current.id)?.id);
  };

  return (
    <section ref={dialog} className={`build${embedded ? " build-embedded" : ""}`} {...(embedded ? {} : { role: "dialog", "aria-modal": true, tabIndex: -1 })} aria-labelledby="build-title">
      <header className="build-header">
        <div>
          <h2 id="build-title">Construir</h2>
          <p>Sesiones de Claude Code en el servidor: preguntá, pedí cambios y seguí su trabajo en vivo</p>
        </div>
        {!embedded && (
          <button type="button" className="build-done" onClick={onClose}>
            Listo
          </button>
        )}
      </header>

      {chat && onSession && (
        <BuildTabs
          sessions={sessions}
          {...(chat.sessionId ? { current: chat.sessionId } : {})}
          hidden={hidden}
          online={online}
          panelId={PANEL_ID}
          onSelect={select}
          onHide={hide}
          onReopen={select}
          onCreate={create}
          {...(onListRepos ? { repos: repos ?? null, onListRepos } : {})}
        />
      )}
      {waitingFor && (
        <p className="build-preparing" role="status">
          Preparando {waitingFor}: traigo lo último de GitHub…
        </p>
      )}

      {current && (
        <div className="build-session-bar">
          <SessionName key={current.id} name={current.name} {...(onSession ? { onRename: (name: string) => onSession("rename", { sessionId: current.id, name }) } : {})} />
          <span className="build-session-status">
            {current.projectName ?? chat?.projects.find((project) => project.id === current.project)?.name ?? current.project} · {sessionStatusLabel(chat?.state.status ?? current.status)}
          </span>
          {onSession && (
            <div className="build-session-actions">
              <button type="button" className="tone-pill" data-tone="gray" disabled={!other(current.id)} title={other(current.id) ? undefined : "Es la única pestaña abierta"} onClick={() => hide(current.id)}>
                Cerrar pestaña
              </button>
              <button type="button" className="tone-pill" data-tone="red" disabled={!online} onClick={end}>
                Terminar sesión
              </button>
            </div>
          )}
        </div>
      )}

      <div className="build-list" {...(current ? { role: "tabpanel", id: PANEL_ID, "aria-labelledby": `build-tab-${current.id}` } : {})}>
        {chat === null && <p className="build-empty">{online ? "Cargando…" : "Sin conexión con el servidor. Reintento solo en cuanto vuelva."}</p>}
        {chat !== null && messages.length === 0 && (
          <p className="build-empty">
            {sessions.length === 0
              ? "Todavía no hay sesiones. Escribí abajo y arranco una sobre JARVIS, o tocá «Nueva» para elegir uno de tus repositorios. Cada sesión trabaja en su propia copia y sigue corriendo aunque cierres la app."
              : "Contame qué querés que cambie o preguntame cómo funciona algo. Una pregunta la contesto acá; un cambio lo construyo, lo hago revisar y lo publico solo."}
          </p>
        )}
        <ol className="build-thread" ref={list}>
          {entries.map((entry, index) => {
            if (entry.kind === "activity") {
              return (
                <li key={`a${entry.key}`} className="build-turn">
                  <ActivityBlock items={entry.items} live={live && index === entries.length - 1} />
                </li>
              );
            }
            const message = entry.message;
            if (message.role === "owner") {
              return (
                <li key={message.id} className="build-turn">
                  <p className="build-request">{message.text}</p>
                  {message.files && message.files.length > 0 && <p className="build-files">📎 {message.files.join(", ")}</p>}
                </li>
              );
            }
            return (
              <li key={message.id} className="build-turn build-reply">
                <Markdown text={message.text} />
                {message === question && (
                  <div className="build-options" role="group" aria-label="Respuestas">
                    {question.options?.map((option) => (
                      <button key={option} type="button" className="tone-pill build-option" disabled={!online} onClick={() => onRequest(option, [])}>
                        {option}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>

      <div className="build-composer">
        {chat && <Progress state={chat.state} onStop={onStop} {...(onSession && chat.sessionId ? { onRetry: () => onSession("retry", { sessionId: chat.sessionId! }) } : {})} />}
        {notice && (
          <p className={`build-notice build-notice-${notice.level}`} role={notice.level === "error" ? "alert" : "status"}>
            {notice.text}
          </p>
        )}
        <Composer
          online={online}
          busy={false}
          dictation={dictation}
          dictated={dictated}
          {...(dictationPartial ? { dictationPartial } : {})}
          levels={levels}
          onSend={(value, attachments) => onRequest(value, attachments)}
          {...(onAttach ? { onAttach } : {})}
          {...(onPickTransfer ? { onPickTransfer } : {})}
          {...(onTransfer ? { onTransfer } : {})}
          onDictate={onDictate}
          onDictationStop={onDictationStop}
          onDictationCancel={onDictationCancel}
          onStop={() => {}}
          placeholder={chat && running(chat.state) ? "Escribí cuando quieras: le llega mientras trabaja" : question ? "O contestá con tus palabras" : "¿Qué construimos?"}
        />
      </div>
    </section>
  );
}
