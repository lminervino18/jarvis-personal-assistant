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
} else {
  const rows = db.prepare("SELECT kind, state, result, error FROM phone_actions ORDER BY created_at").all();
  console.log(rows.length ? rows.map((row) => `Phone action: ${row.kind}, ${row.state}${row.error ? `, ${row.error}` : ""}${row.result ? `, ${row.result}` : ""}`).join("\n") : "Phone action: none");
}
