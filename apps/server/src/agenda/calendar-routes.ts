import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { CalendarStore, Occurrence } from "./calendar-store.js";

const MAX_RANGE_MS = 62 * 24 * 3_600_000;
const CALENDAR_LIMIT = 500;

const Range = z
  .object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) })
  .refine((range) => Date.parse(range.to) > Date.parse(range.from) && Date.parse(range.to) - Date.parse(range.from) <= MAX_RANGE_MS);

export interface CalendarEntry {
  id: string;
  title: string;
  startUtc: string;
  endUtc: string | null;
  allDay: boolean;
  location: string | null;
}

/** Owner-only: the agenda between two instants of up to two months, recurring events expanded. */
export function registerCalendarRoutes(app: FastifyInstance, { requireOwner }: RouteHelpers, calendar: CalendarStore): void {
  app.get("/api/agenda/calendar", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const range = Range.safeParse(request.query);
    if (!range.success) return reply.code(400).send({ error: "invalid_input" });
    const from = new Date(range.data.from).toISOString();
    const to = new Date(range.data.to).toISOString();
    return { events: calendar.occurrences(from, to, CALENDAR_LIMIT).occurrences.map(toEntry) };
  });
}

function toEntry({ event, startUtc, endUtc }: Occurrence): CalendarEntry {
  return { id: event.id, title: event.title, startUtc, endUtc, allDay: event.allDay, location: event.location };
}
