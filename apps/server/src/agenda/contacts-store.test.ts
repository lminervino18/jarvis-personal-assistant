import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyRequest } from "fastify";
import type { RouteHelpers } from "../app.js";
import { openMigratedDatabase } from "../db/database.js";
import { ContactStore } from "./contacts-store.js";
import { registerContactRoutes } from "./contacts-routes.js";

const NOW = new Date("2026-12-15T05:00:00.000Z");
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function store() {
  return new ContactStore(openMigratedDatabase(":memory:"));
}

describe("contacts from the iPhone", () => {
  it("names a person JARVIS already knows by their WhatsApp number as the owner saved them", () => {
    const contacts = store();
    const ana = contacts.create({ displayName: "Ana García", identities: [{ kind: "whatsapp_jid", value: "5491155556666@s.whatsapp.net" }] }, NOW);
    const result = contacts.importContacts([{ name: "Mamá", phones: ["+54 9 11 5555-6666"], emails: [] }], NOW);
    expect(result).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(contacts.resolve("mama")).toMatchObject([{ id: ana.id, displayName: "Ana García" }]);
    expect(contacts.get(ana.id)?.identities).toContainEqual({ kind: "phone", value: "+5491155556666" });
  });

  it("adds new people with their phones and emails, and changes nothing when imported again", () => {
    const contacts = store();
    const pedro = { name: "Pedro Gómez", nickname: "Pepo", phones: ["11 4444-3333"], emails: ["Pedro@Example.test"] };
    expect(contacts.importContacts([pedro], NOW)).toEqual({ created: 1, updated: 0, skipped: 0 });
    const [found] = contacts.resolve("pepo");
    expect(found).toMatchObject({ displayName: "Pedro Gómez", identities: [{ kind: "email", value: "pedro@example.test" }, { kind: "phone", value: "1144443333" }] });
    expect(contacts.importContacts([pedro], NOW)).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(contacts.resolve("pedro")).toHaveLength(1);
  });

  it("never merges two people, and skips a contact with no way to reach them", () => {
    const contacts = store();
    contacts.create({ displayName: "Juan", identities: [{ kind: "phone", value: "1111111111" }] }, NOW);
    contacts.create({ displayName: "Juana", identities: [{ kind: "email", value: "juana@example.test" }] }, NOW);
    const both = { name: "Juan o Juana", phones: ["1111111111"], emails: ["juana@example.test"] };
    expect(contacts.importContacts([both, { name: "Sin datos", phones: [], emails: [] }], NOW)).toEqual({ created: 0, updated: 0, skipped: 2 });
    expect(contacts.resolve("juan o juana")).toEqual([]);
  });

  it("takes the owner's picked contacts only with the owner's session", async () => {
    const contacts = store();
    const app = Fastify();
    registerContactRoutes(app, { requireOwner: (request: FastifyRequest) => request.headers.cookie === "owner" } as unknown as RouteHelpers, contacts);
    cleanups.push(() => app.close());
    const body = { contacts: [{ name: "Lucía", phones: ["+54 9 351 555 1234"], emails: [] }] };
    const post = (cookie?: string) => app.inject({ method: "POST", url: "/api/contacts/import", headers: cookie ? { cookie } : {}, payload: body });
    expect((await post()).statusCode).toBe(401);
    const imported = await post("owner");
    expect(imported.json()).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect((await app.inject({ method: "POST", url: "/api/contacts/import", headers: { cookie: "owner" }, payload: { contacts: [] } })).statusCode).toBe(400);
  });
});
