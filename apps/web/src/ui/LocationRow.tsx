import { useEffect, useState } from "react";
import { appLocationSharing, type JarvisApp, type LocationSharing } from "../native/app.js";
import { RowIcon } from "./SettingsParts.js";

/** Opens JARVIS's page in the iPhone's Settings; the app hands this link to iOS. */
export const APP_SETTINGS_URL = "app-settings:";

function help(location: LocationSharing): string {
  if (location.blocked) return "El iPhone no le da la ubicación a JARVIS. Habilitala en Ajustes › JARVIS › Ubicación.";
  if (location.enabled && location.askAgain) {
    return "Elegiste «Permitir una vez»: iOS te va a volver a preguntar cuando JARVIS la necesite. Para que no pregunte más, elegí «Al usar la app» en Ajustes › JARVIS › Ubicación.";
  }
  if (location.enabled && location.precise === false) {
    return "La ubicación exacta está apagada: JARVIS solo sabe la zona. Activala en Ajustes › JARVIS › Ubicación › Ubicación exacta.";
  }
  if (location.enabled) return "Cuando le sirva para algo que le pediste, JARVIS mira una vez dónde estás. Nunca te sigue.";
  return "JARVIS no sabe dónde estás. Si la activás, la mira una vez cuando le sirva para algo que le pediste.";
}

function needsSettings(location: LocationSharing): boolean {
  return location.blocked || (location.enabled && (location.askAgain === true || location.precise === false));
}

async function tryReading(app: JarvisApp): Promise<string> {
  const answer = await app.runPhoneAction({ id: crypto.randomUUID(), kind: "location", payload: {} }).catch(() => ({ ok: false as const, error: "La app no pudo leerla." }));
  if (!answer.ok) return answer.error ?? "No se pudo leer.";
  const accuracy = answer.result?.accuracyMeters;
  return typeof accuracy === "number" ? `Funciona: la leyó con una precisión de ±${Math.round(accuracy)} m.` : "Funciona.";
}

/** «Saber dónde estoy» in the iPhone app; nothing outside it or in versions that cannot read the location. */
export function LocationRow({ app, initialLocation }: { app: JarvisApp; initialLocation?: LocationSharing }) {
  const [location, setLocation] = useState<LocationSharing | null>(initialLocation ?? null);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<string | null>(null);

  useEffect(() => {
    if (initialLocation) return;
    let alive = true;
    void appLocationSharing(app).then((status) => alive && setLocation(status ?? null));
    return () => {
      alive = false;
    };
  }, [app, initialLocation]);
  if (!location) return null;

  const toggle = async () => {
    setBusy(true);
    setCheck(null);
    setLocation(await app.setLocationSharing({ enabled: !location.enabled }).catch(() => location));
    setBusy(false);
  };

  const test = async () => {
    setBusy(true);
    setCheck("Leyendo…");
    setCheck(await tryReading(app));
    setLocation(await app.locationSharing().catch(() => location));
    setBusy(false);
  };

  return (
    <div className="group">
      <label className="row">
        <span className="row-lead">
          <RowIcon glyph="pin" tone="blue" />
          <span>Saber dónde estoy</span>
        </span>
        <input type="checkbox" role="switch" className="switch" checked={location.enabled} disabled={busy} onChange={() => void toggle()} />
      </label>
      <p className="group-footer" role="status">
        {help(location)}
        {check && ` ${check}`}
      </p>
      {(needsSettings(location) || location.enabled) && (
        <div className="location-actions">
          {needsSettings(location) && (
            <a className="connection-button" href={APP_SETTINGS_URL}>
              Abrir Ajustes
            </a>
          )}
          {location.enabled && !location.blocked && (
            <button type="button" className="connection-button" disabled={busy} onClick={() => void test()}>
              Probar
            </button>
          )}
        </div>
      )}
    </div>
  );
}
