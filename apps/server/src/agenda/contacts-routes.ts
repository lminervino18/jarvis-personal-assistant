import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { ContactStore } from "./contacts-store.js";

const MAX_CONTACTS = 500;

const ImportBody = z.object({
  contacts: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        nickname: z.string().trim().max(200).optional(),
        phones: z.array(z.string().max(40)).max(10),
        emails: z.array(z.string().trim().max(254)).max(10),
      }),
    )
    .min(1)
    .max(MAX_CONTACTS),
});

/** The owner's own contacts, chosen in the iPhone's picker: JARVIS learns how each person is saved there. */
export function registerContactRoutes(app: FastifyInstance, { requireOwner }: RouteHelpers, contacts: ContactStore): void {
  app.post("/api/contacts/import", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const body = ImportBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_input" });
    return contacts.importContacts(body.data.contacts);
  });
}
