import { useEffect, useRef, useState } from "react";

interface Props {
  state: "recording" | "transcribing";
  /** Recording hands-free: the lock was reached, so it goes on until stopped. */
  locked?: boolean;
  levels: () => { input: number };
  /** Finishes recording; `send` sends the transcript instead of writing it into the field. */
  onStop(send: boolean): void;
  onCancel(): void;
}

const BARS = 40;
const SAMPLE_MS = 70;

function useRecordingSeconds(recording: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!recording) return setSeconds(0);
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(timer);
  }, [recording]);
  return seconds;
}

export function Waveform({ levels }: { levels: () => { input: number } }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    const history: number[] = new Array<number>(BARS).fill(0);
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      if (now - last >= SAMPLE_MS) {
        last = now;
        history.shift();
        history.push(levels().input);
        history.forEach((value, index) => {
          const bar = bars.current[index];
          if (bar) bar.style.transform = `scaleY(${0.12 + Math.min(1, value) * 0.88})`;
        });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [levels]);

  return (
    <span className="waveform" aria-hidden="true">
      {Array.from({ length: BARS }, (_, index) => (
        <span key={index} ref={(element) => void (bars.current[index] = element)} />
      ))}
    </span>
  );
}

const LOCK_PATH = "M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2ZM10 7a2 2 0 1 1 4 0v2h-4V7Z";

interface HoldProps {
  levels: () => { input: number };
  /** How far the finger went up toward the lock, 0 to 1. */
  lift: number;
  /** How far it went left toward cancelling, 0 to 1. */
  slide: number;
}

/**
 * The composer while the mic is held down, like WhatsApp: the clock and waveform, a hint to slide
 * left to cancel, and the lock above the finger that fills as it goes up.
 */
export function HoldBar({ levels, lift, slide }: HoldProps) {
  const seconds = useRecordingSeconds(true);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <>
      <div className="field glass dictation holding" role="status" aria-live="polite">
        <span className="sr-only">Escuchando. Soltá para terminar, deslizá hacia arriba para fijar o hacia la izquierda para cancelar.</span>
        <span className="rec-dot" aria-hidden="true" />
        <span className="dictation-clock">{clock}</span>
        <Waveform levels={levels} />
        <span className="hold-cancel" style={{ opacity: 1 - slide, transform: `translateX(${-slide * 24}px)` }} aria-hidden="true">
          ‹ Deslizá para cancelar
        </span>
      </div>
      <div className="hold-lock glass" style={{ transform: `translateY(${-lift * 14}px)`, opacity: 0.55 + lift * 0.45 }} aria-hidden="true">
        <svg viewBox="0 0 24 24" width="18" height="18">
          <path fill="currentColor" d={LOCK_PATH} />
        </svg>
        <span className="hold-chevrons">︿</span>
      </div>
      <div className="round-button hold-mic" style={{ transform: `translate(${-slide * 40}px, ${-lift * 72}px) scale(${1 + lift * 0.1})` }} aria-hidden="true">
        <svg viewBox="0 0 24 24" width="26" height="26">
          <path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V22h2v-3.08A7 7 0 0 0 19 12h-2Z" />
        </svg>
      </div>
    </>
  );
}

/**
 * The composer while dictating: cancel, the live waveform, then the two ways to finish: write the
 * transcript into the field to keep editing, or send it as soon as it is transcribed.
 */
export function DictationBar({ state, locked = false, levels, onStop, onCancel }: Props) {
  const seconds = useRecordingSeconds(state === "recording");
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const recording = state === "recording";

  return (
    <>
      <button type="button" className="glass-button glass" aria-label="Cancelar dictado" onClick={onCancel}>
        <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20">
          <path fill="currentColor" d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z" />
        </svg>
      </button>
      <div className="field glass dictation" role="status" aria-live="polite">
        {recording ? (
          <>
            <span className="sr-only">Escuchando</span>
            {locked && (
              <svg className="lock-badge" viewBox="0 0 24 24" width="16" height="16" aria-label="Grabación fijada">
                <path fill="currentColor" d={LOCK_PATH} />
              </svg>
            )}
            <Waveform levels={levels} />
            <span className="dictation-clock">{clock}</span>
          </>
        ) : (
          <span className="dictation-busy">
            <span className="spinner" aria-hidden="true" />
            Transcribiendo…
          </span>
        )}
        <button type="button" className="field-button dictation-write" aria-label="Escribir lo que dije para editarlo" disabled={!recording} onClick={() => onStop(false)}>
          <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20">
            <path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25ZM20.7 7.04a1 1 0 0 0 0-1.41l-2.33-2.33a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.82-1.84Z" />
          </svg>
        </button>
      </div>
      <button type="button" className="round-button" aria-label="Enviar lo que dije" disabled={!recording} onClick={() => onStop(true)}>
        <svg viewBox="0 0 24 24" aria-hidden="true" width="22" height="22">
          <path fill="currentColor" d="M11 20V7.83l-5.59 5.59L4 12l8-8 8 8-1.41 1.41L13 7.83V20h-2Z" />
        </svg>
      </button>
    </>
  );
}
