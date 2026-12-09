import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { CalendarStore } from "../agenda/calendar-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { LeadStore, type NewLead } from "./lead-store.js";
import { WorkBoard } from "./work-board.js";
import { registerWorkRoutes } from "./work-routes.js";

const MEET = "https://meet.google.com/abc-defg-hij";
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const at = (iso: string) => new Date(iso);

function setup(settings: object | null = { meetUrl: MEET }) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-work-"));
  dirs.push(dir);
  const settingsPath = join(dir, "settings.json");
  if (settings) writeFileSync(settingsPath, JSON.stringify(settings));
  const db = openMigratedDatabase(":memory:");
  const store = new LeadStore(db);
  const calendar = new CalendarStore(db);
  const work = new WorkBoard({ store, calendar, settingsPath, timezone: "America/Argentina/Buenos_Aires" });
  let next = 0;
  const add = (overrides: Partial<NewLead> = {}, now = at("2026-12-08T12:00:00Z")) => {
    next += 1;
    return store.add({ source: "upwork", kind: "job", dedupeKey: `k${next}`, url: `https://www.upwork.com/jobs/~${next}`, title: `Job ${next}`, summary: "Piden una landing.", details: "We need a landing.", budget: "USD 400", language: "en", score: 80, reason: "Encaja.", ...overrides }, now)!;
  };
  return { store, calendar, work, add };
}

describe("WorkBoard", () => {
  it("offers half-hour call slots from 18 to 21 on the next working days that the agenda leaves free", () => {
    const { calendar, work } = setup();
    calendar.create({ title: "Dentista", startUtc: "2026-12-11T21:30:00Z", endUtc: "2026-12-11T22:30:00Z", timezone: "America/Argentina/Buenos_Aires" }, at("2026-12-09T12:00:00Z"));

    const slots = work.freeSlots(at("2026-12-10T02:00:00Z"));

    expect(slots).toHaveLength(5 * 6 - 2);
    expect(slots.slice(0, 7)).toEqual([
      "2026-12-10T21:00:00.000Z", "2026-12-10T21:30:00.000Z", "2026-12-10T22:00:00.000Z", "2026-12-10T22:30:00.000Z", "2026-12-10T23:00:00.000Z", "2026-12-10T23:30:00.000Z",
      "2026-12-11T21:00:00.000Z",
    ]);
    expect(slots).not.toContain("2026-12-11T21:30:00.000Z");
    expect(slots).not.toContain("2026-12-11T22:00:00.000Z");
    expect(slots.some((slot) => slot.startsWith("2026-12-12") || slot.startsWith("2026-12-13"))).toBe(false);
  });

  it("shows this week's proposals and client messages and everything in progress, nothing else", () => {
    const { store, work, add } = setup();
    const proposed = add();
    store.propose(proposed.id, "Hi!", at("2026-12-08T22:00:00Z"));
    const stale = add();
    store.propose(stale.id, "Old", at("2026-11-20T22:00:00Z"));
    const invitation = add({ kind: "invitation", source: "contra" });
    add();
    const skipped = add();
    store.skipPending(at("2026-12-08T22:00:00Z"));
    const paid = add({}, at("2026-10-01T12:00:00Z"));
    store.move(paid.id, { status: "paid", amountUsd: 300 }, at("2026-10-20T12:00:00Z"));

    const board = work.board(at("2026-12-09T12:00:00Z"));

    expect(board.cards.map((card) => [card.id, card.column])).toEqual(
      expect.arrayContaining([[proposed.id, "possible"], [invitation.id, "possible"], [paid.id, "paid"]]),
    );
    expect(board.cards.map((card) => card.id)).not.toContain(stale.id);
    expect(board.cards.map((card) => card.id)).not.toContain(skipped.id);
    expect(board.cards).toHaveLength(3);
    expect(board.cards.find((card) => card.id === invitation.id)?.source).toBe("Contra");
    expect(board.month).toBe("diciembre");
    expect(board.paidThisMonthUsd).toBe(0);
  });

  it("puts a meeting in the agenda for 30 minutes with the Meet link, and moves it when the date changes", () => {
    const { calendar, work, add } = setup();
    const lead = add();
    const first = work.move(lead.id, { to: "meeting", meetingAt: "2026-12-10T21:00:00Z" }, at("2026-12-09T12:00:00Z"));
    expect(first).toMatchObject({ ok: true, card: { column: "meeting", meeting: { startUtc: "2026-12-10T21:00:00.000Z", location: MEET } } });

    work.move(lead.id, { to: "meeting", meetingAt: "2026-12-11T22:00:00-03:00" }, at("2026-12-09T13:00:00Z"));
    const events = work.calendar("2026-12-09T00:00:00Z", "2026-12-16T00:00:00Z");
    expect(events).toEqual([{ id: expect.any(String), title: `Reunión: ${lead.title}`, startUtc: "2026-12-12T01:00:00.000Z", endUtc: "2026-12-12T01:30:00.000Z", allDay: false, location: MEET, work: true }]);
    expect(calendar.get(events[0]!.id)?.notes).toBe(lead.url);
  });

  it("asks for the amount to mark a client as paid and adds it to the month", () => {
    const { work, add } = setup();
    const lead = add();
    expect(work.move(lead.id, { to: "paid" }, at("2026-12-09T12:00:00Z"))).toEqual({ ok: false, error: "amount_required" });
    expect(work.move(lead.id, { to: "paid", amountUsd: 399.6 }, at("2026-12-09T12:00:00Z"))).toMatchObject({ ok: true, card: { column: "paid", amountUsd: 400 } });
    expect(work.board(at("2026-12-20T12:00:00Z")).paidThisMonthUsd).toBe(400);
    expect(work.board(at("2027-01-02T12:00:00Z")).paidThisMonthUsd).toBe(0);
  });

  it("cancels a meeting still to come when the client is lost, and takes the client off the board", () => {
    const { calendar, work, add } = setup();
    const lead = add();
    const moved = work.move(lead.id, { to: "meeting", meetingAt: "2026-12-10T21:00:00Z" }, at("2026-12-09T12:00:00Z"));
    work.move(lead.id, { to: "lost" }, at("2026-12-09T13:00:00Z"));
    expect(work.calendar("2026-12-09T00:00:00Z", "2026-12-16T00:00:00Z")).toEqual([]);
    expect(moved.ok && moved.card.meeting).toBeTruthy();
    expect(calendar.occurrences("2026-12-09T00:00:00Z", "2026-12-16T00:00:00Z", 10).occurrences).toEqual([]);
    expect(work.board(at("2026-12-09T14:00:00Z")).cards).toEqual([]);
  });

  it("keeps the meeting without a place when the Meet link is not set, and sends a client back to the possible ones", () => {
    const { store, work, add } = setup(null);
    const lead = add();
    store.propose(lead.id, "Hi!", at("2026-12-08T22:00:00Z"));
    expect(work.move(lead.id, { to: "meeting", meetingAt: "2026-12-10T21:00:00Z" }, at("2026-12-09T12:00:00Z"))).toMatchObject({ ok: true, card: { meeting: { location: null } } });
    expect(work.move(lead.id, { to: "possible" }, at("2026-12-09T13:00:00Z"))).toMatchObject({ ok: true, card: { column: "possible" } });
    expect(store.get(lead.id)?.status).toBe("proposed");
  });
});

describe("work routes", () => {
  async function server(owner = true) {
    const env = setup();
    const app = Fastify();
    registerWorkRoutes(app, { requireOwner: () => owner }, env.work);
    await app.ready();
    return { ...env, app };
  }

  it("serves the board and the agenda only to the owner", async () => {
    const { app } = await server(false);
    expect((await app.inject({ method: "GET", url: "/api/work/board" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/work/calendar?from=2026-12-07T00:00:00Z&to=2026-12-14T00:00:00Z" })).statusCode).toBe(401);
  });

  it("moves a client and validates what it gets", async () => {
    const { app, add } = await server();
    const lead = add();
    const move = (id: string, body: object) => app.inject({ method: "POST", url: `/api/work/leads/${id}/move`, payload: body });

    expect((await move(lead.id, { to: "sent" })).json()).toMatchObject({ card: { id: lead.id, column: "sent" } });
    expect((await move(lead.id, { to: "paid" })).json()).toEqual({ error: "amount_required" });
    expect((await move(lead.id, { to: "archived" })).statusCode).toBe(400);
    expect((await move(lead.id, { to: "meeting", meetingAt: "mañana" })).statusCode).toBe(400);
    expect((await move("00000000-0000-4000-8000-000000000000", { to: "sent" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/work/board" })).json().cards).toHaveLength(1);
  });

  it("gives the agenda for a range of up to two months", async () => {
    const { app } = await server();
    expect((await app.inject({ method: "GET", url: "/api/work/calendar?from=2026-12-07T00:00:00-03:00&to=2026-12-14T00:00:00-03:00" })).json()).toEqual({ events: [] });
    expect((await app.inject({ method: "GET", url: "/api/work/calendar?from=2026-12-07T00:00:00Z&to=2027-03-14T00:00:00Z" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/work/calendar?from=2026-12-14T00:00:00Z&to=2026-12-07T00:00:00Z" })).statusCode).toBe(400);
  });
});
