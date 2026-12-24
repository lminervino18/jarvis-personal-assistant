import { useEffect, useState } from "react";
import { appPhoneTranscription, type JarvisApp, type PhoneTranscription } from "../native/app.js";
import { RowIcon } from "./SettingsParts.js";

/** «Transcribir en el iPhone» in the app; nothing where the iPhone cannot transcribe Spanish. */
export function TranscriptionRow({ app, initial }: { app: JarvisApp; initial?: PhoneTranscription }) {
  const [transcription, setTranscription] = useState<PhoneTranscription | null>(initial ?? null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initial) return;
    let alive = true;
    void appPhoneTranscription(app).then((status) => alive && setTranscription(status ?? null));
    return () => {
      alive = false;
    };
  }, [app, initial]);
  if (!transcription) return null;

  const toggle = async () => {
    setBusy(true);
    setTranscription(await app.setPhoneTranscription({ enabled: !transcription.enabled }).catch(() => transcription));
    setBusy(false);
  };

  return (
    <div className="group">
      <label className="row">
        <span className="row-lead">
          <RowIcon glyph="mic" tone="violet" />
          <span>Transcribir en el iPhone</span>
        </span>
        <input type="checkbox" role="switch" className="switch" checked={transcription.enabled} disabled={busy} onChange={() => void toggle()} />
      </label>
      <p className="group-footer" role="status">
        {transcription.enabled
          ? "El iPhone pasa a texto lo que decís en la llamada. El dictado del chat lo transcribe JARVIS, que es más rápido y te muestra el texto mientras hablás."
          : "JARVIS pasa a texto lo que decís en la llamada y lo que dictás."}
      </p>
    </div>
  );
}
