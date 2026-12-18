import { randomUUID } from "node:crypto";
import type { Db } from "../db/database.js";

export type CallEndReason = "hangup" | "farewell" | "disconnected";

/** What one call heard and why it ended: counts only, never audio or words. */
export interface CallSummary {
  startedAt: Date;
  endedAt: Date;
  endReason: CallEndReason;
  /** Stretches of speech the phone sent. */
  utterances: number;
  /** Utterances that became a turn. */
  turns: number;
  /** Dropped as filler or a backchannel while a reply was going on. */
  filler: number;
}

/**
 * One row per call, so cut calls and turns started by background noise can be measured. The
 * `other_voices` and `unverified` columns belonged to the owner's voiceprint, removed on 2026-12-18,
 * and stay at 0.
 */
export class CallLog {
  constructor(private readonly db: Db) {}

  record(call: CallSummary): void {
    this.db
      .prepare(
        `INSERT INTO voice_calls (id, started_at, ended_at, end_reason, utterances, turns, other_voices, filler, unverified)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0)`,
      )
      .run(randomUUID(), call.startedAt.toISOString(), call.endedAt.toISOString(), call.endReason, call.utterances, call.turns, call.filler);
  }
}
