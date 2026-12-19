import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCalendar, type CalendarEntry } from "./api.js";

afterEach(() => vi.unstubAllGlobals());

const ZONE = "America/Argentina/Buenos_Aires";

describe("agenda api", () => {
  it("loads the visible range from the agenda route and says when it could not", async () => {
    const dentist: CalendarEntry = { id: "e1", title: "Dentista", startUtc: "2026-12-09T21:00:00Z", endUtc: "2026-12-09T22:00:00Z", allDay: false, location: null, timezone: ZONE, notes: null, rrule: null };
    const fetch = vi.fn(async () => new Response(JSON.stringify({ timezone: ZONE, events: [dentist] })));
    vi.stubGlobal("fetch", fetch);
    const from = new Date("2026-12-07T03:00:00.000Z");
    const to = new Date("2026-12-14T03:00:00.000Z");
    await expect(fetchCalendar(from, to)).resolves.toEqual({ timezone: ZONE, events: [dentist] });
    expect(fetch).toHaveBeenCalledWith("/api/agenda/calendar?from=2026-12-07T03%3A00%3A00.000Z&to=2026-12-14T03%3A00%3A00.000Z", { credentials: "same-origin" });
    fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(fetchCalendar(from, to)).resolves.toBeNull();
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    await expect(fetchCalendar(from, to)).resolves.toBeNull();
  });
});
