import { useRef, useState, type KeyboardEvent } from "react";
import type { BuildSessionStatus, BuildSessionSummary } from "@jarvis/contracts";
import { StatusDot, type DotStatus } from "./SettingsParts.js";

const STATUS: Record<BuildSessionStatus, { dot: DotStatus; label: string }> = {
  idle: { dot: "idle", label: "Libre" },
  queued: { dot: "warning", label: "En cola" },
  thinking: { dot: "on", label: "Pensando" },
  working: { dot: "on", label: "Trabajando" },
  asking: { dot: "warning", label: "Te espera" },
  waiting: { dot: "warning", label: "Esperando" },
  error: { dot: "off", label: "Con error" },
  offline: { dot: "off", label: "Sin conexión" },
};

/** A session's status in a word, for its tab and screen readers. */
export function sessionStatusLabel(status: BuildSessionStatus): string {
  return STATUS[status].label;
}

interface Props {
  sessions: BuildSessionSummary[];
  current?: string;
  /** Sessions whose tab the owner closed on this device; they keep running. */
  hidden: string[];
  online: boolean;
  panelId: string;
  onSelect(id: string): void;
  onHide(id: string): void;
  onReopen(id: string): void;
  onCreate(): void;
}

/**
 * The sessions as tabs, each with its status dot. Arrows, Home and End move between tabs; Delete closes
 * the focused one (the session keeps running and can be reopened from «Cerradas»).
 */
export function BuildTabs({ sessions, current, hidden, online, panelId, onSelect, onHide, onReopen, onCreate }: Props) {
  const shown = sessions.filter((session) => session.id === current || !hidden.includes(session.id));
  const closed = sessions.filter((session) => session.id !== current && hidden.includes(session.id));
  const tabs = useRef(new Map<string, HTMLButtonElement>());
  const [menu, setMenu] = useState(false);

  const focus = (index: number) => {
    const target = shown[(index + shown.length) % shown.length];
    if (!target) return;
    tabs.current.get(target.id)?.focus();
    onSelect(target.id);
  };

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number, id: string) => {
    const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: shown.length - 1 };
    if (event.key in moves) {
      event.preventDefault();
      focus(moves[event.key]!);
    } else if (event.key === "Delete" && shown.length > 1) {
      event.preventDefault();
      onHide(id);
    }
  };

  return (
    <div className="build-tabs-row">
      <div className="build-tabs" role="tablist" aria-label="Sesiones de Construir">
        {shown.map((session, index) => {
          const selected = session.id === current;
          return (
            <button
              key={session.id}
              ref={(element) => {
                if (element) tabs.current.set(session.id, element);
                else tabs.current.delete(session.id);
              }}
              id={`build-tab-${session.id}`}
              type="button"
              role="tab"
              className="build-tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(session.id)}
              onKeyDown={(event) => onKey(event, index, session.id)}
            >
              <StatusDot status={STATUS[session.status].dot} label={STATUS[session.status].label} />
              <span className="build-tab-name">{session.name}</span>
            </button>
          );
        })}
      </div>
      <button type="button" className="tone-pill build-new" disabled={!online} onClick={onCreate}>
        <span aria-hidden="true">+</span> Nueva
      </button>
      {closed.length > 0 && (
        <div className="build-closed">
          <button type="button" className="tone-pill" data-tone="gray" aria-expanded={menu} aria-controls="build-closed-list" onClick={() => setMenu(!menu)}>
            Cerradas ({closed.length})
          </button>
          {menu && (
            <ul id="build-closed-list" className="build-closed-list surface">
              {closed.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setMenu(false);
                      onReopen(session.id);
                    }}
                  >
                    <StatusDot status={STATUS[session.status].dot} label={STATUS[session.status].label} />
                    <span>{session.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
