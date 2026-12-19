import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { registerCalendarRoutes } from "./calendar-routes.js";
import { CalendarStore } from "./calendar-store.js";

const ZONE = "America/Argentina/Buenos_Aires";
const WEEK = "from=2026-12-07T00:00:00-03:00&to=2026-12-14T00:00:00-03:00";

async function serve(owner = true) {
  const calendar = new CalendarStore(openMigratedDatabase(":memory:"));
  const app = Fastify();
  registerCalendarRoutes(app, { requireOwner: () => owner }, calendar, ZONE);
  await app.ready();
  return { app, calendar };
}

describe("agenda calendar route", () => {
  it("serves the agenda only to the owner", async () => {
    const { app } = await serve(false);
    expect((await app.inject({ method: "GET", url: `/api/agenda/calendar?${WEEK}` })).statusCode).toBe(401);
  });

  it("gives the owner's zone and the week's events, recurring ones expanded, and leaves out cancelled ones", async () => {
    const { app, calendar } = await serve();
    const at = new Date("2026-12-06T12:00:00Z");
    const dentist = calendar.create({ title: "Dentista", startUtc: "2026-12-09T21:30:00Z", endUtc: "2026-12-09T22:30:00Z", timezone: ZONE, location: "https://meet.example.test/abc", notes: "Llevar la orden" }, at);
    const gym = calendar.create({ title: "Gimnasio", startUtc: "2026-12-08T11:00:00Z", endUtc: "2026-12-08T12:00:00Z", timezone: ZONE, rrule: "FREQ=WEEKLY;COUNT=3" }, at);
    const dropped = calendar.create({ title: "Cancelado", startUtc: "2026-12-10T15:00:00Z", timezone: ZONE }, at);
    calendar.update(dropped.id, { status: "cancelled" }, at);

    const response = await app.inject({ method: "GET", url: `/api/agenda/calendar?${WEEK}` });
    expect(response.json()).toEqual({
      timezone: ZONE,
      events: [
        { id: gym.id, title: "Gimnasio", startUtc: "2026-12-08T11:00:00.000Z", endUtc: "2026-12-08T12:00:00.000Z", allDay: false, location: null, timezone: ZONE, notes: null, rrule: "FREQ=WEEKLY;COUNT=3" },
        {
          id: dentist.id,
          title: "Dentista",
          startUtc: "2026-12-09T21:30:00Z",
          endUtc: "2026-12-09T22:30:00.000Z",
          allDay: false,
          location: "https://meet.example.test/abc",
          timezone: ZONE,
          notes: "Llevar la orden",
          rrule: null,
        },
      ],
    });
  });

  it("refuses ranges that are reversed, longer than two months or not dates", async () => {
    const { app } = await serve();
    const status = async (query: string) => (await app.inject({ method: "GET", url: `/api/agenda/calendar?${query}` })).statusCode;
    expect(await status("from=2026-12-14T00:00:00Z&to=2026-12-07T00:00:00Z")).toBe(400);
    expect(await status("from=2026-12-07T00:00:00Z&to=2027-03-14T00:00:00Z")).toBe(400);
    expect(await status("from=lunes&to=martes")).toBe(400);
  });
});
