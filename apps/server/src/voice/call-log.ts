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
  /** Dropped because the voiceprint said it was someone else. */
  otherVoices: number;
  /** Dropped as filler or a backchannel while a reply was going on. */
  filler: number;
  /** Turns that started without a voiceprint verdict: too short to judge, or no voiceprint. */
  unverified: number;
}

/** One row per call, so cut calls and turns started by background noise can be measured. */
export class CallLog {
  constructor(private readonly db: Db) {}

  record(call: CallSummary): void {
    this.db
      .prepare(
        `INSERT INTO voice_calls (id, started_at, ended_at, end_reason, utterances, turns, other_voices, filler, unverified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), call.startedAt.toISOString(), call.endedAt.toISOString(), call.endReason, call.utterances, call.turns, call.otherVoices, call.filler, call.unverified);
  }
}
