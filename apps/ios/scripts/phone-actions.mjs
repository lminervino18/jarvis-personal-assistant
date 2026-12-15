import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [dataDir, command] = process.argv.slice(2);
if (!dataDir || !["queue", "report"].includes(command)) throw new Error("usage: phone-actions.mjs <data dir> queue|report");
const db = new DatabaseSync(resolve(dataDir, "jarvis.db"));
db.exec("PRAGMA busy_timeout = 5000");

if (command === "queue") {
  const now = Date.now();
  const insert = db.prepare("INSERT INTO phone_actions (id, kind, payload, state, created_at, expires_at) VALUES (?, ?, ?, 'pending', ?, ?)");
  const timerEnds = new Date(now + 30 * 60_000).toISOString();
  insert.run(randomUUID(), "timer", JSON.stringify({ at: timerEnds, label: "Té" }), new Date(now).toISOString(), timerEnds);
  const reminder = { text: "Regar las plantas", on: "arrive", here: true };
  insert.run(randomUUID(), "place_reminder", JSON.stringify(reminder), new Date(now + 1).toISOString(), new Date(now + 7 * 86_400_000).toISOString());
  queueVideo(now);
} else {
  const rows = db.prepare("SELECT kind, state, result, error FROM phone_actions ORDER BY created_at").all();
  console.log(rows.length ? rows.map((row) => `Phone action: ${row.kind}, ${row.state}${row.error ? `, ${row.error}` : ""}${row.result ? `, ${row.result}` : ""}`).join("\n") : "Phone action: none");
}

function queueVideo(now) {
  const id = randomUUID();
  const started = new Date(now - 2 * 60_000).toISOString();
  const title = "Resumen del viaje";
  const brief = { title, audience: "Prueba", goal: "other", message: "Un video de prueba", purpose: "probar la actividad", scenes: [{ type: "title", narration: "Hola.", title }] };
  db.prepare("INSERT INTO videos (id, title, owner_name, current_version, created_at, updated_at) VALUES (?, ?, 'Prueba', 1, ?, ?)").run(id, title, started, started);
  db.prepare("INSERT INTO video_versions (video_id, version, brief_json, status, progress, lease_until, created_at, updated_at) VALUES (?, 1, ?, 'render', 0.4, ?, ?, ?)")
    .run(id, JSON.stringify(brief), new Date(now + 2 * 3_600_000).toISOString(), started, new Date(now).toISOString());
}
