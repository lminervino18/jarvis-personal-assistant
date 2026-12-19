import { OWNER_TIME_ZONE } from "../format.js";

/** A calendar date with no time or zone, as "YYYY-MM-DD". */
export type Day = string;
export type View = "day" | "week" | "month";

export const DAY_MS = 86_400_000;

const wallClocks = new Map<string, Intl.DateTimeFormat>();
const civilFormats = new Map<string, Intl.DateTimeFormat>();

/** `zone` when the platform knows it; otherwise the owner's default, never the device's own zone. */
export function knownZone(zone: string | null | undefined): string {
  if (!zone) return OWNER_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return OWNER_TIME_ZONE;
  }
}

function wallClock(zone: string): Intl.DateTimeFormat {
  let format = wallClocks.get(zone);
  if (!format) {
    const options = { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" } as const;
    format = new Intl.DateTimeFormat("en-US", options);
    wallClocks.set(zone, format);
  }
  return format;
}

/** The clock on the wall in `zone` at `ms`, written as if it were a UTC instant. */
function wallTime(ms: number, zone: string): number {
  const parts = new Map(wallClock(zone).formatToParts(ms).map((part) => [part.type, Number(part.value)]));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? 0;
  return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
}

function offsetAt(ms: number, zone: string): number {
  return wallTime(ms, zone) - (ms - (ms % 1000));
}

function civil(day: Day): number {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return Date.UTC(year, month - 1, date);
}

function fromCivil(ms: number): Day {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The date in `zone` at the instant `ms`. */
export function dayOf(ms: number, zone: string): Day {
  return fromCivil(wallTime(ms, zone));
}

/** The instant `day` starts in `zone`. */
export function startOfDay(day: Day, zone: string): number {
  const wall = civil(day);
  const guess = wall - offsetAt(wall, zone);
  return wall - offsetAt(guess, zone);
}

export function addDays(day: Day, days: number): Day {
  return fromCivil(civil(day) + days * DAY_MS);
}

/** Same day of the month `months` later, kept inside shorter months (31 January + 1 = 28 February). */
export function addMonths(day: Day, months: number): Day {
  const date = new Date(civil(day));
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromCivil(Date.UTC(year, month, Math.min(date.getUTCDate(), last)));
}

export function daysBetween(from: Day, to: Day): number {
  return Math.round((civil(to) - civil(from)) / DAY_MS);
}

/** 0 for Monday through 6 for Sunday. */
export function weekday(day: Day): number {
  return (new Date(civil(day)).getUTCDay() + 6) % 7;
}

export function weekStart(day: Day): Day {
  return addDays(day, -weekday(day));
}

function daysFrom(first: Day, count: number): Day[] {
  return Array.from({ length: count }, (_, index) => addDays(first, index));
}

/** Whole weeks, Monday to Sunday, that cover the month `day` is in. */
export function monthGrid(day: Day): Day[] {
  const first = `${day.slice(0, 8)}01`;
  const last = addDays(addMonths(first, 1), -1);
  const start = weekStart(first);
  return daysFrom(start, daysBetween(start, weekStart(last)) + 7);
}

/** The days a view shows around the selected one. */
export function visibleDays(view: View, day: Day): Day[] {
  if (view === "day") return [day];
  if (view === "week") return daysFrom(weekStart(day), 7);
  return monthGrid(day);
}

/** The selected day one period before (-1) or after (1). */
export function shiftDay(view: View, day: Day, step: number): Day {
  if (view === "day") return addDays(day, step);
  if (view === "week") return addDays(day, 7 * step);
  return addMonths(day, step);
}

/** The instants from the first visible day's start to the end of the last one, in `zone`. */
export function rangeOf(days: readonly Day[], zone: string): { from: number; to: number } {
  const first = days[0] ?? "1970-01-01";
  const last = days.at(-1) ?? first;
  return { from: startOfDay(first, zone), to: startOfDay(addDays(last, 1), zone) };
}

/** A date in Spanish, from its own calendar fields so no zone can move it. */
export function formatDay(day: Day, options: Intl.DateTimeFormatOptions): string {
  const key = JSON.stringify(options);
  let format = civilFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("es-AR", { ...options, timeZone: "UTC" });
    civilFormats.set(key, format);
  }
  return format.format(civil(day));
}

export function dayNumber(day: Day): number {
  return Number(day.slice(8, 10));
}

function monthName(day: Day): string {
  return formatDay(day, { month: "long" });
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** «Jueves 10 de diciembre», «7 al 13 de diciembre», «Diciembre de 2026»; the year only when it is not this one. */
export function periodLabel(view: View, day: Day, today: Day): string {
  const year = (of: Day) => (of.slice(0, 4) === today.slice(0, 4) ? "" : ` de ${of.slice(0, 4)}`);
  if (view === "month") return capitalized(formatDay(day, { month: "long", year: "numeric" }));
  if (view === "day") return capitalized(`${formatDay(day, { weekday: "long" })} ${dayNumber(day)} de ${monthName(day)}${year(day)}`);
  const start = weekStart(day);
  const end = addDays(start, 6);
  if (start.slice(0, 7) === end.slice(0, 7)) return `${dayNumber(start)} al ${dayNumber(end)} de ${monthName(end)}${year(end)}`;
  return `${dayNumber(start)} de ${monthName(start)}${start.slice(0, 4) === end.slice(0, 4) ? "" : year(start)} al ${dayNumber(end)} de ${monthName(end)}${year(end)}`;
}

/** «jueves 10 de diciembre». */
export function longDay(day: Day): string {
  return `${formatDay(day, { weekday: "long" })} ${dayNumber(day)} de ${monthName(day)}`;
}
