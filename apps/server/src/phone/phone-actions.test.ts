import type { PhoneActionKind, PhoneDevice } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { PhoneActions, type PhoneAction } from "./phone-actions.js";

function setup(start = "2026-12-15T10:00:00Z") {
  const clock = { now: new Date(start) };
  const phone = new PhoneActions(openMigratedDatabase(":memory:"), () => clock.now);
  return { phone, clock };
}

interface LinkOptions {
  device?: PhoneDevice;
  awake?: boolean;
  usedAt?: number;
}

function link(kinds: PhoneActionKind[], onAction: (action: PhoneAction) => void = () => {}, options: LinkOptions = {}) {
  const received: PhoneAction[] = [];
  return {
    received,
    link: {
      kinds: new Set(kinds),
      device: options.device ?? "iphone",
      usedAt: () => options.usedAt ?? 0,
      awake: async () => options.awake ?? true,
      send: (action: PhoneAction) => {
        received.push(action);
        onAction(action);
      },
    },
  };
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

  it("answers offline at once when the only app connected does not answer a ping, and never sends it the reading", async () => {
    const { phone } = setup();
    const asleep = link(["location"], () => {}, { awake: false });
    phone.attach(asleep.link);
    const started = Date.now();
    expect(await phone.run("location", {}, { waitMs: 20_000 })).toMatchObject({ state: "offline" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(asleep.received).toEqual([]);
  });

  it("keeps an alarm for a sleeping app without waiting, and still hands it over in case it wakes", async () => {
    const { phone } = setup();
    const asleep = link(["alarm"], () => {}, { awake: false });
    phone.attach(asleep.link);
    const started = Date.now();
    const outcome = await phone.run("alarm", { at: "2026-12-16T10:00:00.000Z" }, { waitMs: 20_000, expiresAt: new Date("2026-12-16T10:00:00Z") });
    expect(outcome.state).toBe("pending");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(asleep.received).toHaveLength(1);
  });

  it("reads the location on one awake connection, the iPhone before a browser, and a browser only while the owner uses it", async () => {
    const { phone, clock } = setup();
    const answer = (device: string) => (action: PhoneAction) => phone.settle(action.id, { ok: true, result: { from: device } });
    const browser = link(["location"], answer("browser"), { device: "browser", usedAt: clock.now.getTime() - 60_000 });
    const idle = link(["location"], answer("idle"), { device: "browser", usedAt: clock.now.getTime() - 10 * 60_000 });
    phone.attach(idle.link);
    phone.attach(browser.link);
    expect(await phone.run("location", {}, { waitMs: 1000 })).toMatchObject({ state: "done", device: "browser", result: { from: "browser" } });
    const iphone = link(["location"], answer("iphone"));
    phone.attach(iphone.link);
    expect(await phone.run("location", {}, { waitMs: 1000 })).toMatchObject({ state: "done", device: "iphone", result: { from: "iphone" } });
    expect(idle.received).toEqual([]);
    expect(browser.received).toHaveLength(1);
  });

  it("says when the awake app took too long to answer", async () => {
    const { phone } = setup();
    phone.attach(link(["location"]).link);
    expect(await phone.run("location", {}, { waitMs: 10 })).toMatchObject({ state: "failed", timedOut: true, device: "iphone" });
  });
});
