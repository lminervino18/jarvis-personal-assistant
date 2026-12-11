// Voice turn latency and outcome report from jarvis.db. Run inside the server container:
//   docker compose exec -T -e SINCE=2026-11-23T00:00:00Z server node --input-type=module - < infra/scripts/voice-report.mjs
import Database from "better-sqlite3";

const db = new Database("/data/jarvis.db", { readonly: true });
const since = process.env.SINCE ?? "1970-01-01T00:00:00Z";
const rows = db
  .prepare(
    "SELECT input_mode, status, used_tools, stt_ms, first_text_ms, first_audio_ms, client_first_audio_ms, ack_ms, endpoint_reason, endpoint_ms, cancel_reason, heard_ms FROM turns WHERE started_at >= ? ORDER BY started_at",
  )
  .all(since);

function percentile(values, p) {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : "-";
}

function column(turns, key) {
  const values = turns.map((turn) => turn[key]);
  return `${percentile(values, 0.5)} / ${percentile(values, 0.95)} ms (n=${values.filter((value) => value !== null).length})`;
}

const voice = rows.filter((turn) => turn.input_mode === "voice");
const outcomes = {};
for (const turn of voice) outcomes[turn.status] = (outcomes[turn.status] ?? 0) + 1;
console.log(`since ${since}: ${voice.length} voice turns`, JSON.stringify(outcomes));
for (const [label, turns] of [["voice, completed", voice.filter((turn) => turn.status === "completed")], ["voice, completed, no tools", voice.filter((turn) => turn.status === "completed" && !turn.used_tools)]]) {
  console.log(`${label} (n=${turns.length})`);
  console.log(`  stt            p50 / p95: ${column(turns, "stt_ms")}`);
  console.log(`  first text     p50 / p95: ${column(turns, "first_text_ms")}`);
  console.log(`  first audio    p50 / p95: ${column(turns, "first_audio_ms")} (server)`);
  console.log(`  heard by phone p50 / p95: ${column(turns, "client_first_audio_ms")}`);
}
const counted = (turns, key) => {
  const counts = {};
  for (const turn of turns) if (turn[key] !== null && turn[key] !== undefined) counts[turn[key]] = (counts[turn[key]] ?? 0) + 1;
  return JSON.stringify(counts);
};
const completed = voice.filter((turn) => turn.status === "completed");
const acknowledged = completed.filter((turn) => turn.ack_ms !== null);
console.log(`end of turn reasons: ${counted(voice, "endpoint_reason")}`);
console.log(`  pause to close p50 / p95: ${column(voice.filter((turn) => turn.endpoint_reason === "silence" || turn.endpoint_reason === "complete"), "endpoint_ms")}`);
console.log(`cancelled by: ${counted(voice.filter((turn) => turn.status === "cancelled"), "cancel_reason")}`);
console.log(`spoken acknowledgments: ${acknowledged.length} of ${completed.length} completed turns`);
console.log(`  acknowledgment p50 / p95: ${column(acknowledged, "ack_ms")}`);
console.log(`  useful audio after an acknowledgment p50 / p95: ${column(acknowledged, "first_text_ms")} (first text; the acknowledgment does not shorten it)`);
console.log(`heard before interrupting p50 / p95: ${column(voice.filter((turn) => turn.heard_ms !== null), "heard_ms")}`);

const calls = db
  .prepare("SELECT started_at, ended_at, end_reason, utterances, turns, other_voices, filler, unverified FROM voice_calls WHERE started_at >= ? ORDER BY started_at")
  .all(since)
  .map((call) => ({ ...call, seconds: Math.round((Date.parse(call.ended_at) - Date.parse(call.started_at)) / 1000) }));
const total = (key) => calls.reduce((sum, call) => sum + call[key], 0);
console.log(`calls: ${calls.length}, ended by ${counted(calls, "end_reason")}`);
console.log(`  length p50 / p95: ${percentile(calls.map((call) => call.seconds), 0.5)} / ${percentile(calls.map((call) => call.seconds), 0.95)} s`);
console.log(`  utterances ${total("utterances")}: turns ${total("turns")} (unverified ${total("unverified")}), other voices ${total("other_voices")}, filler ${total("filler")}`);
