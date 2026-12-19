import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEntry } from "../agenda/api.js";
import { visibleDays } from "../agenda/dates.js";
import { toSpan } from "../agenda/layout.js";
import { AgendaScreen } from "./AgendaScreen.js";
import { DayAgenda, EventDetail, MonthGrid, TimeGrid, WeekStrip, type CalendarProps } from "./AgendaViews.js";

const ZONE = "America/Argentina/Buenos_Aires";
const NOW = Date.parse("2026-12-17T18:40:00Z");

function entry(id: string, title: string, startUtc: string, endUtc: string | null, extra: Partial<CalendarEntry> = {}): CalendarEntry {
  return { id, title, startUtc, endUtc, allDay: false, location: null, timezone: ZONE, notes: null, rrule: null, ...extra };
}

const events = [
  entry("trip", "Viaje a Córdoba", "2026-12-19T03:00:00Z", "2026-12-22T03:00:00Z", { allDay: true }),
  entry("call", "Llamada con el contador", "2026-12-18T13:30:00Z", "2026-12-18T14:00:00Z", { location: "https://meet.example.test/abc" }),
  entry("review", "Revisión de diseño", "2026-12-18T13:00:00Z", "2026-12-18T14:30:00Z", { location: "Oficina", notes: "Traer\nbocetos", rrule: "FREQ=WEEKLY" }),
  ...["08:00", "09:00", "10:00", "17:00"].map((time, index) => entry(`busy${index}`, `Tarea ${index + 1}`, `2026-12-18T${String(Number(time.slice(0, 2)) + 3).padStart(2, "0")}:00:00Z`, null)),
];

function props(known = () => true): CalendarProps {
  return { zone: ZONE, spans: events.map((item) => toSpan(item, ZONE)), today: "2026-12-17", now: NOW, known, onOpen: () => undefined };
}

afterEach(() => vi.unstubAllGlobals());

describe("agenda views", () => {
  it("lists a whole day with all-day events first, times, length, place and a join link", () => {
    const html = renderToStaticMarkup(<DayAgenda day="2026-12-18" {...props()} />);
    expect(html).toContain("viernes 18 de diciembre");
    expect(html.indexOf("Tarea 1")).toBeLessThan(html.indexOf("Revisión de diseño"));
    expect(html).toContain("1 h 30 min · Oficina");
    expect(html).toContain('href="https://meet.example.test/abc"');
    const saturday = renderToStaticMarkup(<DayAgenda day="2026-12-20" {...props()} />);
    expect(saturday).toContain("Todo el día");
    expect(saturday).toContain("Día 2 de 3");
  });

  it("says a day is free only once it is loaded", () => {
    expect(renderToStaticMarkup(<DayAgenda day="2026-12-16" {...props()} />)).toContain("Día libre");
    expect(renderToStaticMarkup(<DayAgenda day="2026-12-16" {...props(() => false)} />)).toContain("Cargando…");
  });

  it("marks busy days in the phone's week with dots and a count of the rest", () => {
    const html = renderToStaticMarkup(<WeekStrip days={visibleDays("week", "2026-12-17")} selected="2026-12-18" onSelect={() => undefined} {...props()} />);
    expect(html).toContain('aria-label="viernes 18 de diciembre, 6 eventos"');
    expect(html).toMatch(/<i data-tone="cyan"><\/i><i data-tone="cyan"><\/i><b>\+4<\/b>/);
    expect(html).toContain('aria-label="miércoles 16 de diciembre, libre"');
    expect(html).toMatch(/aria-pressed="true"[^>]*aria-label="viernes 18/);
  });

  it("shows a few events per month cell on wide screens and «+N más» for the rest", () => {
    const html = renderToStaticMarkup(<MonthGrid days={visibleDays("month", "2026-12-17")} selected="2026-12-17" wide onSelect={() => undefined} onDay={() => undefined} {...props()} />);
    expect(html).toContain("+4 más");
    expect(html).toContain('aria-label="Ver los 6 del viernes 18 de diciembre"');
    expect(html.match(/data-outside="true"/g)).toHaveLength(4);
  });

  it("puts overlapping events side by side in the time grid and long ones on top", () => {
    const html = renderToStaticMarkup(<TimeGrid days={visibleDays("week", "2026-12-17")} onDay={() => undefined} {...props()} />);
    expect(html).toContain("Todo el día</span>");
    expect(html).toMatch(/left:calc\(0 \* 100% \/ 2\)[^"]*"[^>]*aria-label="Revisión de diseño, 10:00 – 11:30"/);
    expect(html).toMatch(/left:calc\(1 \* 100% \/ 2\)[^"]*"[^>]*aria-label="Llamada con el contador, 10:30 – 11:00"/);
    expect(html).toContain('class="agenda-now"');
  });

  it("opens an event in full", () => {
    const html = renderToStaticMarkup(<EventDetail span={toSpan(events[2] as CalendarEntry, ZONE)} zone={ZONE} onClose={() => undefined} />);
    expect(html).toContain("Viernes 18 de diciembre, de 10:00 a 11:30");
    expect(html).toContain("Todas las semanas");
    expect(html).toContain("Traer\nbocetos");
    expect(html).toContain("Para moverlo o cancelarlo, pedíselo a JARVIS.");
  });

  it("opens on the view chosen last time on this device", () => {
    const stored = new Map([["jarvis.agenda.view", "month"]]);
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: () => undefined });
    const html = renderToStaticMarkup(<AgendaScreen embedded onClose={() => undefined} />);
    expect(html).toMatch(/aria-checked="true"[^>]*>Mes</);
    expect(html).toContain('aria-label="Mes anterior"');
    stored.clear();
    expect(renderToStaticMarkup(<AgendaScreen embedded onClose={() => undefined} />)).toMatch(/aria-checked="true"[^>]*>Semana</);
  });
});
