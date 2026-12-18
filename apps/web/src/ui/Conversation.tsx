import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Core } from "../core/Core.js";
import { stateLabel } from "../conversation/assistant-state.js";
import type { Session, SessionSnapshot } from "../conversation/session.js";
import { measureViewport, useAssistantAnnouncement, useElapsed, useElementHeight, useMediaQuery, useSnapshot, useViewportRecovery, useVisibleViewport } from "../hooks.js";
import { uploadChatAttachment } from "../attachments/upload.js";
import { BuildScreen } from "./BuildScreen.js";
import { CallScreen } from "./CallScreen.js";
import { ChatView } from "./ChatView.js";
import { GlassLens } from "./GlassLens.js";
import { HangUpIcon, MenuIcon, MicIcon } from "./icons.js";
import { SectionDrawer } from "./SectionDrawer.js";
import { SectionNav, type Section } from "./SectionNav.js";
import { Settings, SettingsSheet } from "./SettingsSheet.js";
import { PublicationsScreen } from "./PublicationsScreen.js";
import { AgendaScreen } from "./AgendaScreen.js";
import { TransfersScreen } from "./TransfersScreen.js";
import { VoiceTraining } from "./VoiceTraining.js";
import { attachTransfer } from "../transfers/api.js";
import { nativeApp, onNotificationTap, prepareSharing, refreshSpotlight } from "../native/app.js";
import { ownerUploads, TRANSFER_ARRIVED } from "../transfers/uploads.js";

interface Props {
  session: Session;
  onLogout?(): void;
  demo?: boolean;
}

type Panel = "jarvis" | "agenda" | "build" | "settings" | "voice" | "transfers" | "publications";

/** Hides the iPhone keyboard before a panel or the sections cover the composer. */
function dismissKeyboard(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

const PANEL_PATHS: Record<string, Panel> = {
  "/voz": "voice",
  "/archivos": "transfers",
  "/transferencias": "transfers",
  "/creaciones": "publications",
  "/publicaciones": "publications",
  "/trabajo": "jarvis",
  "/agenda": "agenda",
  "/construir": "build",
};

/** Where the «Idea» widget opens the app: the chat, with a note started for the owner to finish. */
const IDEA_PATH = "/idea";
const IDEA_PROMPT = "Anotá esta idea: ";
const WIDE_QUERY = "(min-width: 900px)";
const COMPOSER_FALLBACK_PX = 68;

function StatusLine({ snapshot, label }: { snapshot: SessionSnapshot; label: string }) {
  const online = snapshot.connection === "ready";
  return (
    <p role="status" data-state={snapshot.state} data-online={online}>
      {online ? label : "Sin conexión"}
    </p>
  );
}

function CallBar({ session, snapshot, label }: { session: Session; snapshot: SessionSnapshot; label: string }) {
  return (
    <div className="call-bar glass" role="region" aria-label="Llamada con Jarvis">
      <Core state={snapshot.state} label={label} getLevels={session.getLevels} />
      <div className="call-bar-text">
        <strong>En llamada · {useElapsed()}</strong>
        <span>{snapshot.callMuted ? "Micrófono silenciado" : label}</span>
      </div>
      <button type="button" className="glass-button glass" aria-pressed={snapshot.callMuted} aria-label={snapshot.callMuted ? "Activar micrófono" : "Silenciar micrófono"} onClick={() => void session.toggleCallMute()}>
        <MicIcon muted={snapshot.callMuted} />
      </button>
      <button type="button" className="round-button call-hangup" aria-label="Colgar" onClick={() => session.endCall()}>
        <HangUpIcon />
      </button>
    </div>
  );
}

/** The signed-in app: the chat in the middle and its sections in a sidebar on wide screens, or a drawer swiped in on the phone. */
export function Conversation({ session, onLogout, demo }: Props) {
  const snapshot = useSnapshot(session);
  const wide = useMediaQuery(WIDE_QUERY);
  const viewport = useVisibleViewport();
  const announcement = useAssistantAnnouncement(snapshot.thread.messages);
  const dock = useRef<HTMLDivElement>(null);
  const composerHeight = useElementHeight(dock, COMPOSER_FALLBACK_PX);
  const [panel, setPanel] = useState<Panel>(() => PANEL_PATHS[window.location.pathname] ?? "jarvis");
  const [drawer, setDrawer] = useState(false);
  useEffect(() => {
    if (PANEL_PATHS[window.location.pathname] === "jarvis") window.history.replaceState(null, "", "/");
  }, []);
  const refreshBuild = useCallback((sessionId?: string) => session.refreshBuild(sessionId), [session]);
  const viewBuild = useCallback((sessionId: string | null) => session.viewBuild(sessionId), [session]);
  useEffect(() => {
    const open = (url: unknown) => {
      if (url === IDEA_PATH) {
        setPanel("jarvis");
        session.suggest(IDEA_PROMPT);
      } else if (typeof url === "string" && PANEL_PATHS[url]) setPanel(PANEL_PATHS[url]);
    };
    const onMessage = (event: MessageEvent) => open((event.data as { url?: unknown } | null)?.url);
    navigator.serviceWorker?.addEventListener("message", onMessage);
    const stopTaps = onNotificationTap(open);
    return () => {
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      stopTaps();
    };
  }, [session]);
  const showDrawer = useCallback((open: boolean) => {
    if (open) dismissKeyboard();
    setDrawer(open);
  }, []);
  const closePanel = useCallback(() => {
    setPanel("jarvis");
    if (window.location.pathname in PANEL_PATHS) window.history.replaceState(null, "", "/");
  }, []);
  const select = useCallback(
    (section: Section) => {
      dismissKeyboard();
      setDrawer(false);
      if (section === "jarvis") closePanel();
      else setPanel(section);
    },
    [closePanel],
  );
  const label = stateLabel(snapshot.state);
  const online = snapshot.connection === "ready";
  const call = snapshot.capabilities?.stt === true && online ? () => void session.startCall() : undefined;
  const { notice } = snapshot;

  useEffect(() => {
    const app = nativeApp();
    if (!app) return;
    void prepareSharing(app);
    void refreshSpotlight(app);
  }, []);

  useEffect(() => {
    const wake = () => !document.hidden && session.wake();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  }, [session]);

  useEffect(() => {
    if (!notice || notice.level === "error") return;
    const timer = setTimeout(() => session.dismissNotice(), 9000);
    return () => clearTimeout(timer);
  }, [notice, session]);

  const keyboardOpen = viewport?.keyboardOpen === true;
  const app = useRef<HTMLDivElement>(null);
  const reportViewport = useCallback(() => {
    if (app.current) session.reportViewport(measureViewport(app.current));
  }, [session]);
  useViewportRecovery(app, keyboardOpen, online ? reportViewport : undefined);

  const size: CSSProperties = viewport && keyboardOpen ? { height: viewport.height, transform: `translateY(${viewport.offsetTop}px)` } : {};
  const frame = { "--composer-h": `${composerHeight}px`, ...size } as CSSProperties;

  const uploadToTransfers = (files: File[]) => {
    ownerUploads.add(files, () => window.dispatchEvent(new Event(TRANSFER_ARRIVED)));
    setPanel("transfers");
  };

  const build = (embedded: boolean) => (
    <BuildScreen
      embedded={embedded}
      chat={snapshot.buildChat}
      online={online}
      notice={notice}
      dictation={snapshot.dictation}
      dictated={snapshot.dictated}
      dictationPartial={snapshot.dictationPartial}
      levels={session.getLevels}
      onDictate={() => session.startDictation()}
      onDictationStop={(send) => session.stopDictation(send)}
      onDictationCancel={() => session.cancelDictation()}
      onRefresh={refreshBuild}
      onRequest={(text, attachments) => session.requestBuild(text, attachments)}
      {...(demo ? {} : { onAttach: uploadChatAttachment, onPickTransfer: attachTransfer, onTransfer: uploadToTransfers })}
      onStop={() => session.stopBuild()}
      onSession={(action, input) => session.manageBuildSession(action, input)}
      onView={viewBuild}
      onClose={closePanel}
    />
  );

  const settings = {
    speech: snapshot.capabilities?.tts === true,
    speakerOn: snapshot.speakerOn,
    online,
    demo,
    onToggleSpeaker: () => session.toggleSpeaker(),
    onEnablePush: () => session.enablePush(),
    onLogout,
    onTrainVoice: () => setPanel("voice"),
  };

  const voice = (embedded: boolean) => (
    <VoiceTraining embedded={embedded} levels={session.getLevels} onStart={() => session.startSample()} onStop={() => session.stopSample()} onClose={closePanel} />
  );

  const transfers = (embedded: boolean) => <TransfersScreen embedded={embedded} onClose={closePanel} />;
  const publications = (embedded: boolean) => <PublicationsScreen embedded={embedded} onClose={closePanel} />;
  const agenda = (embedded: boolean) => <AgendaScreen embedded={embedded} onClose={closePanel} />;

  const chat = (
    <ChatView
      session={session}
      snapshot={snapshot}
      dock={dock}
      hidden={wide && panel !== "jarvis"}
      active={panel === "jarvis"}
      demo={demo}
      onCall={call}
      onTransfer={uploadToTransfers}
    />
  );

  const sections = <SectionNav current={panel} state={snapshot.state} label={label} online={online} getLevels={session.getLevels} onSelect={select} />;

  const live = (
    <>
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
      <GlassLens />
    </>
  );

  if (wide) {
    return (
      <div ref={app} className="app app-wide" style={frame}>
        <nav className="sidebar" aria-label="Secciones">
          {sections}
        </nav>

        <main className="main">
          {panel === "jarvis" && snapshot.callActive && (
            <header className="session-header">
              <CallBar session={session} snapshot={snapshot} label={label} />
            </header>
          )}
          {chat}
          {panel === "build" && build(true)}
          {panel === "voice" && voice(true)}
          {panel === "transfers" && transfers(true)}
          {panel === "publications" && publications(true)}
          {panel === "agenda" && agenda(true)}
          {panel === "settings" && (
            <section className="settings-page" aria-labelledby="settings-page-title">
              <h2 id="settings-page-title">Configuración</h2>
              <Settings {...settings} />
            </section>
          )}
        </main>
        {live}
      </div>
    );
  }

  return (
    <div ref={app} className={`app app-phone${keyboardOpen ? " keyboard-open" : ""}`} style={frame}>
      {chat}

      <header className="topbar">
        <button type="button" className="glass-button glass topbar-menu" aria-label="Secciones" aria-expanded={drawer} onClick={() => showDrawer(true)}>
          <MenuIcon />
        </button>
        <div className="title-pill glass">
          <Core state={snapshot.state} label={label} getLevels={session.getLevels} onActivate={call} activateLabel="Llamar a Jarvis" />
          <div className="title-text">
            <h1>Jarvis</h1>
            <StatusLine snapshot={snapshot} label={label} />
          </div>
        </div>
      </header>

      {live}
      {snapshot.callActive && (
        <CallScreen
          state={snapshot.state}
          label={label}
          muted={snapshot.callMuted}
          capturing={snapshot.capturing}
          hint={snapshot.callHint}
          activity={session.activity}
          getLevels={session.getLevels}
          onMute={() => void session.toggleCallMute()}
          onFinish={() => session.finishUtterance()}
          onStopReply={() => session.stopReply()}
          onHangUp={() => session.endCall()}
        />
      )}
      {panel === "settings" && <SettingsSheet {...settings} onClose={closePanel} />}
      {panel === "build" && build(false)}
      {panel === "voice" && voice(false)}
      {panel === "transfers" && transfers(false)}
      {panel === "publications" && publications(false)}
      {panel === "agenda" && agenda(false)}
      <SectionDrawer enabled={!snapshot.callActive} open={drawer && !snapshot.callActive} onOpenChange={showDrawer}>
        {sections}
      </SectionDrawer>
    </div>
  );
}
