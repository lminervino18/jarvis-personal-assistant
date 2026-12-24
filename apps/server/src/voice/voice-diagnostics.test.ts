import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { percentiles, voiceDiagnostics } from "./voice-diagnostics.js";

describe("voice diagnostics", () => {
  it("computes percentiles without inventing numbers for empty data", () => {
    expect(percentiles([])).toEqual({ n: 0 });
    expect(percentiles([null, undefined])).toEqual({ n: 0 });
    const values = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(percentiles(values)).toEqual({ n: 100, p50: 50, p95: 95, p99: 99 });
    expect(percentiles([7])).toEqual({ n: 1, p50: 7, p95: 7, p99: 7 });
  });

  it("splits call turns by lane and counts how they were cut", () => {
    const db = openMigratedDatabase(":memory:");
    const now = new Date("2026-12-24T12:00:00Z");
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES ('c', ?, ?)").run(now.toISOString(), now.toISOString());
    const insert = db.prepare(
      `INSERT INTO turns (id, conversation_id, input_mode, reply_mode, status, claude_session_id, started_at, ended_at, stt_ms, first_text_ms, first_audio_ms, client_first_audio_ms, endpoint_ms, cancel_reason)
       VALUES (?, 'c', ?, 'voice', ?, ?, ?, ?, 100, ?, ?, ?, 500, ?)`,
    );
    const at = "2026-12-24T11:00:00.000Z";
    const end = "2026-12-24T11:00:02.000Z";
    insert.run("f1", "voice", "completed", "", at, end, 300, 600, 900, null);
    insert.run("f2", "voice", "completed", "", at, end, 400, 700, 1000, null);
    insert.run("m1", "voice", "completed", "sess", at, end, 3000, 3600, 4200, null);
    insert.run("m2", "voice", "cancelled", null, at, end, null, null, null, "user_stop");
    insert.run("old", "voice", "completed", "", "2026-11-01T00:00:00.000Z", end, 1, 1, 1, null);
    insert.run("text", "text", "completed", "sess", at, end, 1, 1, 1, null);
    const report = voiceDiagnostics(db, 7, now);
    expect(report.lanes.fast).toMatchObject({ turns: 2, completed: 2, firstText: { n: 2, p50: 300, p95: 400 }, heardOnPhone: { p50: 900 } });
    expect(report.lanes.fast.turnDone.p50).toBe(2100);
    expect(report.lanes.main).toMatchObject({ turns: 2, completed: 1, cancelled: 1, cancelledBy: { user_stop: 1 }, firstText: { p50: 3000 } });
  });
});
