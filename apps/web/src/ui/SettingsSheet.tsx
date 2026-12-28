import { ConnectionsGroup } from "./ConnectionsGroup.js";
import { DevicesGroup } from "./DevicesGroup.js";
import { AppLockRow } from "./AppLockRow.js";
import { LocationRow } from "./LocationRow.js";
import { TranscriptionRow } from "./TranscriptionRow.js";
import { ContactsRow } from "./ContactsRow.js";
import { NotificationLevelsGroup } from "./NotificationLevelsGroup.js";
import { AIGroup } from "./AIGroup.js";
import { AppStatusGroup } from "./AppStatusGroup.js";
import { SpendGroup } from "./SpendGroup.js";
import { FastLaneSwitch, VoiceDiagnosticsGroup } from "./VoiceDiagnosticsGroup.js";
import { AzureGroup } from "./AzureGroup.js";
import { ProductProvidersGroup } from "./ProductProvidersGroup.js";
import { ChromeExtensionGroup } from "./ChromeExtensionGroup.js";
import { RowIcon, SettingsSection, StatusDot, type DotStatus } from "./SettingsParts.js";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useDialogFocus } from "../hooks.js";
import type { PushResult } from "../conversation/session.js";
import { readPushStatus, type PushStatus } from "../pwa/push.js";
import { sendTestNotification } from "../notifications/api.js";
import { nativeApp } from "../native/app.js";

interface Props {
  speech: boolean;
  speakerOn: boolean;
  online: boolean;
  demo?: boolean;
  onToggleSpeaker(): void;
  onEnablePush(): Promise<PushResult>;
  onLogout?(): void;
}

const pushLabel: Record<PushStatus, string> = {
  install: "Requiere instalar",
  unsupported: "No disponible",
  blocked: "Bloqueadas",
  off: "Desactivadas",
  on: "Activadas",
};

const pushDot: Record<PushStatus, DotStatus> = {
  install: "warning",
  unsupported: "idle",
  blocked: "off",
  off: "off",
  on: "on",
};

const pushHelp: Record<PushStatus, string> = {
  install: "En el iPhone, tocá Compartir y elegí «Agregar a inicio». Después abrí Jarvis desde el ícono y volvé acá.",
  unsupported: "Este navegador no permite notificaciones.",
  blocked: "Las bloqueaste antes. Habilitalas en Ajustes del iPhone › Notificaciones › Jarvis.",
  off: "Te aviso de recordatorios, tareas terminadas y lo que me pidas.",
  on: "Probalo: decime «recordame tomar agua en un minuto» y bloqueá el teléfono.",
};

function usePushStatus(): [PushStatus | null, () => void] {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    void readPushStatus().then((next) => alive && setStatus(next));
    return () => {
      alive = false;
    };
  }, [version]);
  return [status, () => setVersion((current) => current + 1)];
}

/** The iPhone app's version and build, or null outside the app. */
function useAppVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void nativeApp()
      ?.info()
      .then((info) => alive && setVersion(`${info.version} (${info.build})`))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return version;
}

/** The settings themselves: voice, notifications and the account. */
export function Settings({ speech, speakerOn, online, demo, onToggleSpeaker, onEnablePush, onLogout }: Props) {
  const [push, refreshPush] = usePushStatus();
  const appVersion = useAppVersion();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const enablePush = async () => {
    setBusy(true);
    const result = await onEnablePush();
    setBusy(false);
    setMessage(result.ok ? null : result.message);
    refreshPush();
  };
  const sendTest = async () => {
    setBusy(true);
    const sent = await sendTestNotification();
    setBusy(false);
    setMessage(sent ? "Listo: te llega en unos segundos. Bloqueá el teléfono para verlo." : "No pude mandarlo. Probá de nuevo en un rato.");
  };

  const app = nativeApp();
  const showVoice = speech || Boolean(app);
  return (
    <>
      {showVoice && (
        <SettingsSection id="voice" title="Voz" caption="Cómo te escucho y cómo te hablo" glyph="mic" tone="violet">
          {speech && (
            <div className="group">
              <label className="row">
                <span className="row-lead">
                  <RowIcon glyph="speaker" tone="blue" />
                  <span>Leer respuestas en voz alta</span>
                </span>
                <input type="checkbox" role="switch" className="switch" checked={speakerOn} onChange={onToggleSpeaker} />
              </label>
              <p className="group-footer">En la llamada siempre te respondo hablando.</p>
            </div>
          )}
          {app && <TranscriptionRow app={app} />}
        </SettingsSection>
      )}

      {!demo && (
        <SettingsSection id="engines" title="Motores" caption="Qué inteligencia trabaja en cada cosa" glyph="chip" tone="cyan">
          <AIGroup />
        </SettingsSection>
      )}

      <SettingsSection id="notifications" title="Notificaciones" caption="Qué te aviso y cómo te llega" glyph="bell" tone="orange">
        <div className="group">
          <div className="row">
            <span className="row-lead">
              <RowIcon glyph="bell" tone="orange" />
              <span className="row-name">
                Avisos en el teléfono
                {push && <StatusDot status={pushDot[push]} label={pushLabel[push]} />}
              </span>
            </span>
            {push === "off" && (
              <button type="button" className="pill-button" aria-label="Activar notificaciones" disabled={busy || !online} onClick={() => void enablePush()}>
                {busy ? "Activando…" : "Activar"}
              </button>
            )}
            {push === "on" && !demo && (
              <button type="button" className="pill-button" aria-label="Mandarme un aviso de prueba" disabled={busy || !online} onClick={() => void sendTest()}>
                {busy ? "Mandando…" : "Probar"}
              </button>
            )}
          </div>
          <p className="group-footer" role="status">
            {message ?? (push ? pushHelp[push] : "")}
          </p>
        </div>
        {!demo && <NotificationLevelsGroup />}
      </SettingsSection>

      {!demo && (
        <SettingsSection id="connections" title="Conexiones" caption="Las cuentas que JARVIS usa por vos" glyph="link" tone="green">
          <ConnectionsGroup />
          {app && <ContactsRow app={app} />}
        </SettingsSection>
      )}

      {!demo && (
        <SettingsSection id="app" title="App" caption="Dónde va tu último cambio del iPhone" glyph="phone" tone="green">
          <AppStatusGroup />
        </SettingsSection>
      )}

      {!demo && (
        <SettingsSection id="spend" title="Gastos" caption="Servidor, ElevenLabs, Groq y Azure: lo pagado y lo que falta" glyph="pin" tone="orange">
          <SpendGroup />
          <AzureGroup />
        </SettingsSection>
      )}

      {!demo && (
        <SettingsSection id="product-providers" title="Productos de Ovante" caption="Las cuentas donde vive lo que se le entrega a cada cliente" glyph="devices" tone="green">
          <ProductProvidersGroup />
        </SettingsSection>
      )}

      {!demo && (
        <SettingsSection id="voice-diagnostics" title="Diagnóstico de voz" caption="Carril rápido y cuánto tardan las llamadas" glyph="mic" tone="violet">
          <FastLaneSwitch />
          <VoiceDiagnosticsGroup />
        </SettingsSection>
      )}

      {!demo && (
        <SettingsSection id="chrome" title="Extensión de Chrome" caption="Guías, claves y el link para compartir el Grabador" glyph="browser" tone="cyan">
          <ChromeExtensionGroup />
        </SettingsSection>
      )}

      {!demo && (
        <SettingsSection id="devices" title="Dispositivos" caption="Los que entran con su propio acceso" glyph="devices" tone="blue">
          <DevicesGroup />
        </SettingsSection>
      )}

      {onLogout && (
        <SettingsSection id="account" title="Cuenta" caption={app ? "Face ID, ubicación y sesión" : "Tu sesión"} glyph="person" tone="gray">
          {app && <AppLockRow app={app} />}
          {app && <LocationRow app={app} />}
          <div className="group">
            {appVersion && (
              <div className="row">
                <span className="row-lead">
                  <RowIcon glyph="phone" tone="green" />
                  <span>App para iPhone</span>
                </span>
                <span className="row-value">{appVersion}</span>
              </div>
            )}
            <button type="button" className="row row-action row-danger" onClick={onLogout}>
              <span className="row-lead">
                <RowIcon glyph="exit" tone="red" />
                <span>Cerrar sesión</span>
              </span>
            </button>
          </div>
        </SettingsSection>
      )}
      {demo && <p className="group-footer">Modo demo: datos ficticios.</p>}
    </>
  );
}

const DISMISS_PX = 80;

/** iOS-style settings sheet for the phone; dragging its header down closes it, like «Listo». */
export function SettingsSheet({ onClose, ...settings }: Props & { onClose(): void }) {
  const sheet = useRef<HTMLElement>(null);
  const drag = useRef<{ start: number; distance: number } | null>(null);
  useDialogFocus(sheet);

  const move = (distance: number, animate: boolean) => {
    const element = sheet.current;
    if (!element) return;
    element.style.transition = animate ? "transform 0.2s ease-out" : "none";
    element.style.transform = distance > 0 ? `translateY(${distance}px)` : "";
  };
  const grab = (event: PointerEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest("button")) return;
    drag.current = { start: event.clientY, distance: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pull = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current.distance = Math.max(0, event.clientY - drag.current.start);
    move(drag.current.distance, false);
  };
  const release = () => {
    const distance = drag.current?.distance ?? 0;
    drag.current = null;
    if (distance > DISMISS_PX) return onClose();
    move(0, true);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section ref={sheet} className="sheet" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabIndex={-1} onClick={(event) => event.stopPropagation()}>
        <div className="sheet-handle" onPointerDown={grab} onPointerMove={pull} onPointerUp={release} onPointerCancel={release}>
          <span className="sheet-grabber" aria-hidden="true" />
          <header className="sheet-header">
            <h2 id="settings-title">Configuración</h2>
            <button type="button" className="sheet-done" onClick={onClose}>
              Listo
            </button>
          </header>
        </div>
        <div className="sheet-body">
          <Settings {...settings} />
        </div>
      </section>
    </div>
  );
}
