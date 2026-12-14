import { useEffect, useState } from "react";
import { fetchNotificationLevels, saveNotificationLevel, type NotificationCategory, type NotificationLevel, type NotificationLevels } from "../notifications/api.js";

const CATEGORIES: { id: NotificationCategory; name: string; hint: string }[] = [
  { id: "approvals", name: "Aprobaciones", hint: "Algo espera tu OK" },
  { id: "reminders", name: "Recordatorios", hint: "Los que me pediste" },
  { id: "whatsapp", name: "WhatsApp", hint: "Tus chats y el vínculo" },
  { id: "leads", name: "Clientes", hint: "Pedidos que encajan con vos" },
  { id: "agents", name: "Agentes", hint: "Tareas en segundo plano" },
  { id: "creations", name: "Creaciones", hint: "Imágenes, videos, páginas y apps" },
  { id: "downloads", name: "Descargas", hint: "Descargas, Drive y archivos" },
  { id: "server", name: "Servidor", hint: "Disco y mantenimiento" },
  { id: "studies", name: "Lecturas de chats", hint: "Cuando termino de leerlos" },
];

const LEVELS: { id: NotificationLevel; label: string }[] = [
  { id: "sound", label: "Suena" },
  { id: "quiet", label: "En silencio" },
  { id: "off", label: "Nunca" },
];

const HELP = "«En silencio» llega igual, pero sin sonido ni vibración. «Nunca» no te lo manda.";

/** One row per kind of alert, each with how it reaches the owner; a change is saved at once. */
export function NotificationLevelsGroup({ initialLevels }: { initialLevels?: NotificationLevels } = {}) {
  const [levels, setLevels] = useState<NotificationLevels | "loading" | "failed">(initialLevels ?? "loading");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!initialLevels) void fetchNotificationLevels().then((next) => setLevels(next ?? "failed"));
  }, [initialLevels]);

  if (levels === "loading") return null;
  if (levels === "failed") {
    return (
      <div className="group">
        <p className="row row-muted">No pude ver qué te aviso.</p>
      </div>
    );
  }

  const choose = async (category: NotificationCategory, level: NotificationLevel) => {
    const before = levels[category];
    setLevels((current) => (typeof current === "object" ? { ...current, [category]: level } : current));
    setFailed(false);
    if (await saveNotificationLevel(category, level)) return;
    setLevels((current) => (typeof current === "object" ? { ...current, [category]: before } : current));
    setFailed(true);
  };

  return (
    <div className="group">
      {CATEGORIES.map(({ id, name, hint }) => (
        <label key={id} className="row notify-level">
          <span className="notify-level-name">
            <span>{name}</span>
            <small>{hint}</small>
          </span>
          <select className="notify-level-value" data-level={levels[id]} value={levels[id]} onChange={(event) => void choose(id, event.target.value as NotificationLevel)}>
            {LEVELS.map((level) => (
              <option key={level.id} value={level.id}>
                {level.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      <p className="group-footer" role="status">
        {failed ? "No pude guardarlo. Probá de nuevo." : HELP}
      </p>
    </div>
  );
}
