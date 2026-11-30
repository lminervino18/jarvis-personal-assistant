import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { TransferStore } from "../transfers/transfer-store.js";
import { editInTransfers } from "./edit-files.js";
import type { EditStore } from "./edit-store.js";

const IdParams = z.object({ id: z.uuid() });

/** Owner-only access to edited videos: the live card, and the download that goes through Transferencias. */
export function registerEditRoutes(app: FastifyInstance, helpers: RouteHelpers, edits: EditStore, transfers: { store: TransferStore; dir: string } | undefined): void {
  app.get("/api/edits/:id", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const card = params.success ? edits.card(params.data.id) : undefined;
    return card ?? reply.code(404).send({ error: "not_found" });
  });

  app.post("/api/edits/:id/download", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    if (!params.success || !transfers) return reply.code(404).send({ error: "not_found" });
    const transfer = editInTransfers(edits, transfers, params.data.id, new Date());
    return transfer ? { transferId: transfer.id, url: `/api/transfers/${transfer.id}/content` } : reply.code(404).send({ error: "not_found" });
  });
}
