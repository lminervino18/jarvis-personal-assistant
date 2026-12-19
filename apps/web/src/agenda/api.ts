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

export interface CalendarPage {
  /** The owner's zone, which the agenda lays its days out in. */
  timezone: string;
  events: CalendarEntry[];
}

/** The agenda between two instants; null when the server could not be reached. */
export async function fetchCalendar(from: Date, to: Date): Promise<CalendarPage | null> {
  const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
  const response = await fetch(`/api/agenda/calendar?${query.toString()}`, { credentials: "same-origin" }).catch(() => null);
  return response?.ok ? ((await response.json()) as CalendarPage) : null;
}
