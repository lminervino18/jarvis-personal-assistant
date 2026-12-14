import { spawn } from "node:child_process";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:tls";

const repo = resolve(import.meta.dirname, "../../..");
const [certFile, keyFile, passwordFile] = process.argv.slice(2);
const HTTP_PORT = 8080;
const HTTPS_PORT = 8443;
const ORIGIN = `https://localhost:${HTTPS_PORT}`;
const TIMEZONE = "America/Argentina/Buenos_Aires";

if (!certFile || !keyFile || !passwordFile) {
  console.error("usage: node test-stack.mjs <cert.pem> <key.pem> <password-file>");
  process.exit(2);
}

/** Same scrypt parameters and format as `apps/server/src/auth/password.ts`. */
function passwordHash(password) {
  const params = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
  const salt = randomBytes(16);
  const key = scryptSync(password.normalize("NFKC"), salt, 32, params);
  return ["scrypt", params.N, params.r, params.p, salt.toString("base64"), key.toString("base64")].join("$");
}

const children = [];

function start(entry, env) {
  const child = spawn(process.execPath, [resolve(repo, "apps/server/dist", entry)], { env, stdio: ["ignore", "inherit", "inherit"] });
  child.once("exit", (code) => {
    console.error(`${entry} exited with ${code}`);
    process.exit(1);
  });
  children.push(child);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    for (const child of children) child.kill();
    process.exit(0);
  });
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 120; attempt++) {
    const ok = await fetch(`http://127.0.0.1:${HTTP_PORT}/healthz`).then((response) => response.ok).catch(() => false);
    if (ok) return;
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error("the server did not become healthy");
}

function at(dayOffset, hour, minute = 0) {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + dayOffset);
  day.setUTCHours(hour + 3, minute, 0, 0);
  return day.toISOString();
}

function seed(dataDir) {
  const db = new DatabaseSync(resolve(dataDir, "jarvis.db"));
  const now = new Date().toISOString();
  const event = db.prepare(
    `INSERT INTO calendar_events (id, title, start_utc, end_utc, timezone, location, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)`,
  );
  event.run(randomUUID(), "Reunión con el estudio", at(0, 15), at(0, 16), TIMEZONE, "Meet", now, now);
  event.run(randomUUID(), "Dentista", at(1, 10, 30), at(1, 11, 15), TIMEZONE, "Av. Siempreviva 742", now, now);
  event.run(randomUUID(), "Entrega del proyecto", at(3, 18), null, TIMEZONE, null, now, now);
  const reminder = db.prepare(
    `INSERT INTO reminders (id, text, due_utc, timezone, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'scheduled', ?, ?)`,
  );
  reminder.run(randomUUID(), "Pagar el alquiler", at(1, 9), TIMEZONE, now, now);
  reminder.run(randomUUID(), "Llamar a mamá", at(2, 19), TIMEZONE, now, now);
  db.close();
}

function startTls() {
  const options = { cert: readFileSync(certFile), key: readFileSync(keyFile) };
  return createServer(options, (socket) => {
    const upstream = connect(HTTP_PORT, "127.0.0.1");
    socket.pipe(upstream).pipe(socket);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
  }).listen(HTTPS_PORT, "127.0.0.1");
}

const dir = mkdtempSync(resolve(tmpdir(), "jarvis-ios-"));
const dataDir = resolve(dir, "data");
mkdirSync(resolve(dir, "home"));
mkdirSync(resolve(dir, "work"));
const password = randomBytes(18).toString("base64url");
writeFileSync(passwordFile, password, { mode: 0o600 });

const base = { PATH: process.env.PATH ?? "", HOME: resolve(dir, "home"), NODE_ENV: "test", DATA_DIR: dataDir, LOG_LEVEL: "warn", TIMEZONE };
start("main.js", {
  ...base,
  HOST: "127.0.0.1",
  PORT: String(HTTP_PORT),
  PUBLIC_ORIGIN: ORIGIN,
  ASSISTANT_DIR: resolve(repo, "assistant"),
  WEB_DIST_DIR: resolve(repo, "apps/web/dist"),
  OWNER_PASSWORD_HASH: passwordHash(password),
  RUNTIME: "scripted",
  STT_PROVIDER: "fixture",
  TTS_PROVIDER: "fixture",
  LOG_LEVEL: "info",
  WORK_DIR: resolve(dir, "work"),
});
await waitForHealth();
seed(dataDir);
start("worker.js", { ...base, WORKER_POLL_SECONDS: "1", WORKER_HEARTBEAT_FILE: resolve(dir, "worker-heartbeat") });
startTls();
console.warn(`JARVIS test stack ready at ${ORIGIN}`);
console.warn(`JARVIS test data in ${dataDir}`);
