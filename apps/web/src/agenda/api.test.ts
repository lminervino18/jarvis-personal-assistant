import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCalendar, weekDays, weekLabel, weekStart, type CalendarEntry } from "./api.js";

afterEach(() => vi.unstubAllGlobals());

const local = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute);
const event = (title: string, start: Date, end: Date | null = null): CalendarEntry => ({ id: title, title, startUtc: start.toISOString(), endUtc: end?.toISOString() ?? null, allDay: false, location: null, timezone: "America/Argentina/Buenos_Aires", notes: null, rrule: null });

describe("agenda week", () => {
  it("loads the week from the agenda route and says when it could not", async () => {
    const dentist = event("Dentista", local(9, 18), local(9, 19));
    const fetch = vi.fn(async () => new Response(JSON.stringify({ events: [dentist] })));
    vi.stubGlobal("fetch", fetch);
    const from = new Date("2026-12-07T03:00:00.000Z");
    const to = new Date("2026-12-14T03:00:00.000Z");
    await expect(fetchCalendar(from, to)).resolves.toEqual([dentist]);
    expect(fetch).toHaveBeenCalledWith("/api/agenda/calendar?from=2026-12-07T03%3A00%3A00.000Z&to=2026-12-14T03%3A00%3A00.000Z", { credentials: "same-origin" });
    fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(fetchCalendar(from, to)).resolves.toBeNull();
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    await expect(fetchCalendar(from, to)).resolves.toBeNull();
  });

  it("starts the week on Monday", () => {
    expect(weekStart(local(9, 15))).toEqual(local(7));
    expect(weekStart(local(13, 23))).toEqual(local(7));
    expect(weekStart(local(7))).toEqual(local(7));
  });

  it("puts each event on its days", () => {
    const days = weekDays(local(7), [event("Reunión", local(9, 18), local(9, 18, 30)), event("Viaje", local(10, 20), local(12, 10)), event("Antes", local(6, 10))]);
    expect(days.map((day) => day.events.map((item) => item.title))).toEqual([[], [], ["Reunión"], ["Viaje"], ["Viaje"], ["Viaje"], []]);
  });

  it("names the week", () => {
    expect(weekLabel(local(7))).toBe("7 al 13 de diciembre");
    expect(weekLabel(local(28))).toBe("28 de diciembre al 3 de enero");
  });
});
