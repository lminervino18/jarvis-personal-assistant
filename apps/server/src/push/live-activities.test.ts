import { readFileSync } from "node:fs";
import type { BuildChatState } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import type { ApnsTarget, LiveActivityPush } from "./apns.js";
import { buildActivityContent, LiveActivityStore, LiveActivityUpdater } from "./live-activities.js";
import { PushSendError } from "./sender.js";

const START = new Date("2026-12-14T15:00:00.000Z");
const TOKEN = "c".repeat(64);
const at = (seconds: number) => new Date(START.getTime() + seconds * 1000);

const working: BuildChatState = {
  status: "working",
  activity: "Probando el cambio",
  steps: [
    { text: "Leer el código", status: "completed" },
    { text: "Probando el cambio", status: "in_progress" },
    { text: "Publicar", status: "pending" },
  ],
};

function setup(initial: BuildChatState = working) {
  const store = new LiveActivityStore(openMigratedDatabase(":memory:"));
  const sent: { target: ApnsTarget; update: LiveActivityPush }[] = [];
  const apns = {
    failure: undefined as PushSendError | undefined,
    async sendLiveActivity(target: ApnsTarget, update: LiveActivityPush) {
      if (this.failure) throw this.failure;
      sent.push({ target, update });
    },
  };
  let state = initial;
  let queued = false;
  const updater = new LiveActivityUpdater(store, () => ({ state, queued }), apns);
  store.register({ id: "A1", kind: "build", token: TOKEN, environment: "sandbox" }, START);
  return { store, sent, apns, updater, set: (next: BuildChatState, waiting = false) => ((state = next), (queued = waiting)) };
}

describe("live activity content", () => {
  it("shows the current activity, the steps done and the publication", () => {
    expect(buildActivityContent({ ...working, publication: { status: "running", title: "feat: algo" } })).toEqual({
      status: "working",
      activity: "Probando el cambio",
      done: 1,
      total: 3,
      publication: "running",
    });
  });

  it("matches the update the iPhone walk decodes, so the app and the server agree on every key", () => {
    const fixture: unknown = JSON.parse(readFileSync(new URL("../../fixtures/synthetic/build-activity-working.json", import.meta.url), "utf8"));
    const steps = ["Leer", "Planear", "Probando el cambio", "Revisar", "Publicar"].map((text, index) => ({
      text,
      status: index < 2 ? ("completed" as const) : index === 2 ? ("in_progress" as const) : ("pending" as const),
    }));
    expect(buildActivityContent({ status: "working", steps })).toEqual(fixture);
  });

  it("says when Construir resumes after the plan's limit, in seconds since 1970", () => {
    expect(buildActivityContent({ status: "waiting", steps: [], resumeAt: "2026-12-14T18:09:00.000Z" }).resumeAt).toBe(Date.parse("2026-12-14T18:09:00.000Z") / 1000);
  });

  it("says a request is queued while Construir has not taken it", () => {
    expect(buildActivityContent({ status: "idle", steps: [] }, true).status).toBe("queued");
    expect(buildActivityContent({ status: "working", steps: [] }, true).status).toBe("working");
  });

  it("falls back to the step in progress and trims long activities", () => {
    const content = buildActivityContent({ status: "working", steps: [{ text: "x".repeat(300), status: "in_progress" }] });
    expect(content.activity).toHaveLength(120);
  });
});

describe("live activity updater", () => {
  it("sends what changed, once, and waits between updates", async () => {
    const { sent, updater, set } = setup();
    expect(await updater.runOnce(at(0))).toBe(1);
    expect(await updater.runOnce(at(5))).toBe(0);
    set({ ...working, activity: "Revisando" });
    expect(await updater.runOnce(at(5))).toBe(0);
    expect(await updater.runOnce(at(11))).toBe(1);
    expect(sent.map(({ update }) => [update.event, (update.contentState as { activity: string }).activity])).toEqual([
      ["update", "Probando el cambio"],
      ["update", "Revisando"],
    ]);
    expect(sent[0]?.target).toMatchObject({ token: TOKEN, environment: "sandbox" });
  });

  it("ends the activity once Construir stopped working and the publication is over", async () => {
    const { store, sent, updater, set } = setup();
    await updater.runOnce(at(0));
    set({ status: "idle", steps: working.steps, publication: { status: "running", title: "feat: algo" } });
    await updater.runOnce(at(20));
    expect(sent.at(-1)?.update.event).toBe("update");
    set({ status: "idle", steps: working.steps, publication: { status: "published", title: "feat: algo" } });
    await updater.runOnce(at(40));
    const last = sent.at(-1)?.update;
    expect(last?.event).toBe("end");
    expect(last?.dismissAt).toEqual(at(40 + 30 * 60));
    expect(store.open()).toEqual([]);
  });

  it("stays open while Construir waits for the plan, the runner is offline or another request is queued", async () => {
    const { store, sent, updater, set } = setup();
    await updater.runOnce(at(0));
    set({ status: "waiting", steps: [], resumeAt: at(3600).toISOString() });
    await updater.runOnce(at(20));
    set({ status: "offline", steps: [] });
    await updater.runOnce(at(40));
    set({ status: "idle", steps: [] }, true);
    await updater.runOnce(at(60));
    expect(sent.map(({ update }) => update.event)).toEqual(["update", "update", "update", "update"]);
    expect(store.open()).toHaveLength(1);
    set({ status: "idle", steps: [] });
    await updater.runOnce(at(80));
    expect(store.open()).toEqual([]);
  });

  it("waits for a request that has not started yet, and ends it if it never does", async () => {
    const { store, sent, updater } = setup({ status: "idle", steps: [] });
    await updater.runOnce(at(60));
    expect(sent.map(({ update }) => update.event)).toEqual(["update"]);
    expect(store.open()).toHaveLength(1);
    await updater.runOnce(at(4 * 60));
    expect(sent.map(({ update }) => update.event)).toEqual(["update", "end"]);
    expect(store.open()).toEqual([]);
  });

  it("forgets activities Apple says are gone and retries the rest", async () => {
    const { store, apns, updater } = setup();
    apns.failure = new PushSendError("apns_500", 500);
    expect(await updater.runOnce(at(0))).toBe(0);
    expect(store.open()).toHaveLength(1);
    apns.failure = new PushSendError("apns_410_Unregistered", 410, true);
    await updater.runOnce(at(20));
    expect(store.open()).toEqual([]);
  });

  it("drops activities left open for hours without sending anything", async () => {
    const { store, sent, updater } = setup();
    await updater.runOnce(at(9 * 60 * 60));
    expect(sent).toEqual([]);
    expect(store.open()).toEqual([]);
  });
});
