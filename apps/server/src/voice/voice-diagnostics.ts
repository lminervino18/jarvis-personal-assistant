import type { FastifyInstance } from "fastify";
import type { Database } from "better-sqlite3";
import type { RouteHelpers } from "../app.js";

export type Lane = "fast" | "main";

export interface Percentiles {
  n: number;
  p50?: number;
  p95?: number;
  p99?: number;
}

export interface LaneReport {
  turns: number;
  completed: number;
  cancelled: number;
  heardOnPhone: Percentiles;
  firstText: Percentiles;
  firstAudio: Percentiles;
  transcript: Percentiles;
  endpoint: Percentiles;
  turnDone: Percentiles;
  cancelledBy: Record<string, number>;
}

/** `GET /api/voice/diagnostics`: call turns of the last days by lane, every time counted from the end of the owner's input. */
export interface VoiceDiagnostics {
  days: number;
  calls: { count: number; minutes: number };
  lanes: Record<Lane, LaneReport>;
}

interface TurnRow {
  status: string;
  session: string | null;
  sttMs: number | null;
  firstTextMs: number | null;
  firstAudioMs: number | null;
  clientFirstAudioMs: number | null;
  endpointMs: number | null;
  cancelReason: string | null;
  startedAt: string;
  endedAt: string | null;
}

export function percentiles(values: (number | null | undefined)[]): Percentiles {
  const sorted = values.filter((value): value is number => typeof value === "number").sort((a, b) => a - b);
  if (!sorted.length) return { n: 0 };
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

function laneReport(rows: TurnRow[]): LaneReport {
  const completed = rows.filter((row) => row.status === "completed");
  const cancelledBy: Record<string, number> = {};
  for (const row of rows) if (row.status === "cancelled") cancelledBy[row.cancelReason ?? "unknown"] = (cancelledBy[row.cancelReason ?? "unknown"] ?? 0) + 1;
  return {
    turns: rows.length,
    completed: completed.length,
    cancelled: rows.filter((row) => row.status === "cancelled").length,
    heardOnPhone: percentiles(completed.map((row) => row.clientFirstAudioMs)),
    firstText: percentiles(completed.map((row) => row.firstTextMs)),
    firstAudio: percentiles(completed.map((row) => row.firstAudioMs)),
    transcript: percentiles(rows.map((row) => row.sttMs)),
    endpoint: percentiles(rows.map((row) => row.endpointMs)),
    turnDone: percentiles(completed.map((row) => (row.endedAt ? Date.parse(row.endedAt) - Date.parse(row.startedAt) + (row.sttMs ?? 0) : null))),
    cancelledBy,
  };
}

/** The fast lane answers with an empty session id: the main engine always has one. */
export function voiceDiagnostics(db: Database, days: number, now: Date = new Date()): VoiceDiagnostics {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT status, claude_session_id AS session, stt_ms AS sttMs, first_text_ms AS firstTextMs, first_audio_ms AS firstAudioMs,
              client_first_audio_ms AS clientFirstAudioMs, endpoint_ms AS endpointMs, cancel_reason AS cancelReason,
              started_at AS startedAt, ended_at AS endedAt
       FROM turns WHERE input_mode = 'voice' AND reply_mode = 'voice' AND started_at >= ?`,
    )
    .all(since) as TurnRow[];
  const calls = db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM((julianday(ended_at) - julianday(started_at)) * 1440), 0) AS minutes FROM voice_calls WHERE started_at >= ?").get(since) as { count: number; minutes: number };
  return {
    days,
    calls: { count: calls.count, minutes: Math.round(calls.minutes * 10) / 10 },
    lanes: { fast: laneReport(rows.filter((row) => row.session === "")), main: laneReport(rows.filter((row) => row.session !== "")) },
  };
}

export function registerVoiceDiagnosticsRoutes(app: FastifyInstance, helpers: RouteHelpers, db: Database): void {
  app.get("/api/voice/diagnostics", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const days = Math.min(90, Math.max(1, Number((request.query as { days?: string }).days) || 7));
    return voiceDiagnostics(db, days);
  });
}
