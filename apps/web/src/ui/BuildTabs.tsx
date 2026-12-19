import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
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

const MENU_WIDTH = 240;
const MENU_EDGE = 12;

/** A session's status in a word, for its tab and screen readers. */
export function sessionStatusLabel(status: BuildSessionStatus): string {
  return STATUS[status].label;
}

/** The repository a session from before 2026-12-19 works on, by its name alone, for its tab; nothing for JARVIS. */
export function tabProject(session: BuildSessionSummary): string | undefined {
  if (session.project === "jarvis" || !session.projectName) return undefined;
  return session.projectName.split("/").at(-1);
}

/** Whether a session is still doing something on the server: closing its tab does not stop it. */
export function sessionBusy(session: BuildSessionSummary): boolean {
  return session.status === "thinking" || session.status === "working" || session.status === "queued" || session.publishing === true;
}

interface Props {
  sessions: BuildSessionSummary[];
  current?: string;
  /** Sessions whose tab the owner closed on this device; they keep running. */
  hidden: string[];
  online: boolean;
  panelId: string;
  onSelect(id: string): void;
  onReopen(id: string): void;
  onCreate(): void;
  /** Starts renaming a session; called inside the tap, so the field can take the focus on iPhone. */
  onRename(id: string): void;
  onHide(id: string): void;
  /** Stops a session, archives its unpublished work and takes it out of the list. */
  onDelete(id: string): void;
}

type Menu = { left: number; confirm: boolean };

/** Which ends of the tab strip hide tabs, so its edges can fade where there is more to scroll. */
function useOverflow(strip: RefObject<HTMLDivElement | null>, count: number): { start: boolean; end: boolean } {
  const [overflow, setOverflow] = useState({ start: false, end: false });
  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    const measure = () => {
      const start = element.scrollLeft > 2;
      const end = element.scrollLeft + element.clientWidth < element.scrollWidth - 2;
      setOverflow((last) => (last.start === start && last.end === end ? last : { start, end }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [strip, count]);
  return overflow;
}

/**
 * The sessions as tabs, each with its status dot, in a strip that scrolls sideways when they do not
 * fit. The selected tab has «⋯» for renaming, closing or deleting it. Arrows, Home and End move between
 * tabs; Delete closes the focused one (the session keeps running and can be reopened from «Cerradas»).
 */
export function BuildTabs({ sessions, current, hidden, online, panelId, onSelect, onReopen, onCreate, onRename, onHide, onDelete }: Props) {
  const shown = sessions.filter((session) => session.id === current || !hidden.includes(session.id));
  const closed = sessions.filter((session) => session.id !== current && hidden.includes(session.id));
  const selected = shown.find((session) => session.id === current);
  const tabs = useRef(new Map<string, HTMLButtonElement>());
  const row = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const overflow = useOverflow(strip, shown.length);

  useEffect(() => {
    if (current) tabs.current.get(current)?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
    setMenu(null);
  }, [current]);

  useEffect(() => {
    if (!menu && !closedOpen) return;
    const away = (event: PointerEvent) => {
      if (row.current?.contains(event.target as Node)) return;
      setMenu(null);
      setClosedOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setMenu(null);
      setClosedOpen(false);
    };
    document.addEventListener("pointerdown", away);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", escape, true);
    };
  }, [menu, closedOpen]);

  const toggleMenu = (anchor: HTMLElement) => {
    if (menu) return setMenu(null);
    const box = row.current?.getBoundingClientRect();
    const lane = strip.current?.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    const start = box && lane ? lane.left - box.left : MENU_EDGE;
    const width = box?.width ?? MENU_WIDTH;
    const left = Math.max(start, Math.min(at.right - (box?.left ?? 0) - MENU_WIDTH, width - MENU_WIDTH - MENU_EDGE));
    setClosedOpen(false);
    setMenu({ left, confirm: false });
  };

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

  const fade = [overflow.start ? "start" : "", overflow.end ? "end" : ""].filter(Boolean).join(" ");

  return (
    <div ref={row} className="build-tabs-row">
      <div
        ref={strip}
        className="build-tabs"
        {...(fade ? { "data-fade": fade } : {})}
        onScroll={() => menu && setMenu(null)}
        onWheel={(event) => {
          if (event.deltaX === 0 && fade) event.currentTarget.scrollLeft += event.deltaY;
        }}
      >
        <div className="build-tablist" role="tablist" aria-label="Sesiones de Construir">
          {shown.map((session, index) => {
            const isCurrent = session.id === current;
            return (
              <div key={session.id} className="build-tab" data-selected={isCurrent}>
                <button
                  ref={(element) => {
                    if (element) tabs.current.set(session.id, element);
                    else tabs.current.delete(session.id);
                  }}
                  id={`build-tab-${session.id}`}
                  type="button"
                  role="tab"
                  className="build-tab-button"
                  aria-selected={isCurrent}
                  aria-controls={panelId}
                  tabIndex={isCurrent ? 0 : -1}
                  title={session.name}
                  onClick={() => onSelect(session.id)}
                  onKeyDown={(event) => onKey(event, index, session.id)}
                >
                  <StatusDot status={STATUS[session.status].dot} label={STATUS[session.status].label} />
                  <span className="build-tab-name">{session.name}</span>
                  {tabProject(session) && <span className="build-tab-project">{tabProject(session)}</span>}
                </button>
                {isCurrent && (
                  <button
                    type="button"
                    className="build-tab-more"
                    aria-label={`Opciones de «${session.name}»`}
                    aria-haspopup="menu"
                    aria-expanded={menu !== null}
                    aria-controls="build-session-menu"
                    onClick={(event) => toggleMenu(event.currentTarget)}
                  >
                    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden="true">
                      <path fill="currentColor" d="M6 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Zm6 0a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Zm6 0a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Z" />
                    </svg>
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {closed.length > 0 && (
          <button
            type="button"
            className="build-closed-toggle"
            aria-expanded={closedOpen}
            aria-controls="build-closed-list"
            onClick={() => {
              setMenu(null);
              setClosedOpen(!closedOpen);
            }}
          >
            Cerradas ({closed.length})
          </button>
        )}
      </div>
      <button type="button" className="tone-pill build-new" disabled={!online} onClick={onCreate}>
        <span aria-hidden="true">+</span> Nueva
      </button>

      {menu && selected && (
        <div id="build-session-menu" className="build-menu" style={{ left: menu.left }}>
          {menu.confirm ? (
            <div className="build-confirm" role="alertdialog" aria-labelledby="build-confirm-title" aria-describedby="build-confirm-text">
              <p id="build-confirm-title" className="build-confirm-title">
                ¿Borrar «{selected.name}»?
              </p>
              <p id="build-confirm-text" className="build-confirm-text">
                Se frena, lo que no publicó queda guardado aparte y sale de la lista. El historial no se pierde.
              </p>
              <div className="build-confirm-actions">
                <button type="button" className="tone-pill" data-tone="gray" onClick={() => setMenu({ ...menu, confirm: false })}>
                  Cancelar
                </button>
                <button
                  type="button"
                  className="tone-pill"
                  data-tone="red"
                  disabled={!online}
                  onClick={() => {
                    setMenu(null);
                    onDelete(selected.id);
                  }}
                >
                  Borrar
                </button>
              </div>
            </div>
          ) : (
            <ul role="menu" aria-label={`Opciones de «${selected.name}»`}>
              <li role="none">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!online}
                  onClick={() => {
                    setMenu(null);
                    onRename(selected.id);
                  }}
                >
                  Renombrar
                </button>
              </li>
              <li role="none">
                <button
                  type="button"
                  role="menuitem"
                  disabled={shown.length < 2}
                  {...(shown.length < 2 ? { title: "Es la única pestaña abierta" } : {})}
                  onClick={() => {
                    setMenu(null);
                    onHide(selected.id);
                  }}
                >
                  Cerrar pestaña
                </button>
              </li>
              <li role="none">
                <button type="button" role="menuitem" className="build-menu-danger" disabled={!online} onClick={() => setMenu({ ...menu, confirm: true })}>
                  Borrar sesión
                </button>
              </li>
            </ul>
          )}
        </div>
      )}

      {closedOpen && closed.length > 0 && (
        <ul id="build-closed-list" className="build-closed-list">
          {closed.map((session) => (
            <li key={session.id}>
              <button
                type="button"
                onClick={() => {
                  setClosedOpen(false);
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
  );
}
