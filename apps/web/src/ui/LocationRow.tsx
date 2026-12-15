import { useEffect, useState } from "react";
import { appLocationSharing, type JarvisApp, type LocationSharing } from "../native/app.js";
import { RowIcon } from "./SettingsParts.js";

function help(location: LocationSharing): string {
  if (location.blocked) return "El iPhone no le da la ubicación a JARVIS. Habilitala en Ajustes › JARVIS › Ubicación.";
  if (location.enabled) return "Cuando le sirva para algo que le pediste, JARVIS mira una vez dónde estás. Nunca te sigue.";
  return "JARVIS no sabe dónde estás. Si la activás, la mira una vez cuando le sirva para algo que le pediste.";
}

/** «Saber dónde estoy» in the iPhone app; nothing outside it or in versions that cannot read the location. */
export function LocationRow({ app, initialLocation }: { app: JarvisApp; initialLocation?: LocationSharing }) {
  const [location, setLocation] = useState<LocationSharing | null>(initialLocation ?? null);
  const [busy, setBusy] = useState(false);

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
    setLocation(await app.setLocationSharing({ enabled: !location.enabled }).catch(() => location));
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
      </p>
    </div>
  );
}
