import { useEffect, useState } from "react";
import { RowIcon, StatusDot } from "./SettingsParts.js";

/** A device with its own access (`GET /api/devices`): the iPhone app's share token or a voice terminal. */
export interface DeviceAccess {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  scopes: string[] | null;
}

const ARMED_MS = 4000;

async function fetchDevices(): Promise<DeviceAccess[] | undefined> {
  const response = await fetch("/api/devices", { credentials: "same-origin" }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const body = (await response.json()) as { devices: DeviceAccess[] };
  return body.devices.filter((device) => !device.revokedAt);
}

async function revokeDevice(id: string): Promise<boolean> {
  const response = await fetch(`/api/devices/${id}/revoke`, { method: "POST", credentials: "same-origin" }).catch(() => undefined);
  return response?.ok === true;
}

function kind(device: DeviceAccess): string {
  if (!device.scopes) return "Terminal de voz";
  return device.scopes.includes("glance") ? "Compartir y widgets" : "Compartir con JARVIS";
}

/** When the device last reached JARVIS, in the owner's own time zone. */
export function lastUse(device: DeviceAccess, now = new Date()): string {
  if (!device.lastSeenAt) return "Todavía sin usar";
  const seen = new Date(device.lastSeenAt);
  const time = seen.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (seen.toDateString() === now.toDateString()) return `Usado hoy a las ${time}`;
  return `Usado el ${seen.toLocaleDateString("es-AR", { day: "numeric", month: "numeric" })}`;
}

/** Devices that reach JARVIS with their own token instead of the owner's session, each with a revoke button that asks for a second tap. */
export function DevicesGroup({ initialDevices }: { initialDevices?: DeviceAccess[] } = {}) {
  const [devices, setDevices] = useState<DeviceAccess[] | "loading" | "failed">(initialDevices ?? "loading");
  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => void fetchDevices().then((next) => setDevices(next ?? "failed"));
  useEffect(() => {
    if (!initialDevices) refresh();
  }, [initialDevices]);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(null), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const revoke = async (id: string) => {
    if (busy) return;
    if (armed !== id) return setArmed(id);
    setArmed(null);
    setBusy(id);
    const revoked = await revokeDevice(id);
    setBusy(null);
    setError(revoked ? null : "No pude revocarlo. Probá de nuevo.");
    refresh();
  };

  if (devices === "loading") return <p className="group-footer">Cargando…</p>;
  if (devices === "failed") return <p className="group-footer">No pude traer los dispositivos.</p>;
  return (
    <div className="group">
      {devices.map((device) => (
        <div key={device.id} className="row connection-row">
          <RowIcon glyph="phone" tone={device.scopes ? "green" : "violet"} />
          <span className="connection-name">
            <span className="connection-account-line">
              <span className="connection-account">{device.name}</span>
              <StatusDot status="on" label="Con acceso" />
            </span>
            <small className="connection-note">
              {kind(device)} · {lastUse(device)}
            </small>
          </span>
          <button
            type="button"
            className="connection-button"
            data-danger="true"
            data-armed={armed === device.id}
            disabled={busy === device.id}
            aria-label={`Revocar ${device.name}`}
            onClick={() => void revoke(device.id)}
          >
            {busy === device.id ? "…" : armed === device.id ? "Confirmar" : "Revocar"}
          </button>
        </div>
      ))}
      <p className="group-footer" role="status">
        {error ??
          (armed
            ? "Tocá Confirmar: el acceso se corta en el momento."
            : devices.length
              ? "Revocar corta ese acceso en el momento. La app del iPhone pide uno nuevo la próxima vez que la abras con tu sesión."
              : "Ningún dispositivo tiene acceso propio todavía.")}
      </p>
    </div>
  );
}
