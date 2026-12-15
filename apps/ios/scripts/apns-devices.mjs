import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

const [dataDir] = process.argv.slice(2);
if (!dataDir) throw new Error("usage: apns-devices.mjs <data dir>");
const db = new DatabaseSync(resolve(dataDir, "jarvis.db"), { readOnly: true });
const devices = db.prepare("SELECT environment, app_version FROM apns_devices").all();
console.warn(devices.length ? devices.map((row) => `APNs device: ${row.environment}, ${row.app_version}`).join("\n") : "APNs device: none registered");
const activities = db.prepare("SELECT kind, environment, ended_at FROM live_activities").all();
console.warn(
  activities.length
    ? activities.map((row) => `Live Activity: ${row.kind}, ${row.environment}, ${row.ended_at ? "ended" : "open"}`).join("\n")
    : "Live Activity: none registered",
);
const tokens = db.prepare("SELECT COUNT(*) AS n FROM devices WHERE scopes IS NOT NULL AND revoked_at IS NULL").get();
console.warn(`Share token: ${tokens.n ? "kept" : "none"}`);
const shared = db.prepare("SELECT media_type, size FROM transfers WHERE origin = 'phone'").all();
console.warn(shared.length ? shared.map((row) => `Shared from the phone: ${row.media_type}, ${row.size} bytes`).join("\n") : "Shared from the phone: nothing");
const scans = db.prepare("SELECT size FROM attachments WHERE media_type = 'application/pdf' AND name LIKE 'Escaneo %'").all();
console.warn(scans.length ? scans.map((row) => `Scanned paper: PDF, ${row.size} bytes`).join("\n") : "Scanned paper: nothing");
const calls = db.prepare("SELECT end_reason, utterances, turns FROM voice_calls ORDER BY started_at").all();
console.warn(calls.length ? calls.map((row) => `Call: ${row.end_reason}, ${row.utterances} utterances, ${row.turns} turns`).join("\n") : "Call: none");
