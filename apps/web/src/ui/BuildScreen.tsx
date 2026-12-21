import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { BuildChatMessage, BuildChatState, BuildSessionSummary } from "@jarvis/contracts";
import { Markdown } from "../conversation/markdown.js";
import type { BuildChat, Notice, SessionSnapshot } from "../conversation/session.js";
import { useDialogFocus, useStickToBottom } from "../hooks.js";
import type { AttachmentCard, ChatUpload } from "../attachments/upload.js";
import { ActivityBlock, groupThread } from "./BuildActivity.js";
import { SecretRequest, openSecrets } from "./BuildSecret.js";
import { answerText, answersOnTap, openQuestions, QuestionOptions, togglePick } from "./BuildQuestion.js";
import { BuildTabs, sessionBusy, sessionStatusLabel } from "./BuildTabs.js";
import { Composer } from "./Composer.js";
import { ArrowDownIcon } from "./icons.js";
import { StatusDot, type DotStatus } from "./SettingsParts.js";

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
  /** What the owner writes; `answer` ties it to the question it answers, so a second tap is dropped. */
  onRequest(text: string, attachments: AttachmentCard[], answer?: { sessionId: string; to: number }): boolean;
  /** Uploads a file to send with the request; without it, Construir takes text only (demo). */
  onAttach?(file: File): Promise<ChatUpload>;
  onPickTransfer?(id: string): Promise<ChatUpload>;
  onTransfer?(files: File[]): void;
  /** Interrupts the turn of the session on screen. */
  onStop(): void;
  /** Creates (always on JARVIS), renames, ends or retries a session. */
  onSession?(action: BuildSessionAction, input?: { sessionId?: string; name?: string }): void;
  /** Says which session is on screen, so its notifications stay quiet; `null` when Construir is hidden. */
  onView?(sessionId: string | null): void;
  onClose(): void;
  /** Shown inside the wide layout's main panel instead of covering the screen. */
  embedded?: boolean;
}

const VIEW_MS = 15_000;
const NOTE_MS = 6_000;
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

/** One line on what is happening, in the owner's words; a wait says what it waits for only when the server says so. */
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
    return `${state.activity ?? "En pausa"}: sigo solo a las ${time}${day}.`;
  }
  if (state.status === "queued") return "En cola: arranca en cuanto termine otra sesión.";
  if (state.status === "error") return `${state.error ?? "Se trabó."} Tu pedido quedó guardado.`;
  if (state.status === "working") return state.activity ?? "Trabajando…";
  if (state.status === "thinking") return state.activity ?? "Pensando…";
  return null;
}

const running = (state: BuildChatState) => state.status === "thinking" || state.status === "working" || state.status === "queued";

function statusDot(state: BuildChatState): DotStatus {
  if (state.status === "error" || state.status === "offline") return "off";
  if (state.status === "queued" || state.status === "waiting") return "warning";
  return "on";
}

/** One compact line under the conversation: what it is doing, how far it is, and «Interrumpir» or «Reintentar». */
function StatusBar({ state, onStop, onRetry }: { state: BuildChatState; onStop(): void; onRetry?(): void }) {
  const [showSteps, setShowSteps] = useState(false);
  const line = buildStatusLine(state);
  const progress = buildProgress(state);
  const publishing = state.publication?.status === "queued" || state.publication?.status === "running";
  const busy = running(state) || publishing;
  if (!line && !busy) return null;
  const done = state.steps.filter((step) => step.status === "completed").length;
  const steps = busy && state.steps.length > 0;
  return (
    <div className="build-status" data-status={state.status}>
      <div className="build-status-line">
        <StatusDot status={statusDot(state)} label={sessionStatusLabel(state.status)} />
        <p>{line ?? "Trabajando…"}</p>
        {steps && (
          <button type="button" className="build-steps-toggle" aria-expanded={showSteps} aria-controls="build-steps" onClick={() => setShowSteps(!showSteps)}>
            {done} de {state.steps.length}
          </button>
        )}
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
      {progress !== null && busy && (
        <div className="build-bar" role="progressbar" aria-label="Avance" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          <div className="build-bar-fill" style={{ width: `${Math.max(4, Math.round(progress * 100))}%` }} />
        </div>
      )}
      {steps && showSteps && (
        <ol id="build-steps" className="build-steps">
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

interface Renaming {
  id: string;
  value: string;
}

/** The session's name in a field, in place of the tabs, saved with Enter or «Guardar» and left with Escape or «Cancelar». */
function RenameRow({ field, renaming, onChange, onSave, onCancel }: { field: RefObject<HTMLInputElement | null>; renaming: Renaming; onChange(value: string): void; onSave(): void; onCancel(): void }) {
  return (
    <form
      className="build-rename"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <input
        ref={field}
        className="build-rename-input"
        value={renaming.value}
        maxLength={60}
        aria-label="Nombre de la sesión"
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }}
      />
      <button type="button" className="tone-pill" data-tone="gray" onClick={onCancel}>
        Cancelar
      </button>
      <button type="submit" className="tone-pill" disabled={!renaming.value.trim()}>
        Guardar
      </button>
    </form>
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

/** The names the owner just gave, shown on the tabs until the server has them. */
function useNewNames(sessions: BuildSessionSummary[]): [BuildSessionSummary[], (id: string, name: string) => void] {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    setNames((last) => {
      const stale = Object.keys(last).filter((id) => sessions.some((session) => session.id === id && session.name === last[id]));
      if (stale.length === 0) return last;
      return Object.fromEntries(Object.entries(last).filter(([id]) => !stale.includes(id)));
    });
  }, [sessions]);
  const named = sessions.map((session) => (names[session.id] && names[session.id] !== session.name ? { ...session, name: names[session.id]! } : session));
  return [named, (id, name) => setNames((last) => ({ ...last, [id]: name }))];
}

/** A short note that goes away by itself. */
function useNote(): [string | null, (text: string | null) => void] {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);
  return [note, setNote];
}

/**
 * Construir: Claude Code sessions on the server, one per tab, every new one on JARVIS. A question gets
 * an answer in place; a request to build shows its activity while it works, has it reviewed and
 * publishes on its own. «⋯» on the selected tab renames it, closes the tab (the session keeps
 * running, under «Cerradas») or deletes the session; «Interrumpir» stops the current turn.
 */
export function BuildScreen(props: Props) {
  const { chat, online, notice, dictation, dictated, dictationPartial, levels, onDictate, onDictationStop, onDictationCancel, onRefresh, onRequest, onAttach, onPickTransfer, onTransfer, onStop, onSession, onView, onClose, embedded } = props;
  const dialog = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const renameField = useRef<HTMLInputElement>(null);
  const sentAnswers = useRef(new Set<number>());
  useDialogFocus(dialog, !embedded);
  const stick = useStickToBottom(scroller, content);
  const [hidden, setHidden] = useHiddenTabs();
  const [sessions, rename] = useNewNames(chat?.sessions ?? []);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [note, setNote] = useNote();
  const [picks, setPicks] = useState<Record<number, string[]>>({});
  const [sent, setSent] = useState<number[]>([]);
  const messages = chat?.messages ?? [];
  const current = sessions.find((session) => session.id === chat?.sessionId);
  const questions = openQuestions(messages);
  const secrets = openSecrets(messages);
  const tapAnswers = answersOnTap(questions);
  const entries = groupThread(messages);
  const live = chat ? chat.state.status === "thinking" || chat.state.status === "working" : false;
  const ownLast = messages.findLast((message) => message.role === "owner")?.id;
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

  useLayoutEffect(() => {
    stick.toEnd();
  }, [chat?.sessionId, ownLast]);

  const visible = sessions.filter((session) => !hidden.includes(session.id));
  const other = (id: string) => visible.find((session) => session.id !== id);
  const select = (id: string) => {
    setNote(null);
    setHidden(hidden.filter((item) => item !== id));
    if (id !== chat?.sessionId) onRefresh(id);
  };
  const hide = (id: string) => {
    const next = other(id);
    const session = sessions.find((item) => item.id === id);
    if (!next || !session) return;
    setHidden([...hidden.filter((item) => item !== id), id]);
    setNote(sessionBusy(session) ? `«${session.name}» sigue trabajando; la encontrás en Cerradas.` : null);
    if (id === chat?.sessionId) onRefresh(next.id);
  };
  const remove = (id: string) => {
    if (!onSession) return;
    onSession("end", { sessionId: id });
    setNote(null);
    if (id === chat?.sessionId) onRefresh(other(id)?.id);
  };
  const beginRename = (id: string) => {
    const session = sessions.find((item) => item.id === id);
    if (!session) return;
    flushSync(() => setRenaming({ id, value: session.name }));
    const field = renameField.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(0, field.value.length);
  };
  const saveRename = () => {
    if (!renaming || !onSession) return;
    const name = renaming.value.trim();
    const before = sessions.find((session) => session.id === renaming.id)?.name;
    setRenaming(null);
    if (!name || name === before) return;
    rename(renaming.id, name);
    onSession("rename", { sessionId: renaming.id, name });
  };

  const sendAnswer = (chosen: Record<number, string[]>) => {
    const last = questions.at(-1);
    if (!chat?.sessionId || !last || questions.some((question) => sentAnswers.current.has(question.id))) return;
    const text = answerText(questions, chosen);
    if (!text.trim() || !onRequest(text, [], { sessionId: chat.sessionId, to: last.id })) return;
    for (const question of questions) sentAnswers.current.add(question.id);
    setSent([...sentAnswers.current]);
  };
  const pick = (question: BuildChatMessage, option: string) => {
    if (sentAnswers.current.has(question.id)) return;
    const next = togglePick(picks, question, option);
    setPicks(next);
    if (tapAnswers) sendAnswer(next);
  };
  const answerReady = questions.length > 0 && questions.every((question) => (picks[question.id]?.length ?? 0) > 0);
  const answered = questions.some((question) => sent.includes(question.id));

  return (
    <section ref={dialog} className={`build build-chat${embedded ? " build-embedded" : ""}`} {...(embedded ? {} : { role: "dialog", "aria-modal": true, tabIndex: -1 })} aria-labelledby="build-title">
      <header className="build-header">
        <h2 id="build-title">Construir</h2>
        {!embedded && (
          <button type="button" className="build-done" onClick={onClose}>
            Listo
          </button>
        )}
      </header>

      {chat && onSession && renaming && (
        <RenameRow field={renameField} renaming={renaming} onChange={(value) => setRenaming({ ...renaming, value })} onSave={saveRename} onCancel={() => setRenaming(null)} />
      )}
      {chat && onSession && !renaming && (
        <BuildTabs
          sessions={sessions}
          {...(chat.sessionId ? { current: chat.sessionId } : {})}
          hidden={hidden}
          online={online}
          panelId={PANEL_ID}
          onSelect={select}
          onReopen={select}
          onCreate={() => onSession("create")}
          onRename={beginRename}
          onHide={hide}
          onDelete={remove}
        />
      )}
      {note && (
        <p className="build-note" role="status">
          {note}
        </p>
      )}

      <div className="build-body">
        <div ref={scroller} className="build-list" {...(current ? { role: "tabpanel", id: PANEL_ID, "aria-labelledby": `build-tab-${current.id}` } : {})}>
          <div ref={content}>
            {chat === null && <p className="build-empty">{online ? "Cargando…" : "Sin conexión con el servidor. Reintento solo en cuanto vuelva."}</p>}
            {chat !== null && messages.length === 0 && (
              <p className="build-empty">
                {sessions.length === 0
                  ? "Todavía no hay sesiones. Escribí abajo y arranco una sobre JARVIS: cada sesión trabaja en su propia copia y sigue aunque cierres la app."
                  : "Contame qué querés que cambie o preguntame cómo funciona algo. Una pregunta la contesto acá; un cambio lo construyo, lo hago revisar y lo publico solo."}
              </p>
            )}
            <ol className="build-thread">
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
                const open = questions.includes(message);
                return (
                  <li key={message.id} className="build-turn build-reply">
                    <div className="build-markdown markdown">
                      <Markdown text={message.text} />
                    </div>
                    {secrets.includes(message) && <SecretRequest message={message} sessionId={chat?.sessionId} online={online} />}
                    {open && <QuestionOptions question={message} picks={picks[message.id] ?? []} sent={sent.includes(message.id)} online={online} onPick={(option) => pick(message, option)} />}
                    {open && !tapAnswers && message === questions.at(-1) && (
                      <button type="button" className="tone-pill build-answer" disabled={!online || !answerReady || answered} onClick={() => sendAnswer(picks)}>
                        {answered ? "Respuesta enviada" : "Responder"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
        {stick.away && (
          <button type="button" className="glass-button glass jump-latest build-jump" aria-label="Ir al último mensaje" onClick={() => stick.toEnd(true)}>
            <ArrowDownIcon />
          </button>
        )}
      </div>

      <div className="build-composer">
        {chat && <StatusBar key={chat.sessionId} state={chat.state} onStop={onStop} {...(onSession && chat.sessionId ? { onRetry: () => onSession("retry", { sessionId: chat.sessionId! }) } : {})} />}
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
          placeholder={chat && running(chat.state) ? "Escribile mientras trabaja" : questions.length > 0 ? "O contestá con tus palabras" : "¿Qué construimos?"}
        />
      </div>
    </section>
  );
}
