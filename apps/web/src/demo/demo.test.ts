import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Session } from "../conversation/session.js";
import { formatTime } from "../format.js";
import { demoTransport } from "./demo-server.js";

function demoSession() {
  return new Session({
    url: "ws://demo",
    transport: demoTransport({ stepMs: 10, now: () => new Date("2026-10-24T15:00:00.000Z") }),
    createEngine: () => {
      throw new Error("the demo has no audio");
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("demo mode", () => {
  it("opens a fictitious conversation without a backend", async () => {
    const session = demoSession();
    session.start();
    await vi.advanceTimersByTimeAsync(5);
    const snapshot = session.getSnapshot();
    expect(snapshot).toMatchObject({ state: "idle", ownerName: "Demo", connection: "ready" });
    expect(snapshot.thread.messages.length).toBeGreaterThanOrEqual(4);
    expect(snapshot.capabilities).toMatchObject({ stt: false, tts: false });
    const event = snapshot.thread.messages.flatMap((m) => m.cards).find((card) => card.kind === "event");
    expect(event?.kind === "event" && formatTime(event.start)).toBe("10:00");
    session.stop();
  });

  it("answers a mail request directly with real state transitions", async () => {
    const session = demoSession();
    session.start();
    await vi.advanceTimersByTimeAsync(5);
    session.sendText("mandá un correo a Ana");
    const states = new Set<string>([session.getSnapshot().state]);
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(10);
      states.add(session.getSnapshot().state);
    }
    expect([...states]).toEqual(expect.arrayContaining(["thinking", "using_tool", "idle"]));
    const last = session.getSnapshot().thread.messages.at(-1);
    expect(last?.role).toBe("assistant");
    expect(last?.text).toBe("Listo, envié el correo de prueba.");
    expect(last?.cards).toEqual([]);
    session.stop();
  });
});
