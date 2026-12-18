import { describe, expect, it } from "vitest";
import { byColumn, cardMeta, movesFor, upcomingMeetings, type BoardCard } from "./api.js";

const card = (overrides: Partial<BoardCard> = {}): BoardCard => ({
  id: "1",
  column: "possible",
  source: "Upwork",
  kind: "job",
  title: "Landing",
  summary: "Piden una landing.",
  reason: "Encaja.",
  budget: "USD 400",
  score: 82,
  url: null,
  proposal: "Hi!",
  amountUsd: null,
  meeting: null,
  emailedTo: null,
  repliedAt: null,
  needsOwner: false,
  foundAt: "2026-12-08T22:00:00Z",
  updatedAt: "2026-12-08T22:00:00Z",
  ...overrides,
});

const local = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute);

describe("work board helpers", () => {
  it("groups the cards in the board's columns", () => {
    const columns = byColumn([card({ id: "a" }), card({ id: "b", column: "paid" }), card({ id: "c" })]);
    expect(columns.possible.map((item) => item.id)).toEqual(["a", "c"]);
    expect(columns.paid.map((item) => item.id)).toEqual(["b"]);
    expect(columns.meeting).toEqual([]);
  });

  it("offers every other column and losing the client", () => {
    expect(movesFor({ column: "sent" })).toEqual(["possible", "meeting", "building", "delivered", "paid", "lost"]);
  });

  it("says where a request came from, what it pays and how it scored", () => {
    expect(cardMeta(card())).toBe("Upwork · USD 400 · 82/100");
    expect(cardMeta(card({ kind: "invitation", budget: null }))).toBe("Upwork · Invitación");
    expect(cardMeta(card({ column: "sent" }))).toBe("Upwork · USD 400");
    expect(cardMeta(card({ column: "sent", source: "Hacker News", budget: null, emailedTo: "jobs@acme.io" }))).toBe("Hacker News · Mail enviado");
    expect(cardMeta(card({ column: "sent", source: "Hacker News", budget: null, emailedTo: "jobs@acme.io", repliedAt: "2026-12-09T17:00:00Z" }))).toBe("Hacker News · Respondió");
    expect(cardMeta(card({ column: "sent", source: "Hacker News", budget: null, emailedTo: "jobs@acme.io", repliedAt: "2026-12-09T17:00:00Z", needsOwner: true }))).toBe("Hacker News · Te toca responder");
    expect(cardMeta(card({ column: "paid", amountUsd: 1200 }))).toBe("Upwork · USD 1.200 cobrados");
  });

  it("lists the meetings still to come, the soonest first", () => {
    const now = local(9, 12);
    const at = (date: Date) => ({ startUtc: date.toISOString(), location: null });
    const cards = [
      card({ id: "late", column: "meeting", meeting: at(local(12, 18)) }),
      card({ id: "past", column: "meeting", meeting: at(local(8, 18)) }),
      card({ id: "soon", column: "meeting", meeting: at(local(10, 18)) }),
      card({ id: "undated", column: "meeting" }),
    ];
    expect(upcomingMeetings(cards, now).map((item) => item.id)).toEqual(["soon", "late"]);
  });
});
