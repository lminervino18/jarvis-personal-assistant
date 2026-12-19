import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDialogFocus, useMediaQuery } from "../hooks.js";
import { OWNER_TIME_ZONE } from "../format.js";
import { fetchCalendar, type CalendarEntry } from "../agenda/api.js";
import { addDays, dayOf, knownZone, periodLabel, rangeOf, shiftDay, startOfDay, visibleDays, type Day, type View } from "../agenda/dates.js";
import { spansOn, toSpan, type Span } from "../agenda/layout.js";
import { DayAgenda, EventDetail, MonthGrid, TimeGrid, WeekStrip, type CalendarProps } from "./AgendaViews.js";
import { LoadProblem } from "./LoadProblem.js";

const REFRESH_MS = 60_000;
const SEVEN_COLUMNS_QUERY = "(min-width: 1180px)";
const VIEW_KEY = "jarvis.agenda.view";

const VIEWS: { id: View; label: string }[] = [
  { id: "day", label: "Día" },
  { id: "week", label: "Semana" },
  { id: "month", label: "Mes" },
];

const STEPS: Record<View, [string, string]> = {
  day: ["Día anterior", "Día siguiente"],
  week: ["Semana anterior", "Semana siguiente"],
  month: ["Mes anterior", "Mes siguiente"],
};

function storedView(): View {
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    return stored === "day" || stored === "month" ? stored : "week";
  } catch {
    return "week";
  }
}

function rememberView(view: View): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    return;
  }
}

interface Loaded {
  from: number;
  to: number;
  events: CalendarEntry[];
}

/**
 * The events of the visible days, asked again every minute while the app is in view. Answers for a
 * range that is no longer visible are dropped, and the owner's zone comes from the server.
 */
function useVisibleEvents(days: readonly Day[]) {
  const [zone, setZone] = useState(OWNER_TIME_ZONE);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const { from, to } = useMemo(() => rangeOf(days, zone), [days, zone]);

  useEffect(() => {
    let live = true;
    const load = () =>
      void fetchCalendar(new Date(from), new Date(to)).then((page) => {
        if (!live) return;
        setNow(Date.now());
        setFailed(!page);
        if (!page) return;
        const ownerZone = knownZone(page.timezone);
        if (ownerZone !== zone) setZone(ownerZone);
        else setLoaded({ from, to, events: page.events });
      });
    load();
    const timer = setInterval(() => document.visibilityState === "visible" && load(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [from, to, zone, attempt]);

  const spans = useMemo(() => loaded?.events.map((event) => toSpan(event, zone)) ?? [], [loaded, zone]);
  const known = useCallback((day: Day) => !!loaded && startOfDay(day, zone) >= loaded.from && startOfDay(addDays(day, 1), zone) <= loaded.to, [loaded, zone]);
  return { zone, spans, known, now, loading: !loaded, failed, retry: () => setAttempt((count) => count + 1) };
}

function Chevron({ back }: { back?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={back ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} />
    </svg>
  );
}

/** The period's name; tapping it opens the system's date picker to jump to any day. */
function PeriodPicker({ label, day, onPick }: { label: string; day: Day; onPick(day: Day): void }) {
  const input = useRef<HTMLInputElement>(null);
  const open = () => {
    try {
      input.current?.showPicker();
    } catch {
      return;
    }
  };
  return (
    <label className="agenda-period">
      <span>{label}</span>
      <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
      <input ref={input} type="date" value={day} aria-label="Elegir una fecha" required onClick={open} onChange={(event) => event.target.value && onPick(event.target.value)} />
    </label>
  );
}

function CalendarView() {
  const wide = useMediaQuery(SEVEN_COLUMNS_QUERY);
  const [view, setView] = useState<View>(storedView);
  const [selected, setSelected] = useState<Day>(() => dayOf(Date.now(), OWNER_TIME_ZONE));
  const [detail, setDetail] = useState<Span | null>(null);
  const days = useMemo(() => visibleDays(view, selected), [view, selected]);
  const { zone, spans, known, now, loading, failed, retry } = useVisibleEvents(days);
  const today = dayOf(now, zone);

  const choose = (next: View) => {
    rememberView(next);
    setView(next);
  };
  const openDay = (day: Day) => {
    setSelected(day);
    choose("day");
  };
  const props: CalendarProps = { zone, spans, today, now, known, onOpen: setDetail };
  const [previous, next] = STEPS[view];

  return (
    <>
      <div className="agenda-toolbar">
        <div className="agenda-views" role="radiogroup" aria-label="Vista">
          {VIEWS.map((option) => (
            <button key={option.id} type="button" role="radio" aria-checked={view === option.id} className="agenda-view" onClick={() => choose(option.id)}>
              {option.label}
            </button>
          ))}
        </div>
        <button type="button" className="agenda-today" disabled={selected === today} onClick={() => setSelected(today)}>
          Hoy
        </button>
        <div className="agenda-nav">
          <button type="button" className="agenda-step" aria-label={previous} onClick={() => setSelected(shiftDay(view, selected, -1))}>
            <Chevron back />
          </button>
          <PeriodPicker label={periodLabel(view, selected, today)} day={selected} onPick={setSelected} />
          <button type="button" className="agenda-step" aria-label={next} onClick={() => setSelected(shiftDay(view, selected, 1))}>
            <Chevron />
          </button>
        </div>
      </div>
      <div className="build-list agenda-body" aria-busy={loading}>
        {failed && <LoadProblem text="No pude traer la agenda. Revisá la conexión." onRetry={retry} />}
        {(!failed || days.every(known)) && (
          <>
            {view === "day" && known(selected) && spansOn(selected, spans).length === 0 && <p className="agenda-free">Día libre</p>}
            {view === "day" && <TimeGrid days={days} {...props} />}
            {view === "week" && wide && <TimeGrid days={days} onDay={openDay} {...props} />}
            {view === "week" && !wide && <WeekStrip days={days} selected={selected} onSelect={setSelected} {...props} />}
            {view === "month" && <MonthGrid days={days} selected={selected} wide={wide} onSelect={setSelected} onDay={openDay} {...props} />}
            {view !== "day" && !wide && <DayAgenda day={selected} {...props} />}
          </>
        )}
      </div>
      {detail && <EventDetail span={detail} zone={zone} onClose={() => setDetail(null)} />}
    </>
  );
}

interface Props {
  onClose(): void;
  embedded?: boolean;
}

/** Agenda: day, week and month of everything JARVIS scheduled; the owner asks JARVIS to add, move or cancel. */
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
      className={`build agenda${embedded ? " build-embedded" : ""}`}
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
      <CalendarView />
    </section>
  );
}
