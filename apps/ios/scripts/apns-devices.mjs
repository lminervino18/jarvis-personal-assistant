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
