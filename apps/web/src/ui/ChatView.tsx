import { useEffect, useRef, useState, type RefObject } from "react";
import { uploadChatAttachment } from "../attachments/upload.js";
import { attachTransfer } from "../transfers/api.js";
import { stateLabel } from "../conversation/assistant-state.js";
import { Core } from "../core/Core.js";
import type { Session, SessionSnapshot } from "../conversation/session.js";
import { useFreshStart } from "../hooks.js";
import { appScanner, nativeApp } from "../native/app.js";
import { playWelcome } from "../welcome.js";
import { Composer } from "./Composer.js";
import { Thread } from "./Thread.js";

/** The audio-blocked banner and the latest notice, wherever the owner is looking. */
export function Notices({ session, snapshot }: { session: Session; snapshot: SessionSnapshot }) {
  const { notice } = snapshot;
  return (
    <>
      {snapshot.audioBlocked && (
        <div className="banner glass" role="status">
          <span>El navegador bloqueó el audio.</span>
          <button type="button" className="button primary" onClick={() => void session.enableAudio()}>
            Activar audio
          </button>
        </div>
      )}
      {notice && (
        <div className={`banner glass banner-${notice.level}`} role={notice.level === "error" ? "alert" : "status"}>
          <span>{notice.text}</span>
          <button type="button" className="button quiet" onClick={() => session.dismissNotice()}>
            Cerrar
          </button>
        </div>
      )}
    </>
  );
}

interface Props {
  session: Session;
  snapshot: SessionSnapshot;
  dock: RefObject<HTMLDivElement | null>;
  hidden?: boolean;
  demo?: boolean;
  onCall?(): void;
  /** False while Construir or Configuración covers the chat. */
  active?: boolean;
  onTransfer?(files: File[]): void;
}

/** The written session: the thread, its notices and the composer. */
export function ChatView({ session, snapshot, dock, hidden, demo, onCall, active = true, onTransfer }: Props) {
  const online = snapshot.connection === "ready";
  const { thread } = snapshot;
  const fresh = useFreshStart(snapshot.callActive || snapshot.busy);
  const greeted = useRef<number | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const [scanner, setScanner] = useState<() => Promise<File | null>>();
  useEffect(() => {
    const app = nativeApp();
    if (app && !demo) void appScanner(app).then((scan) => setScanner(() => scan));
  }, [demo]);
  useEffect(() => {
    if (demo || snapshot.busy) return;
    let alive = true;
    void fetch("/api/ai", { credentials: "same-origin" }).then((response) => response.ok ? response.json() as Promise<{ active?: string; activeModel?: string }> : null).then((state) => {
      if (alive) setProvider(state?.active ? `${state.active === "claude" ? "Claude" : state.active === "codex" ? "Codex" : "Antigravity"}${state.activeModel && state.activeModel !== "No disponible" ? ` · ${state.activeModel}` : ""}` : null);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [demo, snapshot.busy]);
  useEffect(() => {
    if (fresh.since === null || greeted.current === fresh.since || demo) return;
    greeted.current = fresh.since;
    void playWelcome(session);
  }, [fresh.since, demo, session]);
  const since = fresh.since;
  const earlier = since === null ? 0 : thread.messages.filter((message) => Date.parse(message.at) <= since).length;
  const empty = thread.messages.length === earlier && !thread.transcript && (earlier > 0 || !thread.hasMore);

  return (
    <div className="chat" hidden={hidden} inert={!active}>
      {provider && <div className="ai-chat-indicator" aria-label={`Motor activo: ${provider}`}>{provider}</div>}
      {!empty && (
        <div className="chat-top-core" aria-hidden="true">
          <Core state={snapshot.state} label={stateLabel(snapshot.state)} getLevels={session.getLevels} />
        </div>
      )}
      <Thread
        thread={thread}
        actions={session}
        activity={session.activity}
        since={since}
        earlier={earlier}
        onReveal={fresh.reveal}
        onLoadOlder={() => session.loadOlder()}
        placeholder={
          empty && (
            <section className="chat-empty" aria-label="Inicio">
              <div className="chat-empty-core">
                <Core state={snapshot.state} label={stateLabel(snapshot.state)} getLevels={session.getLevels} />
              </div>
              <h2>{snapshot.ownerName ? `Hola, ${snapshot.ownerName}` : "Hola"}</h2>
              <p>Escribime, dictame o llamame.</p>
              {earlier > 0 && (
                <button type="button" className="button chat-earlier" onClick={fresh.reveal}>
                  Ver conversación anterior
                </button>
              )}
            </section>
          )
        }
      />
      <div className="dock" ref={dock}>
        <Notices session={session} snapshot={snapshot} />
        <Composer
          online={online}
          busy={snapshot.busy && !snapshot.callActive}
          dictation={snapshot.dictation}
          dictated={snapshot.dictated}
          dictationPartial={snapshot.dictationPartial}
          levels={session.getLevels}
          onSend={(text, attachments) => session.sendText(text, attachments)}
          onDictate={() => session.startDictation()}
          onDictationStop={(send) => session.stopDictation(send)}
          onDictationCancel={() => session.cancelDictation()}
          onStop={() => session.stopAll()}
          onCall={snapshot.callActive ? undefined : onCall}
          active={active}
          onAttach={demo ? undefined : uploadChatAttachment}
          onPickTransfer={demo ? undefined : attachTransfer}
          onFocus={() => session.warm()}
          onTransfer={onTransfer}
          onScan={scanner}
        />
      </div>
    </div>
  );
}
