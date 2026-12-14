import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

const [dataDir] = process.argv.slice(2);
if (!dataDir) throw new Error("usage: apns-devices.mjs <data dir>");
const db = new DatabaseSync(resolve(dataDir, "jarvis.db"), { readOnly: true });
const rows = db.prepare("SELECT environment, app_version FROM apns_devices").all();
console.warn(rows.length ? rows.map((row) => `APNs device: ${row.environment}, ${row.app_version}`).join("\n") : "APNs device: none registered");
