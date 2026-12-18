import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { InvoiceService } from "./invoice-service.js";

const Params = z.object({ id: z.uuid() });

/** Owner-only: the PDF of an authorized invoice. */
export function registerInvoiceRoutes(app: FastifyInstance, helpers: RouteHelpers, invoices: Pick<InvoiceService, "pdf">): void {
  app.get("/api/invoices/:id/pdf", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = Params.safeParse(request.params);
    const pdf = params.success ? await invoices.pdf(params.data.id) : undefined;
    if (!pdf) return reply.code(404).send({ error: "not_found" });
    return reply
      .header("Content-Security-Policy", "sandbox")
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, no-store")
      .header("Content-Disposition", `inline; filename="${pdf.name}"`)
      .type("application/pdf")
      .send(pdf.data);
  });
}
