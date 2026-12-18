import type { AssistantState } from "@jarvis/contracts";
import type { ActivityStore } from "../activity/activity-store.js";
import { Core } from "../core/Core.js";
import type { LevelReading } from "../core/core-style.js";
import { useElapsed } from "../hooks.js";
import { ActivityLive } from "./ActivityGroup.js";
import { HangUpIcon, MicIcon } from "./icons.js";

interface Props {
  state: AssistantState;
  label: string;
  muted: boolean;
  /** The owner is being heard: «Listo» ends the turn by hand. */
  capturing: boolean;
  /** Why the turn stays open, such as noise without a pause, or that a reply could not be said. */
  hint: string | null;
  /** Development only: the call speaks with the device's own voice. */
  testVoice: boolean;
  activity: ActivityStore;
  getLevels(): LevelReading;
  onMute(): void;
  onFinish(): void;
  onStopReply(): void;
  onHangUp(): void;
}

/**
 * The call on a phone: the core moving with the voices, mute and hang up, «Listo» to end a turn
 * when noise keeps it open and «Callar» to stop a reply. No text; everything said is saved in the chat.
 */
export function CallScreen({ state, label, muted, capturing, hint, testVoice, activity, getLevels, onMute, onFinish, onStopReply, onHangUp }: Props) {
  const elapsed = useElapsed();
  return (
    <div className="call" role="dialog" aria-modal="true" aria-label="Llamada con Jarvis" data-state={state}>
      <ActivityLive store={activity} />
      <div className="call-core">
        <Core state={state} label={label} getLevels={getLevels} />
      </div>
      <p className="call-status" role="status" data-state={state}>
        {muted ? "Micrófono silenciado" : (hint ?? label)} · <span className="call-clock">{elapsed}</span>
      </p>
      {testVoice && <p className="call-test-voice">Voz de prueba</p>}
      <div className="call-actions">
        {capturing && !muted && (
          <button type="button" className="call-pill glass" onClick={onFinish}>
            Listo
          </button>
        )}
        {state === "speaking" && (
          <button type="button" className="call-pill glass" onClick={onStopReply}>
            Callar
          </button>
        )}
      </div>
      <div className="call-controls">
        <button type="button" className="call-button glass" aria-pressed={muted} aria-label={muted ? "Activar micrófono" : "Silenciar micrófono"} onClick={onMute}>
          <MicIcon muted={muted} size={28} />
        </button>
        <button type="button" className="call-button call-hangup" aria-label="Colgar" onClick={onHangUp}>
          <HangUpIcon />
        </button>
      </div>
    </div>
  );
}
