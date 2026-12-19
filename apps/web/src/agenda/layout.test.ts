import { describe, expect, it } from "vitest";
import type { CalendarEntry } from "./api.js";
import { dayCount, durationLabel, hourRange, meetingLink, placeDay, repeatLabel, spansOn, timeLabel, timeOn, toSpan, whenLabel } from "./layout.js";

const ZONE = "America/Argentina/Buenos_Aires";

function entry(title: string, startUtc: string, endUtc: string | null, extra: Partial<CalendarEntry> = {}): CalendarEntry {
  return { id: title, title, startUtc, endUtc, allDay: false, location: null, timezone: ZONE, notes: null, rrule: null, ...extra };
}

const span = (item: CalendarEntry) => toSpan(item, ZONE);
const WHOLE_DAY = { first: 0, last: 24 };

describe("agenda layout", () => {
  it("puts an event on the owner's day even when it is already the next day in UTC", () => {
    const late = span(entry("Cena", "2026-12-11T01:30:00Z", "2026-12-11T02:30:00Z"));
    expect([late.first, late.last]).toEqual(["2026-12-10", "2026-12-10"]);
    const midnight = span(entry("Brindis", "2026-12-11T03:00:00Z", null));
    expect([midnight.first, midnight.last]).toEqual(["2026-12-11", "2026-12-11"]);
  });

  it("ends an event that stops at midnight on the day before", () => {
    const evening = span(entry("Turno", "2026-12-10T23:00:00Z", "2026-12-11T03:00:00Z"));
    expect([evening.first, evening.last, evening.banner]).toEqual(["2026-12-10", "2026-12-10", false]);
  });

  it("keeps all-day dates in the zone they were set in, with the end exclusive", () => {
    const holiday = span(entry("Feriado", "2026-12-08T03:00:00Z", "2026-12-09T03:00:00Z", { allDay: true }));
    expect([holiday.first, holiday.last, holiday.banner]).toEqual(["2026-12-08", "2026-12-08", true]);
    const trip = span(entry("Viaje", "2026-12-10T03:00:00Z", "2026-12-13T03:00:00Z", { allDay: true }));
    expect([trip.first, trip.last]).toEqual(["2026-12-10", "2026-12-12"]);
    const madrid = span(entry("Congreso", "2026-12-09T23:00:00Z", "2026-12-10T23:00:00Z", { allDay: true, timezone: "Europe/Madrid" }));
    expect([madrid.first, madrid.last]).toEqual(["2026-12-10", "2026-12-10"]);
    const unknown = span(entry("Raro", "2026-12-10T03:00:00Z", null, { allDay: true, timezone: "" }));
    expect([unknown.first, unknown.last]).toEqual(["2026-12-10", "2026-12-10"]);
  });

  it("spreads a multi-day event over every day it covers and sends long ones to the all-day row", () => {
    const trip = span(entry("Viaje a Córdoba", "2026-12-10T23:00:00Z", "2026-12-12T13:00:00Z"));
    expect([trip.first, trip.last, trip.banner]).toEqual(["2026-12-10", "2026-12-12", true]);
    const party = span(entry("Fiesta", "2026-12-12T01:00:00Z", "2026-12-12T07:00:00Z"));
    expect([party.first, party.last, party.banner]).toEqual(["2026-12-11", "2026-12-12", false]);
    const all = [trip, party];
    expect(["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"].map((day) => spansOn(day, all).map((item) => item.entry.title))).toEqual([
      [],
      ["Viaje a Córdoba"],
      ["Viaje a Córdoba", "Fiesta"],
      ["Viaje a Córdoba", "Fiesta"],
      [],
    ]);
    expect(placeDay("2026-12-11", ZONE, all, WHOLE_DAY).map(({ top, bottom, before, after }) => [top, bottom, before, after])).toEqual([[22 * 60, 24 * 60, false, true]]);
    expect(placeDay("2026-12-12", ZONE, all, WHOLE_DAY).map(({ top, bottom, before, after }) => [top, bottom, before, after])).toEqual([[0, 4 * 60, true, false]]);
    expect(["2026-12-10", "2026-12-11", "2026-12-12"].map((day) => timeLabel(timeOn(trip, day, ZONE)))).toEqual(["Desde las 20:00", "Todo el día", "Hasta las 10:00"]);
    expect(dayCount(trip, "2026-12-11")).toBe("Día 2 de 3");
    expect(dayCount(party, "2026-12-11")).toBe("Día 1 de 2");
  });

  it("orders a day with all-day events first, then by start", () => {
    const all = [
      span(entry("Tarde", "2026-12-10T18:00:00Z", "2026-12-10T19:00:00Z")),
      span(entry("Feriado", "2026-12-10T03:00:00Z", "2026-12-11T03:00:00Z", { allDay: true })),
      span(entry("Mañana", "2026-12-10T12:00:00Z", "2026-12-10T13:00:00Z")),
    ];
    expect(spansOn("2026-12-10", all).map((item) => item.entry.title)).toEqual(["Feriado", "Mañana", "Tarde"]);
  });

  it("lays overlapping events side by side and gives free time its full width back", () => {
    const at = (hour: number, minute = 0) => `2026-12-10T${String(hour + 3).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`;
    const all = [
      entry("A", at(9), at(11)),
      entry("B", at(10), at(11)),
      entry("C", at(10, 30), at(12)),
      entry("D", at(11), at(12)),
      entry("E", at(14), at(15)),
      entry("F", at(16), null),
      entry("G", at(16, 10), at(16, 20)),
    ].map(span);
    const layout = Object.fromEntries(placeDay("2026-12-10", ZONE, all, WHOLE_DAY).map((item) => [item.span.entry.title, [item.column, item.columns, item.top, item.bottom]]));
    expect(layout).toEqual({
      A: [0, 3, 540, 660],
      B: [1, 3, 600, 660],
      C: [2, 3, 630, 720],
      D: [0, 3, 660, 720],
      E: [0, 1, 840, 900],
      F: [0, 2, 960, 990],
      G: [1, 2, 970, 1000],
    });
  });

  it("shows 8 to 20 and widens the hours to where events start and end", () => {
    const lunch = [span(entry("Almuerzo", "2026-12-10T16:00:00Z", "2026-12-10T17:00:00Z"))];
    expect(hourRange(["2026-12-10"], ZONE, lunch)).toEqual({ first: 8, last: 20 });
    const busy = [span(entry("Vuelo", "2026-12-10T09:30:00Z", "2026-12-10T10:30:00Z")), span(entry("Guardia", "2026-12-11T01:00:00Z", "2026-12-11T02:45:00Z"))];
    expect(hourRange(["2026-12-10"], ZONE, busy)).toEqual({ first: 6, last: 24 });
    const week = ["2026-12-07", "2026-12-08", "2026-12-09"];
    expect(hourRange(week, ZONE, [span(entry("Temprano", "2026-12-08T10:00:00Z", "2026-12-08T11:00:00Z")), span(entry("Tarde", "2026-12-09T23:00:00Z", "2026-12-10T00:15:00Z"))])).toEqual({ first: 7, last: 22 });
    const lastMinute = [span(entry("Recordatorio", "2026-12-11T02:50:00Z", null))];
    expect(hourRange(["2026-12-10"], ZONE, lastMinute)).toEqual({ first: 8, last: 24 });
    expect(placeDay("2026-12-10", ZONE, lastMinute, WHOLE_DAY).map(({ top, bottom }) => [top, bottom])).toEqual([[1410, 1440]]);
  });

  it("does not stretch the hours for what comes from the night before, and cuts it at the grid's edge", () => {
    const night = [
      span(entry("Partido", "2026-12-10T01:30:00Z", "2026-12-10T03:30:00Z")),
      span(entry("Guardia", "2026-12-10T23:00:00Z", "2026-12-11T11:00:00Z")),
      span(entry("Café", "2026-12-11T12:00:00Z", "2026-12-11T13:00:00Z")),
    ];
    const hours = hourRange(["2026-12-10"], ZONE, night);
    expect(hours).toEqual({ first: 8, last: 21 });
    expect(placeDay("2026-12-10", ZONE, night, hours).map(({ span: { entry: item }, top, bottom, before, after }) => [item.title, top, bottom, before, after])).toEqual([
      ["Partido", 480, 510, true, false],
      ["Guardia", 1200, 1260, false, true],
    ]);
    const nextDay = hourRange(["2026-12-11"], ZONE, night);
    expect(nextDay).toEqual({ first: 8, last: 20 });
    expect(placeDay("2026-12-11", ZONE, night, nextDay).map(({ span: { entry: item }, top, bottom, column, columns }) => [item.title, top, bottom, column, columns])).toEqual([
      ["Guardia", 480, 510, 0, 1],
      ["Café", 540, 600, 0, 1],
    ]);
  });

  it("says when, how long and how often in Spanish", () => {
    const meeting = span(entry("Reunión", "2026-12-10T13:00:00Z", "2026-12-10T14:30:00Z"));
    expect(timeOn(meeting, "2026-12-10", ZONE)).toEqual({ kind: "range", start: "10:00", end: "11:30" });
    expect(timeLabel(timeOn(meeting, "2026-12-10", ZONE))).toBe("10:00 – 11:30");
    expect(timeLabel(timeOn(span(entry("Aviso", "2026-12-10T13:00:00Z", null)), "2026-12-10", ZONE))).toBe("10:00");
    expect(durationLabel(meeting)).toBe("1 h 30 min");
    expect(whenLabel(meeting, ZONE)).toBe("Jueves 10 de diciembre, de 10:00 a 11:30");
    expect(durationLabel(span(entry("Café", "2026-12-10T13:00:00Z", "2026-12-10T13:45:00Z")))).toBe("45 min");
    expect(durationLabel(span(entry("Aviso", "2026-12-10T13:00:00Z", null)))).toBeNull();
    const trip = span(entry("Viaje", "2026-12-10T03:00:00Z", "2026-12-13T03:00:00Z", { allDay: true }));
    expect(durationLabel(trip)).toBe("3 días");
    expect(whenLabel(trip, ZONE)).toBe("Del jueves 10 de diciembre al sábado 12 de diciembre, todo el día");
    expect(durationLabel(span(entry("Feriado", "2026-12-08T03:00:00Z", "2026-12-09T03:00:00Z", { allDay: true })))).toBeNull();
    expect(durationLabel(span(entry("Guardia", "2026-12-10T12:00:00Z", "2026-12-11T14:00:00Z")))).toBe("1 día 2 h");
    expect(repeatLabel("FREQ=WEEKLY;COUNT=3")).toBe("Todas las semanas");
    expect(repeatLabel("FREQ=DAILY;INTERVAL=2")).toBe("Cada 2 días");
    expect(repeatLabel("FREQ=HOURLY")).toBe("Se repite");
    expect(repeatLabel(null)).toBeNull();
  });

  it("offers a join link only for web addresses", () => {
    expect(meetingLink(entry("Call", "2026-12-10T13:00:00Z", null, { location: "https://meet.example.test/abc" }))).toBe("https://meet.example.test/abc");
    expect(meetingLink(entry("Oficina", "2026-12-10T13:00:00Z", null, { location: "Av. Siempreviva 742" }))).toBeNull();
    expect(meetingLink(entry("Raro", "2026-12-10T13:00:00Z", null, { location: "javascript:alert(1)" }))).toBeNull();
  });
});
