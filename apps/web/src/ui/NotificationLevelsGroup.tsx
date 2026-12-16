import { useEffect, useState, type KeyboardEvent } from "react";
import { Glyph, type RowGlyph } from "./SettingsParts.js";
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

const LEVELS: { id: NotificationLevel; label: string; short: string; glyph: RowGlyph }[] = [
  { id: "sound", label: "Suena", short: "Suena", glyph: "bell" },
  { id: "quiet", label: "En silencio", short: "Silencio", glyph: "moon" },
  { id: "off", label: "Nunca", short: "Nunca", glyph: "bellOff" },
];

/** Three ways an alert can arrive, side by side: the chosen one lights up in its color and says its name. */
function LevelPicker({ name, level, onChoose }: { name: string; level: NotificationLevel; onChoose(level: NotificationLevel): void }) {
  const move = (event: KeyboardEvent<HTMLSpanElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const index = LEVELS.findIndex((option) => option.id === level);
    const next = LEVELS[(index + step + LEVELS.length) % LEVELS.length];
    if (!next) return;
    onChoose(next.id);
    const group = event.currentTarget;
    window.setTimeout(() => group.querySelector<HTMLElement>(`[data-level="${next.id}"]`)?.focus(), 0);
  };
  return (
    <span className="level-picker" role="radiogroup" aria-label={`Cómo te llega: ${name}`} onKeyDown={move}>
      {LEVELS.map((option) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          className="level-option"
          data-level={option.id}
          aria-checked={option.id === level}
          aria-label={option.label}
          tabIndex={option.id === level ? 0 : -1}
          onClick={() => option.id !== level && onChoose(option.id)}
        >
          <Glyph glyph={option.glyph} size={15} />
          <span className="level-label" aria-hidden="true">
            {option.short}
          </span>
        </button>
      ))}
    </span>
  );
}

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
        <div key={id} className="row notify-level">
          <span className="notify-level-name">
            <span>{name}</span>
            <small>{hint}</small>
          </span>
          <LevelPicker name={name} level={levels[id]} onChoose={(level) => void choose(id, level)} />
        </div>
      ))}
      <p className="group-footer" role="status">
        {failed ? "No pude guardarlo. Probá de nuevo." : HELP}
      </p>
    </div>
  );
}
