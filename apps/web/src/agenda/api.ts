export interface CalendarEntry {
  id: string;
  title: string;
  startUtc: string;
  endUtc: string | null;
  allDay: boolean;
  location: string | null;
  /** The zone the event was set in; all-day dates are read in it. */
  timezone: string;
  notes: string | null;
  rrule: string | null;
}

/** The agenda between two instants; null when the server could not be reached. */
export async function fetchCalendar(from: Date, to: Date): Promise<CalendarEntry[] | null> {
  const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
  const response = await fetch(`/api/agenda/calendar?${query.toString()}`, { credentials: "same-origin" }).catch(() => null);
  return response?.ok ? ((await response.json()) as { events: CalendarEntry[] }).events : null;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** Monday 00:00 of the week `date` is in, in the device's zone. */
export function weekStart(date: Date): Date {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

/** The seven days from `start`, each with the events that start that day or run through it. */
export function weekDays(start: Date, events: readonly CalendarEntry[]): { date: Date; events: CalendarEntry[] }[] {
  return Array.from({ length: 7 }, (_, index) => {
    const date = addDays(start, index);
    const end = addDays(date, 1).getTime();
    const day = events.filter((event) => {
      const from = Date.parse(event.startUtc);
      const to = event.endUtc ? Date.parse(event.endUtc) : from;
      return from < end && (to > date.getTime() || from >= date.getTime());
    });
    return { date, events: day };
  });
}

/** «7 al 13 de diciembre» or «29 de diciembre al 4 de enero». */
export function weekLabel(start: Date): string {
  const end = addDays(start, 6);
  const month = (date: Date) => date.toLocaleDateString("es-AR", { month: "long" });
  if (start.getMonth() === end.getMonth()) return `${start.getDate()} al ${end.getDate()} de ${month(end)}`;
  return `${start.getDate()} de ${month(start)} al ${end.getDate()} de ${month(end)}`;
}
