import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fastifyRateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { registerExternalStudioRoutes } from "./external-routes.js";
import { StudioStore } from "./studio-store.js";

const KEY = "k".repeat(32);
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-external-"));
  dirs.push(dir);
  const db = openMigratedDatabase(join(dir, "jarvis.db"));
  const studio = new StudioStore(db);
  const attachments = new AttachmentStore(db, join(dir, "attachments"));
  const app = Fastify();
  await app.register(fastifyRateLimit, { global: false });
  registerExternalStudioRoutes(app, studio, attachments, KEY);
  const call = (method: "GET" | "POST", url: string, body?: unknown, key: string | null = KEY) =>
    app.inject({ method, url, ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}), ...(body === undefined ? {} : { payload: body as object }) });
  return { call, studio, attachments, db };
}

describe("external studio routes", () => {
  it("refuses a missing or wrong key", async () => {
    const { call } = await setup();
    expect((await call("POST", "/api/external/studio", { request: "un anuncio" }, null)).statusCode).toBe(401);
    expect((await call("GET", "/api/external/studio/6d1f2a0e-3b7c-4c1e-8a55-0f4f4f4f4f4f", undefined, "z".repeat(32))).statusCode).toBe(401);
  });

  it("queues a video without JARVIS's own brand, reports its state and caps what is open", async () => {
    const { call, studio } = await setup();
    expect((await call("POST", "/api/external/studio", { request: "anuncio con la app", apps: [{ name: "interna", url: "http://127.0.0.1:8080" }] })).statusCode).toBe(400);
    const created = await call("POST", "/api/external/studio", { request: "Anuncio vertical de 20 segundos para una pizzería", format: "vertical" });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    expect(studio.version(id)).toMatchObject({ status: "queued", request: { useBrand: false, reviewFirst: false } });
    expect((await call("GET", `/api/external/studio/${id}`)).json()).toMatchObject({ status: "queued" });
    expect((await call("GET", `/api/external/studio/${id}/video`)).statusCode).toBe(404);
    await call("POST", "/api/external/studio", { request: "segundo video" });
    await call("POST", "/api/external/studio", { request: "tercer video" });
    expect((await call("POST", "/api/external/studio", { request: "cuarto video" })).statusCode).toBe(429);
    expect((await call("POST", "/api/external/studio", { request: "x" })).statusCode).toBe(400);
  });

  it("serves only the videos it asked for, once they are ready", async () => {
    const { call, studio, attachments, db } = await setup();
    const { id } = (await call("POST", "/api/external/studio", { request: "anuncio de prueba" })).json() as { id: string };
    const saved = attachments.save({ name: "v.mp4", mediaType: "video/mp4", data: Buffer.from("mp4") }, new Date());
    db.prepare("UPDATE studio_versions SET status = 'ready', files_json = ? WHERE studio_id = ?").run(JSON.stringify({ full: saved?.id }), id);
    const file = await call("GET", `/api/external/studio/${id}/video`);
    expect([file.statusCode, file.headers["content-type"], file.body]).toEqual([200, "video/mp4", "mp4"]);
    const own = studio.create({ request: { request: "algo del dueño", reviewFirst: false, attachmentIds: [], useBrand: true }, review: false }, "Privado", "Lorenzo", new Date());
    db.prepare("UPDATE studio_versions SET status = 'ready', files_json = ? WHERE studio_id = ?").run(JSON.stringify({ full: saved?.id }), own.studioId);
    expect((await call("GET", `/api/external/studio/${own.studioId}`)).statusCode).toBe(404);
    expect((await call("GET", `/api/external/studio/${own.studioId}/video`)).statusCode).toBe(404);
    expect((await call("GET", "/api/external/studio/no-es-un-id/video")).statusCode).toBe(404);
  });

  it("does not start with a key too short to be used", async () => {
    const app = Fastify();
    const dir = mkdtempSync(join(tmpdir(), "jarvis-external-"));
    dirs.push(dir);
    const db = openMigratedDatabase(join(dir, "jarvis.db"));
    expect(() => registerExternalStudioRoutes(app, new StudioStore(db), new AttachmentStore(db, join(dir, "a")), "corta")).toThrow();
  });
});
