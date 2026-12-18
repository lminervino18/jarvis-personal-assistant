import { useCallback, useEffect, useRef, useState } from "react";
import { useDialogFocus } from "../hooks.js";
import { addDays, fetchCalendar, formatTime, weekDays, weekLabel, weekStart, type CalendarEntry } from "../agenda/api.js";
import { LoadProblem } from "./LoadProblem.js";

const CALENDAR_REFRESH_MS = 60_000;

function CalendarView() {
  const [start, setStart] = useState(() => weekStart(new Date()));
  const [events, setEvents] = useState<CalendarEntry[] | "loading" | "failed">("loading");
  const refresh = useCallback(() => void fetchCalendar(start, addDays(start, 7)).then((next) => setEvents(next ?? "failed")), [start]);
  useEffect(() => {
    setEvents("loading");
    refresh();
    const timer = setInterval(refresh, CALENDAR_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const today = new Date().toDateString();
  return (
    <>
      <div className="work-week">
        <button type="button" className="work-chip" aria-label="Semana anterior" onClick={() => setStart(addDays(start, -7))}>
          ‹
        </button>
        <strong>{weekLabel(start)}</strong>
        <button type="button" className="work-chip" aria-label="Semana siguiente" onClick={() => setStart(addDays(start, 7))}>
          ›
        </button>
        <button type="button" className="work-chip" onClick={() => setStart(weekStart(new Date()))}>
          Hoy
        </button>
      </div>
      {events === "loading" && <p className="transfer-message">Cargando…</p>}
      {events === "failed" && <LoadProblem text="No pude traer la agenda. Revisá la conexión." onRetry={() => void refresh()} />}
      {Array.isArray(events) && (
        <ol className="work-days">
          {weekDays(start, events).map(({ date, events: day }) => (
            <li key={date.toISOString()} className="work-day" data-today={date.toDateString() === today}>
              <h3>{date.toLocaleDateString("es-AR", { weekday: "long", day: "numeric" })}</h3>
              {day.length === 0 ? (
                <p className="work-empty">Libre</p>
              ) : (
                <ul>
                  {day.map((event) => (
                    <li key={`${event.id}:${event.startUtc}`} className="work-event">
                      <span className="work-event-time">{event.allDay ? "Todo el día" : formatTime(event.startUtc)}</span>
                      <span className="work-event-title">{event.title}</span>
                      {event.location?.startsWith("https://") && (
                        <a href={event.location} target="_blank" rel="noreferrer noopener">
                          Entrar
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

interface Props {
  onClose(): void;
  embedded?: boolean;
}

/** Agenda: the week of everything JARVIS scheduled; the owner asks JARVIS to add, move or cancel. */
export function AgendaScreen({ onClose, embedded }: Props) {
  const dialog = useRef<HTMLElement>(null);
  useDialogFocus(dialog, !embedded);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);

  return (
    <section
      ref={dialog}
      className={`build work${embedded ? " build-embedded" : ""}`}
      {...(embedded ? {} : { role: "dialog", "aria-modal": true, tabIndex: -1 })}
      aria-labelledby="agenda-title"
    >
      <header className="build-header">
        <div>
          <h2 id="agenda-title">Agenda</h2>
          <p>Lo que JARVIS te agendó. Pedile por voz o por escrito que agende, mueva o cancele.</p>
        </div>
        {!embedded && (
          <button type="button" className="build-done" onClick={onClose}>
            Listo
          </button>
        )}
      </header>
      <div className="build-list work-list">
        <CalendarView />
      </div>
    </section>
  );
}
