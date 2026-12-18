// Voice turn latency and outcome report from jarvis.db. Run inside the server container:
//   docker compose exec -T -e SINCE=2026-11-23T00:00:00Z server node --input-type=module - < infra/scripts/voice-report.mjs
// With SPLIT=<iso date> (a deploy, for instance) it prints the same report before and after that moment.
// Since 2026-12-18 first_audio_ms and client_first_audio_ms time the reply itself, not an acknowledgment.
import Database from "better-sqlite3";

const db = new Database(process.env.DB ?? "/data/jarvis.db", { readonly: true });
const since = process.env.SINCE ?? "1970-01-01T00:00:00Z";
const split = process.env.SPLIT;
const rows = db
  .prepare(
    `SELECT input_mode, status, used_tools, started_at, ended_at, stt_ms, first_text_ms, first_audio_ms, client_first_audio_ms, ack_ms,
            endpoint_reason, endpoint_ms, cancel_reason, heard_ms FROM turns WHERE started_at >= ? ORDER BY started_at`,
  )
  .all(since)
  .map((turn) => ({ ...turn, done_ms: turn.ended_at ? Date.parse(turn.ended_at) - Date.parse(turn.started_at) + (turn.stt_ms ?? 0) : null }));
const calls = db
  .prepare("SELECT started_at, ended_at, end_reason, utterances, turns, filler FROM voice_calls WHERE started_at >= ? ORDER BY started_at")
  .all(since)
  .map((call) => ({ ...call, seconds: Math.round((Date.parse(call.ended_at) - Date.parse(call.started_at)) / 1000) }));

function percentile(values, p) {
  const sorted = values.filter((value) => value !== null && value !== undefined).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : "-";
}

function column(turns, key) {
  const values = turns.map((turn) => turn[key]);
  return `${percentile(values, 0.5)} / ${percentile(values, 0.95)} ms (n=${values.filter((value) => value !== null).length})`;
}

function counted(items, key) {
  const counts = {};
  for (const item of items) if (item[key] !== null && item[key] !== undefined) counts[item[key]] = (counts[item[key]] ?? 0) + 1;
  return JSON.stringify(counts);
}

function report(label, turns, callRows) {
  const voice = turns.filter((turn) => turn.input_mode === "voice");
  const completed = voice.filter((turn) => turn.status === "completed");
  const cancelled = voice.filter((turn) => turn.status === "cancelled");
  console.log(`\n== ${label}: ${voice.length} voice turns ${counted(voice, "status")}, cancelled ${voice.length ? Math.round((cancelled.length / voice.length) * 100) : 0}%`);
  console.log("  every time below counts from the moment the server closed the owner's turn");
  for (const [name, group] of [["completed", completed], ["completed, no tools", completed.filter((turn) => !turn.used_tools)], ["completed, with tools", completed.filter((turn) => turn.used_tools)]]) {
    console.log(`  ${name} (n=${group.length})`);
    console.log(`    final transcript        p50 / p95: ${column(group, "stt_ms")}`);
    console.log(`    first text              p50 / p95: ${column(group, "first_text_ms")}`);
    console.log(`    acknowledgment audio    p50 / p95: ${column(group, "ack_ms")}`);
    console.log(`    reply audio, server     p50 / p95: ${column(group, "first_audio_ms")}`);
    console.log(`    reply heard, phone      p50 / p95: ${column(group, "client_first_audio_ms")}`);
    console.log(`    turn done               p50 / p95: ${column(group, "done_ms")}`);
  }
  console.log(`  end of turn reasons: ${counted(voice, "endpoint_reason")}`);
  for (const reason of ["complete", "short", "silence"]) {
    console.log(`    pause to close, ${reason.padEnd(8)} p50 / p95: ${column(voice.filter((turn) => turn.endpoint_reason === reason), "endpoint_ms")} (plus the phone's own 450 ms)`);
  }
  console.log(`  cancelled by: ${counted(cancelled, "cancel_reason")}`);
  console.log(`  heard before interrupting p50 / p95: ${column(voice.filter((turn) => turn.heard_ms !== null), "heard_ms")}`);
  const total = (key) => callRows.reduce((sum, call) => sum + call[key], 0);
  console.log(`  calls: ${callRows.length}, ended by ${counted(callRows, "end_reason")}`);
  console.log(`    length p50 / p95: ${percentile(callRows.map((call) => call.seconds), 0.5)} / ${percentile(callRows.map((call) => call.seconds), 0.95)} s`);
  console.log(`    utterances ${total("utterances")}: turns ${total("turns")}, filler ${total("filler")}`);
}

if (split) {
  report(`before ${split}`, rows.filter((turn) => turn.started_at < split), calls.filter((call) => call.started_at < split));
  report(`after ${split}`, rows.filter((turn) => turn.started_at >= split), calls.filter((call) => call.started_at >= split));
} else {
  report(`since ${since}`, rows, calls);
}
