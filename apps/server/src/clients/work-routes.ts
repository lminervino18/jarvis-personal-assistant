import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { COLUMNS, type WorkBoard } from "./work-board.js";

const MAX_RANGE_MS = 62 * 24 * 3_600_000;

const LeadId = z.object({ id: z.uuid() });
const Move = z.object({
  to: z.enum([...COLUMNS, "lost"]),
  amountUsd: z.number().positive().max(1_000_000).optional(),
  meetingAt: z.iso.datetime({ offset: true }).optional(),
});
const Range = z
  .object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) })
  .refine((range) => Date.parse(range.to) > Date.parse(range.from) && Date.parse(range.to) - Date.parse(range.from) <= MAX_RANGE_MS);

/** Owner-only: the clients board, moving a client on it, and the agenda for a range of days. */
export function registerWorkRoutes(app: FastifyInstance, helpers: RouteHelpers, work: WorkBoard): void {
  app.get("/api/work/board", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return work.board(new Date());
  });

  app.post("/api/work/leads/:id/move", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const target = LeadId.safeParse(request.params);
    const body = Move.safeParse(request.body);
    if (!target.success || !body.success) return reply.code(400).send({ error: "invalid_input" });
    const outcome = work.move(target.data.id, body.data, new Date());
    if (outcome.ok) return { card: outcome.card };
    return reply.code(outcome.error === "not_found" ? 404 : 400).send({ error: outcome.error });
  });

  app.get("/api/work/calendar", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const range = Range.safeParse(request.query);
    if (!range.success) return reply.code(400).send({ error: "invalid_input" });
    return { events: work.calendar(new Date(range.data.from).toISOString(), new Date(range.data.to).toISOString()) };
  });
}
