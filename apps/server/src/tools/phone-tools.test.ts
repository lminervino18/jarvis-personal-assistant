import type { PhoneActionKind } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { PhoneActions, type PhoneAction, type PhoneAnswer } from "../phone/phone-actions.js";
import { toolsByName } from "./index.js";
import { runTool } from "./runner.js";
import type { AnyToolDefinition, ToolContext } from "./types.js";

const NOW = new Date("2026-12-15T10:00:00Z");

function setup(ownerAuthored = true) {
  const db = openMigratedDatabase(":memory:");
  const phone = new PhoneActions(db, () => NOW);
  const ctx: ToolContext = {
    services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], phone },
    conversationId: "conv-1",
    turnId: "turn-1",
    now: () => NOW,
    security: { tainted: false, taintSources: new Set(), ownerAuthored, authorizeWrite: async () => true },
    emitCard: () => {},
    emitPlayerCommand: () => {},
  };
  return { ctx, phone };
}

function connect(phone: PhoneActions, kinds: PhoneActionKind[], answer: (action: PhoneAction) => PhoneAnswer) {
  const received: PhoneAction[] = [];
  phone.attach({ kinds: new Set(kinds), send: (action) => { received.push(action); phone.settle(action.id, answer(action)); } });
  return received;
}

const tool = (name: string) => toolsByName.get(name as never) as AnyToolDefinition;

describe("phone tools", () => {
  it("sets an alarm at a time on the connected iPhone", async () => {
    const { ctx, phone } = setup();
    const received = connect(phone, ["alarm"], () => ({ ok: true, result: { scheduled: true } }));
    const result = await runTool(ctx, tool("phone_alarm_set"), { at: "2026-12-16T07:00:00-03:00", label: "Despertarse" });
    expect(result).toMatchObject({ ok: true, items: [{ kind: "alarm", at: "2026-12-16T07:00:00-03:00", label: "Despertarse", state: "set" }] });
    expect(received[0]).toMatchObject({ kind: "alarm", payload: { at: "2026-12-16T10:00:00.000Z", label: "Despertarse" } });
  });

  it("turns minutes into a timer that ends at a fixed time", async () => {
    const { ctx, phone } = setup();
    const received = connect(phone, ["timer"], () => ({ ok: true, result: {} }));
    expect(await runTool(ctx, tool("phone_alarm_set"), { minutes: 20 })).toMatchObject({ ok: true, items: [{ kind: "timer", state: "set" }] });
    expect(received[0]?.payload).toEqual({ at: "2026-12-15T10:20:00.000Z" });
  });

  it("keeps the alarm and says so when the iPhone is not connected", async () => {
    const { ctx } = setup();
    const result = await runTool(ctx, tool("phone_alarm_set"), { at: "2026-12-16T07:00:00-03:00" });
    expect(result).toMatchObject({ ok: true, items: [{ state: "waiting_for_iphone" }] });
    expect(result.ok && result.note).toContain("no afirmes");
  });

  it("refuses a time in the past and a call with both or neither of time and minutes", async () => {
    const { ctx } = setup();
    expect(await runTool(ctx, tool("phone_alarm_set"), { at: "2026-12-15T06:00:00-03:00" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await runTool(ctx, tool("phone_alarm_set"), {})).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await runTool(ctx, tool("phone_alarm_set"), { at: "2026-12-16T07:00:00-03:00", minutes: 5 })).toMatchObject({ ok: false });
  });

  it("passes on why the iPhone could not set it", async () => {
    const { ctx, phone } = setup();
    connect(phone, ["alarm"], () => ({ ok: false, error: "No tengo permiso para poner alarmas." }));
    expect(await runTool(ctx, tool("phone_alarm_set"), { at: "2026-12-16T07:00:00-03:00" })).toMatchObject({
      ok: false, error: { code: "upstream_error", message: "El iPhone no pudo: No tengo permiso para poner alarmas." },
    });
  });

  it("lists the alarms still to ring and cancels one on the iPhone", async () => {
    const { ctx, phone } = setup();
    const received = connect(phone, ["alarm", "alarm_cancel"], () => ({ ok: true, result: {} }));
    const set = await runTool(ctx, tool("phone_alarm_set"), { at: "2026-12-16T07:00:00-03:00" });
    const alarmId = set.ok ? (set.items[0] as { alarmId: string }).alarmId : "";
    expect(await runTool(ctx, tool("phone_alarm_list"), {})).toMatchObject({ ok: true, items: [{ alarmId, state: "set" }] });
    expect(await runTool(ctx, tool("phone_alarm_cancel"), { alarmId })).toMatchObject({ ok: true, items: [{ state: "cancelled" }] });
    expect(received.at(-1)).toMatchObject({ kind: "alarm_cancel", payload: { alarmId } });
    expect(await runTool(ctx, tool("phone_alarm_list"), {})).toMatchObject({ ok: true, items: [] });
    expect(await runTool(ctx, tool("phone_alarm_cancel"), { alarmId: "otro" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("creates a reminder for arriving at a place and returns the place the iPhone found", async () => {
    const { ctx, phone } = setup();
    const received = connect(phone, ["place_reminder"], () => ({ ok: true, result: { place: "Av. Corrientes 1234, CABA" } }));
    const result = await runTool(ctx, tool("phone_reminder_place"), { text: "Sacar la basura", on: "arrive", address: "Av. Corrientes 1234, CABA" });
    expect(result).toMatchObject({ ok: true, items: [{ text: "Sacar la basura", on: "arrive", place: "Av. Corrientes 1234, CABA", state: "created" }] });
    expect(received[0]?.payload).toEqual({ text: "Sacar la basura", on: "arrive", address: "Av. Corrientes 1234, CABA" });
    expect(await runTool(ctx, tool("phone_reminder_place"), { text: "x", on: "leave" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("reads the location only in a turn the owner wrote", async () => {
    const owner = setup();
    connect(owner.phone, ["location"], () => ({ ok: true, result: { latitude: -34.6, longitude: -58.4, accuracyMeters: 12 } }));
    expect(await runTool(owner.ctx, tool("phone_location"), {})).toMatchObject({ ok: true, items: [{ latitude: -34.6, longitude: -58.4 }] });

    const other = setup(false);
    const received = connect(other.phone, ["location"], () => ({ ok: true, result: {} }));
    expect(await runTool(other.ctx, tool("phone_location"), {})).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(received).toEqual([]);
  });

  it("says why the location cannot be read when the app is closed or too old", async () => {
    const { ctx, phone } = setup();
    expect(await runTool(ctx, tool("phone_location"), {})).toMatchObject({ ok: false, error: { code: "not_connected", message: expect.stringContaining("no tiene JARVIS abierto") } });
    connect(phone, ["alarm"], () => ({ ok: true, result: {} }));
    expect(await runTool(ctx, tool("phone_location"), {})).toMatchObject({ ok: false, error: { message: expect.stringContaining("no lee la ubicación") } });
  });
});
