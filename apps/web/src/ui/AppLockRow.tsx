import { useEffect, useState } from "react";
import { appLockStatus, type AppLockStatus, type JarvisApp } from "../native/app.js";
import { RowIcon } from "./SettingsParts.js";

const SENSOR: Record<AppLockStatus["biometry"], string> = {
  faceID: "Face ID",
  touchID: "Touch ID",
  opticID: "Optic ID",
  none: "el código",
};

function help(lock: AppLockStatus, sensor: string): string {
  if (!lock.available) return "Para usarlo, poné un código en el iPhone.";
  if (lock.enabled) return "Te lo pido al abrir la app y al volver después de un minuto afuera.";
  return `Al abrir la app te pido ${sensor}. Si no te reconoce, entrás con el código del iPhone.`;
}

/** «Pedir Face ID al abrir» in the iPhone app; nothing outside it or in versions without the lock. */
export function AppLockRow({ app, initialLock }: { app: JarvisApp; initialLock?: AppLockStatus }) {
  const [lock, setLock] = useState<AppLockStatus | null>(initialLock ?? null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (initialLock) return;
    let alive = true;
    void appLockStatus(app).then((status) => alive && setLock(status ?? null));
    return () => {
      alive = false;
    };
  }, [app, initialLock]);
  if (!lock) return null;

  const sensor = SENSOR[lock.biometry];
  const toggle = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { enabled } = await app.setAppLock({ enabled: !lock.enabled });
      setLock({ ...lock, enabled });
    } catch {
      setMessage("No cambió: no pude confirmar que eras vos.");
    }
    setBusy(false);
  };

  return (
    <div className="group">
      <label className="row">
        <span className="row-lead">
          <RowIcon glyph="lock" tone="green" />
          <span>Pedir {sensor} al abrir</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={lock.enabled}
          disabled={busy || !lock.available}
          onChange={() => void toggle()}
        />
      </label>
      <p className="group-footer" role="status">
        {message ?? help(lock, sensor)}
      </p>
    </div>
  );
}
