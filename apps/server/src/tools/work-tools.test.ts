import type { Card, ToolResult, ToolSuccess } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { CalendarStore } from "../agenda/calendar-store.js";
import { LeadStore } from "../clients/lead-store.js";
import { WorkBoard } from "../clients/work-board.js";
import { openMigratedDatabase } from "../db/database.js";
import { toolsByName } from "./index.js";
import { runTool } from "./runner.js";
import type { AnyToolDefinition, ToolContext } from "./types.js";

function setup(now = new Date("2026-12-09T15:00:00Z")) {
  const db = openMigratedDatabase(":memory:");
  db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES ('conv-1', ?, ?)").run(now.toISOString(), now.toISOString());
  const store = new LeadStore(db);
  const work = new WorkBoard({ store, calendar: new CalendarStore(db), settingsPath: "/nonexistent/settings.json", timezone: "America/Argentina/Buenos_Aires" });
  const lead = store.add({ source: "workana", kind: "job", dedupeKey: "k1", url: "https://www.workana.com/job/landing", title: "Landing para una panadería", summary: "Piden una landing.", details: "Necesito una landing.", budget: "USD 300", language: "es", score: 85, reason: "Encaja.", }, now)!;
  store.propose(lead.id, "Hola, te armo la landing.", now);
  const cards: Card[] = [];
  const ctx: ToolContext = {
    services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], work },
    conversationId: "conv-1",
    turnId: "turn-1",
    now: () => now,
    security: { tainted: false, taintSources: new Set() },
    emitCard: (card) => cards.push(card),
    emitPlayerCommand: () => {},
  };
  const run = (name: string, input: object, turnId = "turn-1") => runTool({ ...ctx, turnId }, toolsByName.get(name as never) as AnyToolDefinition, input);
  return { ctx, store, lead, cards, run };
}

function items<T = Record<string, unknown>>(result: ToolResult<unknown>): T[] {
  expect(result.ok).toBe(true);
  return (result as ToolSuccess<T>).items;
}

describe("work tools", () => {
  it("reads the board with each client's proposal, and marks the turn as having read third-party text", async () => {
    const { ctx, lead, run } = setup();
    const result = await run("work_list", {});
    expect(items(result)).toEqual([
      expect.objectContaining({ id: lead.id, column: "Posibles", title: "Landing para una panadería", platform: "Workana", proposal: "Hola, te armo la landing.", score: 85 }),
    ]);
    expect(result.ok && result.note).toBe("Cobrado en diciembre: USD 0.");
    expect(items(await run("work_list", { column: "paid" }))).toEqual([]);
    expect(ctx.security.tainted).toBe(true);
  });

  it("replaces a proposal and moves a client, and asks for the amount to mark it paid", async () => {
    const { store, lead, run } = setup();
    expect(items(await run("work_update", { id: lead.id, proposal: "Hola, la entrego en una semana." }))).toEqual([expect.objectContaining({ proposal: "Hola, la entrego en una semana." })]);
    const refused = await run("work_update", { id: lead.id, to: "paid", proposal: "Otra versión" }, "turn-2");
    expect(refused).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(store.get(lead.id)?.proposal).toBe("Hola, la entrego en una semana.");
    expect(items(await run("work_update", { id: lead.id, to: "paid", amountUsd: 300 }, "turn-3"))).toEqual([expect.objectContaining({ column: "Cobrado", paidUsd: 300 })]);
    expect((await run("work_update", { id: "00000000-0000-4000-8000-000000000000", to: "sent" }, "turn-4"))).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("waits for the owner's OK to change the board after reading it", async () => {
    const { store, lead, cards, run } = setup();
    await run("work_list", {});
    const held = await run("work_update", { id: lead.id, to: "sent" });
    expect(held).toMatchObject({ ok: false, error: { code: "needs_confirmation" } });
    expect(cards.map((card) => card.kind)).toEqual(["confirm"]);
    expect(store.get(lead.id)?.status).toBe("proposed");
  });
});
