import { formatTime, safeHref } from "../format.js";
import type { CalendarEntry } from "./api.js";
import { addDays, DAY_MS, dayOf, daysBetween, knownZone, longDay, startOfDay, type Day } from "./dates.js";

/** An event on the owner's calendar: its instants and the first and last day it covers. */
export interface Span {
  entry: CalendarEntry;
  start: number;
  end: number;
  first: Day;
  last: Day;
  /** Goes in the all-day row: all-day events and timed ones that last a day or more. */
  banner: boolean;
}

/** An event's piece of one day in the time grid, in minutes from midnight, and its column among the events it overlaps. */
export interface Placed {
  span: Span;
  top: number;
  bottom: number;
  column: number;
  columns: number;
  /** It began before the hours shown: on an earlier day or earlier that night. */
  before: boolean;
  /** It goes on after the hours shown, or into the next day. */
  after: boolean;
}

/** The hours a time grid shows, from `first` to `last` o'clock. */
export interface Hours {
  first: number;
  last: number;
}

const MINUTE_MS = 60_000;
const MIN_MINUTES = 30;
const FIRST_HOUR = 8;
const LAST_HOUR = 20;

/** Timed events are laid out in `zone`; all-day ones keep the dates of the zone they were set in. */
export function toSpan(entry: CalendarEntry, zone: string): Span {
  const start = Date.parse(entry.startUtc);
  const end = entry.endUtc ? Math.max(Date.parse(entry.endUtc), start) : start;
  const dateZone = entry.allDay ? knownZone(entry.timezone) : zone;
  const first = dayOf(start, dateZone);
  const last = end > start ? dayOf(end - 1, dateZone) : first;
  return { entry, start, end, first, last, banner: entry.allDay || end - start >= DAY_MS };
}

function byStart(a: Span, b: Span): number {
  return a.start - b.start || b.end - a.end || a.entry.title.localeCompare(b.entry.title);
}

/** The events on `day`: all-day and long ones first, then by start. */
export function spansOn(day: Day, spans: readonly Span[]): Span[] {
  return spans.filter((span) => span.first <= day && day <= span.last).sort((a, b) => Number(b.banner) - Number(a.banner) || byStart(a, b));
}

function segments(day: Day, zone: string, spans: readonly Span[]): { span: Span; top: number; end: number }[] {
  const dayStart = startOfDay(day, zone);
  const dayEnd = startOfDay(addDays(day, 1), zone);
  return spans
    .filter((span) => !span.banner && span.first <= day && day <= span.last)
    .map((span) => ({ span, top: (Math.max(span.start, dayStart) - dayStart) / MINUTE_MS, end: (Math.min(span.end, dayEnd) - dayStart) / MINUTE_MS }));
}

/** The hours the time grid shows: 8 to 20, widened to where the events of these days start and end. */
export function hourRange(days: readonly Day[], zone: string, spans: readonly Span[]): Hours {
  let first = FIRST_HOUR;
  let last = LAST_HOUR;
  for (const day of days) {
    for (const { span, top, end } of segments(day, zone, spans)) {
      if (span.first === day) {
        first = Math.min(first, Math.floor(top / 60));
        last = Math.max(last, Math.ceil((top + MIN_MINUTES) / 60));
      }
      if (span.last === day) last = Math.max(last, Math.ceil(end / 60));
    }
  }
  return { first: Math.max(0, first), last: Math.min(24, last) };
}

/**
 * The timed events of `day` within `hours`: events that overlap share the width side by side, and
 * the part of an event outside the hours shown is cut at the grid's edge.
 */
export function placeDay(day: Day, zone: string, spans: readonly Span[], hours: Hours): Placed[] {
  const from = hours.first * 60;
  const to = hours.last * 60;
  const placed = segments(day, zone, spans)
    .map(({ span, top: start, end }): Placed => {
      const top = Math.min(Math.max(start, from), to - MIN_MINUTES);
      const bottom = Math.min(Math.max(end, top + MIN_MINUTES), to);
      return { span, top, bottom, column: 0, columns: 1, before: span.first < day || start < top, after: span.last > day || end > bottom };
    })
    .sort((a, b) => a.top - b.top || b.bottom - a.bottom);
  let cluster: Placed[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -Infinity;
  const closeCluster = () => {
    for (const item of cluster) item.columns = columnEnds.length;
    cluster = [];
    columnEnds = [];
  };
  for (const item of placed) {
    if (item.top >= clusterEnd) closeCluster();
    const free = columnEnds.findIndex((end) => end <= item.top);
    item.column = free === -1 ? columnEnds.length : free;
    columnEnds[item.column] = item.bottom;
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.bottom);
  }
  closeCluster();
  return placed;
}

/** When an event happens on one of its days: all day, a range, from a time on, or until a time. */
export type TimeOn = { kind: "all-day" } | { kind: "range"; start: string; end: string | null } | { kind: "from"; start: string } | { kind: "until"; end: string };

export function timeOn(span: Span, day: Day, zone: string): TimeOn {
  const { startUtc, endUtc } = span.entry;
  if (span.entry.allDay || (span.first < day && day < span.last)) return { kind: "all-day" };
  if (span.first === span.last) return { kind: "range", start: formatTime(startUtc, zone), end: endUtc && span.end > span.start ? formatTime(endUtc, zone) : null };
  if (day === span.first) return { kind: "from", start: formatTime(startUtc, zone) };
  return { kind: "until", end: formatTime(endUtc ?? startUtc, zone) };
}

/** «10:00 – 11:30», «Desde las 22:00», «Hasta las 04:00» or «Todo el día». */
export function timeLabel(time: TimeOn): string {
  if (time.kind === "all-day") return "Todo el día";
  if (time.kind === "from") return `Desde las ${time.start}`;
  if (time.kind === "until") return `Hasta las ${time.end}`;
  return time.end ? `${time.start} – ${time.end}` : time.start;
}

/** «Día 2 de 3» for an event that covers several days; null for one that fits in one. */
export function dayCount(span: Span, day: Day): string | null {
  const days = daysBetween(span.first, span.last) + 1;
  return days > 1 ? `Día ${daysBetween(span.first, day) + 1} de ${days}` : null;
}

/** «45 min», «1 h 30 min», «3 días»; null when the event has no length or is a single all-day. */
export function durationLabel(span: Span): string | null {
  if (span.entry.allDay) {
    const days = daysBetween(span.first, span.last) + 1;
    return days > 1 ? `${days} días` : null;
  }
  const minutes = Math.round((span.end - span.start) / MINUTE_MS);
  if (minutes <= 0) return null;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return [`${days} ${days === 1 ? "día" : "días"}`, hours ? `${hours} h` : ""].filter(Boolean).join(" ");
  return [hours ? `${hours} h` : "", rest ? `${rest} min` : ""].filter(Boolean).join(" ");
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** When an event happens, in one sentence for its detail. */
export function whenLabel(span: Span, zone: string): string {
  const { startUtc, endUtc, allDay } = span.entry;
  const single = span.first === span.last;
  if (allDay) return capitalized(single ? `${longDay(span.first)}, todo el día` : `del ${longDay(span.first)} al ${longDay(span.last)}, todo el día`);
  const start = formatTime(startUtc, zone);
  const end = endUtc && span.end > span.start ? formatTime(endUtc, zone) : null;
  if (single) return capitalized(end ? `${longDay(span.first)}, de ${start} a ${end}` : `${longDay(span.first)}, ${start}`);
  return capitalized(`del ${longDay(span.first)}, ${start}, al ${longDay(span.last)}, ${end ?? start}`);
}

const REPEATS: Record<string, [string, string]> = {
  DAILY: ["Todos los días", "días"],
  WEEKLY: ["Todas las semanas", "semanas"],
  MONTHLY: ["Todos los meses", "meses"],
  YEARLY: ["Todos los años", "años"],
};

/** How often a repeating event comes back, from its repeat rule. */
export function repeatLabel(rrule: string | null): string | null {
  if (!rrule) return null;
  const parts = new Map(rrule.replace(/^RRULE:/i, "").toUpperCase().split(";").map((part) => part.split("=") as [string, string]));
  const names = REPEATS[parts.get("FREQ") ?? ""];
  if (!names) return "Se repite";
  const interval = Number(parts.get("INTERVAL") ?? 1);
  return interval > 1 ? `Cada ${interval} ${names[1]}` : names[0];
}

/** The link to join an online meeting, when the event's place is one. */
export function meetingLink(entry: CalendarEntry): string | null {
  return entry.location && /^https?:\/\//i.test(entry.location) ? safeHref(entry.location) : null;
}

export function isPast(span: Span, now: number): boolean {
  return Math.max(span.end, span.start) < now;
}
