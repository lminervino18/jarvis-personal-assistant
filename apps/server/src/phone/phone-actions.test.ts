import type { PhoneActionKind } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { PhoneActions, type PhoneAction } from "./phone-actions.js";

function setup(start = "2026-12-15T10:00:00Z") {
  const clock = { now: new Date(start) };
  const phone = new PhoneActions(openMigratedDatabase(":memory:"), () => clock.now);
  return { phone, clock };
}

function link(kinds: PhoneActionKind[], onAction: (action: PhoneAction) => void = () => {}) {
  const received: PhoneAction[] = [];
  return { received, link: { kinds: new Set(kinds), send: (action: PhoneAction) => { received.push(action); onAction(action); } } };
}

describe("PhoneActions", () => {
  it("returns the iPhone's answer when it comes in time", async () => {
    const { phone } = setup();
    phone.attach(link(["alarm"], (action) => phone.settle(action.id, { ok: true, result: { scheduled: true } })).link);
    const outcome = await phone.run("alarm", { at: "2026-12-16T10:00:00.000Z" }, { waitMs: 1000, expiresAt: new Date("2026-12-16T10:00:00Z") });
    expect(outcome).toMatchObject({ state: "done", result: { scheduled: true } });
    expect(phone.find(outcome.id)?.state).toBe("done");
  });

  it("keeps an alarm for an iPhone that is not connected and hands it over when it connects", async () => {
    const { phone } = setup();
    const outcome = await phone.run("alarm", { at: "2026-12-16T10:00:00.000Z" }, { waitMs: 1000, expiresAt: new Date("2026-12-16T10:00:00Z") });
    expect(outcome.state).toBe("pending");
    const later = link(["alarm", "location"]);
    phone.attach(later.link);
    expect(later.received).toEqual([{ id: outcome.id, kind: "alarm", payload: { at: "2026-12-16T10:00:00.000Z" } }]);
  });

  it("never hands over an action whose time already passed or that was cancelled", async () => {
    const { phone, clock } = setup();
    const old = await phone.run("timer", { at: "2026-12-15T10:20:00.000Z" }, { waitMs: 10, expiresAt: new Date("2026-12-15T10:20:00Z") });
    const cancelled = await phone.run("alarm", { at: "2026-12-16T10:00:00.000Z" }, { waitMs: 10, expiresAt: new Date("2026-12-16T10:00:00Z") });
    expect(phone.cancel(cancelled.id)).toBe(true);
    clock.now = new Date("2026-12-15T11:00:00Z");
    const later = link(["alarm", "timer"]);
    phone.attach(later.link);
    expect(later.received).toEqual([]);
    expect(phone.find(old.id)?.state).toBe("expired");
  });

  it("does not keep a reading of the location and says when no iPhone can answer", async () => {
    const { phone } = setup();
    expect(await phone.run("location", {}, { waitMs: 10 })).toMatchObject({ state: "offline" });
    phone.attach(link(["location"]).link);
    expect(await phone.run("location", {}, { waitMs: 10 })).toMatchObject({ state: "failed" });
  });

  it("only sends an action to connections whose app version runs it, and counts only the first answer", async () => {
    const { phone } = setup();
    const old = link(["alarm"]);
    const current = link(["alarm", "place_reminder"], (action) => {
      phone.settle(action.id, { ok: true, result: { place: "Casa" } });
      phone.settle(action.id, { ok: false, error: "tarde" });
    });
    phone.attach(old.link);
    phone.attach(current.link);
    const outcome = await phone.run("place_reminder", { text: "Sacar la basura", on: "arrive", here: true }, { waitMs: 1000, expiresAt: new Date("2026-12-22T10:00:00Z") });
    expect(outcome).toMatchObject({ state: "done", result: { place: "Casa" } });
    expect(old.received).toEqual([]);
    expect(phone.find(outcome.id)?.state).toBe("done");
  });

  it("stops sending to a connection once it detaches", async () => {
    const { phone } = setup();
    const gone = link(["alarm"]);
    const detach = phone.attach(gone.link);
    detach();
    expect(phone.connected()).toBe(false);
    await phone.run("alarm", { at: "2026-12-16T10:00:00.000Z" }, { waitMs: 10, expiresAt: new Date("2026-12-16T10:00:00Z") });
    expect(gone.received).toEqual([]);
  });
});
