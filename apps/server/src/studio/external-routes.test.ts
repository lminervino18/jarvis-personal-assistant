import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fastifyRateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { EXTERNAL_BEARER_ROUTES } from "../app.js";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { StudioPlan } from "@jarvis/contracts";
import { registerExternalStudioRoutes } from "./external-routes.js";
import { PronunciationStore } from "./pronunciations.js";
import { PROVISIONAL_STYLE } from "./plan.js";
import { StudioStore } from "./studio-store.js";
import { VoiceCatalog } from "./voice-catalog.js";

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
  registerExternalStudioRoutes(app, studio, attachments, new PronunciationStore(db), KEY, undefined, join(dir, "music"));
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, body?: unknown, key: string | null = KEY) =>
    app.inject({ method, url, ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}), ...(body === undefined ? {} : { payload: body as object }) });
  return { call, studio, attachments, db };
}

describe("external studio routes", () => {
  it("has every route that changes something let through by JARVIS's origin guard", () => {
    const app = Fastify();
    const urls: string[] = [];
    app.addHook("onRoute", ({ method, url }) => void (["GET", "HEAD"].includes(String(method)) || urls.push(url)));
    registerExternalStudioRoutes(app, {} as never, {} as never, {} as never, KEY, { sample: async () => Buffer.from("") } as never);
    expect(urls.length).toBeGreaterThan(5);
    expect(urls.filter((url) => !EXTERNAL_BEARER_ROUTES.test(url.replace(":id", "6d1f2a0e-3b7c-4c1e-8a55-0f4f4f4f4f4f")))).toEqual([]);
  });

  it("refuses a missing or wrong key", async () => {
    const { call } = await setup();
    expect((await call("POST", "/api/external/studio", { request: "un anuncio" }, null)).statusCode).toBe(401);
    expect((await call("GET", "/api/external/studio/6d1f2a0e-3b7c-4c1e-8a55-0f4f4f4f4f4f", undefined, "z".repeat(32))).statusCode).toBe(401);
  });

  it("keeps the songs people like and the ones they do not want", async () => {
    const { call } = await setup();
    const [first, second] = (await call("GET", "/api/external/studio/music")).json() as { id: string }[];
    await call("PUT", `/api/external/studio/music/${first!.id}`, { taste: "favorite" });
    const marked = (await call("PUT", `/api/external/studio/music/${second!.id}`, { taste: "hidden" })).json() as { taste?: string }[];
    expect(marked.slice(0, 3).map((song) => song.taste)).toEqual(["favorite", "hidden", undefined]);
    expect(((await call("PUT", `/api/external/studio/music/${first!.id}`, { taste: null })).json() as { taste?: string }[])[0]!.taste).toBeUndefined();
    expect((await call("PUT", "/api/external/studio/music/otra", { taste: "hidden" })).statusCode).toBe(404);
    expect((await call("PUT", `/api/external/studio/music/${first!.id}`, { taste: "x" })).statusCode).toBe(400);
  });

  it("queues a video without JARVIS's own brand, reports its state and caps what is open", async () => {
    const { call, studio } = await setup();
    expect((await call("POST", "/api/external/studio", { request: "anuncio con la app", apps: [{ name: "interna", url: "http://127.0.0.1:8080" }] })).statusCode).toBe(400);
    const created = await call("POST", "/api/external/studio", { request: "Anuncio vertical de 20 segundos para una pizzería", format: "vertical" });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    expect(studio.version(id)).toMatchObject({ status: "queued", request: { useBrand: true, reviewFirst: false } });
    expect((await call("GET", `/api/external/studio/${id}`)).json()).toMatchObject({ status: "queued" });
    expect((await call("GET", `/api/external/studio/${id}/video`)).statusCode).toBe(404);
    await call("POST", "/api/external/studio", { request: "segundo video" });
    await call("POST", "/api/external/studio", { request: "tercer video" });
    expect((await call("POST", "/api/external/studio", { request: "cuarto video" })).statusCode).toBe(429);
    expect((await call("POST", "/api/external/studio", { request: "x" })).statusCode).toBe(400);
  });

  it("takes the photos and logos of an order and lets the order use only those", async () => {
    const { call, attachments, studio } = await setup();
    const png = Buffer.from("png-bytes").toString("base64");
    expect((await call("POST", "/api/external/studio/files", { name: "logo.png", mediaType: "image/png", data: png }, null)).statusCode).toBe(401);
    expect((await call("POST", "/api/external/studio/files", { name: "x.exe", mediaType: "application/x-msdownload", data: png })).statusCode).toBe(400);
    const uploaded = await call("POST", "/api/external/studio/files", { name: "logo.png", mediaType: "image/png", data: png });
    expect(uploaded.statusCode).toBe(201);
    const { id: logo } = uploaded.json() as { id: string };
    expect(attachments.get(logo)).toMatchObject({ name: "ovante-logo.png", mediaType: "image/png" });
    const created = await call("POST", "/api/external/studio", { request: "Anuncio con el logo y la foto del equipo", attachmentIds: [logo] });
    expect(created.statusCode).toBe(201);
    expect(studio.version((created.json() as { id: string }).id)?.request.attachmentIds).toEqual([logo]);
    const own = attachments.save({ name: "foto-personal.jpg", mediaType: "image/jpeg", data: Buffer.from("jpg") }, new Date());
    expect((await call("POST", "/api/external/studio", { request: "Anuncio con una foto que no es de Ovante", attachmentIds: [own?.id] })).statusCode).toBe(400);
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

  it("keeps Ovante's videos out of JARVIS's own list", async () => {
    const { call, studio } = await setup();
    const { id } = (await call("POST", "/api/external/studio", { request: "video del estudio" })).json() as { id: string };
    expect(studio.list(10).map((item) => item.id)).not.toContain(id);
    expect(studio.list(10, true).map((item) => item.id)).toContain(id);
  });

  it("does not start with a key too short to be used", async () => {
    const app = Fastify();
    const dir = mkdtempSync(join(tmpdir(), "jarvis-external-"));
    dirs.push(dir);
    const db = openMigratedDatabase(join(dir, "jarvis.db"));
    expect(() => registerExternalStudioRoutes(app, new StudioStore(db), new AttachmentStore(db, join(dir, "a")), new PronunciationStore(db), "corta")).toThrow();
  });

  it("lists voices and makes samples only with the key, and never lets a video use JARVIS's effect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-external-"));
    dirs.push(dir);
    const db = openMigratedDatabase(join(dir, "jarvis.db"));
    const studio = new StudioStore(db);
    const fake = (async (url: string) => (url.includes("/shared-voices") ? new Response(JSON.stringify({ voices: [{ voice_id: "voz1234567", name: "Lucía", gender: "female" }] })) : new Response(Buffer.from("mp3")))) as unknown as typeof fetch;
    const app = Fastify();
    await app.register(fastifyRateLimit, { global: false });
    registerExternalStudioRoutes(app, studio, new AttachmentStore(db, join(dir, "a")), new PronunciationStore(db), KEY, new VoiceCatalog({ apiKey: KEY, model: "m", languageCode: "es" }, join(dir, "samples"), fake));
    const headers = { authorization: `Bearer ${KEY}` };
    expect((await app.inject({ method: "GET", url: "/api/external/voices?gender=female" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/external/voices?gender=female", headers })).json()).toMatchObject([{ id: "voz1234567", name: "Lucía" }]);
    const sample = await app.inject({ method: "POST", url: "/api/external/voices/sample", headers, payload: { voiceId: "voz1234567", text: "Hola, probando una voz" } });
    expect([sample.statusCode, sample.headers["content-type"], sample.body]).toEqual([200, "audio/mpeg", "mp3"]);
    expect((await app.inject({ method: "POST", url: "/api/external/voices/sample", headers, payload: { voiceId: "../etc", text: "Hola, probando" } })).statusCode).toBe(400);
    const created = await app.inject({ method: "POST", url: "/api/external/studio", headers, payload: { request: "anuncio con otra voz", voice: "natural", voiceId: "voz1234567" } });
    const { id } = created.json() as { id: string };
    expect(studio.version(id)?.request).toMatchObject({ voice: "natural", voiceId: "voz1234567" });
    expect((await app.inject({ method: "POST", url: "/api/external/studio", headers, payload: { request: "anuncio robótico", voice: "jarvis" } })).statusCode).toBe(400);
  });

  it("holds a video with a grave problem until somebody approves it", async () => {
    const { call, studio } = await setup();
    const { id } = (await call("POST", "/api/external/studio", { request: "reel de prueba" })).json() as { id: string };
    studio.claimNext(new Date(), 600_000);
    const check = { name: "dirección de arte", ok: false, grave: true, detail: "60 puntos de 100" };
    studio.finish(id, 1, { files: {}, qa: { passed: false, checks: [check], score: 60 }, usage: { engine: "x", costUsd: 0 }, durationMs: 5000 }, new Date());
    expect((await call("GET", `/api/external/studio/${id}`)).json()).toMatchObject({ status: "review", quality: { passed: false, score: 60, problems: [{ grave: true }] } });
    expect((await call("POST", `/api/external/studio/${id}/approve`)).statusCode).toBe(200);
    expect((await call("GET", `/api/external/studio/${id}`)).json()).toMatchObject({ status: "ready" });
  });

  it("does not dress a client's video in Ovante's brand", async () => {
    const { call, studio } = await setup();
    const order = async (extra: object) => ((await call("POST", "/api/external/studio", { request: "reel de prueba", ...extra })).json() as { id: string }).id;
    expect(studio.version(await order({}))?.request.useBrand).toBe(true);
    expect(studio.version(await order({ client: "Aula Abierta" }))?.request).toMatchObject({ useBrand: false, client: "Aula Abierta" });
  });

  it("keeps the pronunciations of everyone and of each client", async () => {
    const { call, db } = await setup();
    await call("PUT", "/api/external/pronunciations", { word: "Web", say: "ueb" });
    await call("PUT", "/api/external/pronunciations", { client: "Pizzería Luna", word: "web", say: "güeb" });
    expect((await call("PUT", "/api/external/pronunciations", { word: "dos palabras", say: "x" })).statusCode).toBe(400);
    expect((await call("PUT", "/api/external/pronunciations", { word: "web", say: "[shouting]" })).statusCode).toBe(400);
    const rules = new PronunciationStore(db);
    expect([rules.rulesFor(), rules.rulesFor("pizzería luna")]).toEqual([[{ word: "web", say: "ueb" }], [{ word: "web", say: "güeb" }]]);
    expect((await call("DELETE", "/api/external/pronunciations?word=web")).json()).toHaveLength(1);
  });

  it("shows the parts of a finished video and edits one of them as a new version", async () => {
    const { call, studio, db } = await setup();
    const { id } = (await call("POST", "/api/external/studio", { request: "reel de prueba" })).json() as { id: string };
    const plan = StudioPlan.parse({
      title: "Reel",
      format: "vertical",
      style: PROVISIONAL_STYLE,
      audio: { voice: "natural" },
      scenes: [
        { id: "uno", name: "Uno", durationMs: 2000, layers: [{ id: "t", type: "text", text: "Hola", size: 10 }], narration: { text: "Hola a todos" } },
        { id: "dos", name: "Dos", durationMs: 3000, layers: [{ id: "t", type: "text", text: "Chau", size: 10 }] },
      ],
    });
    expect((await call("POST", `/api/external/studio/${id}/edit`, { edits: [{ type: "text", scene: "dos", layer: "t", text: "Nos vemos" }] })).statusCode).toBe(409);
    db.prepare("UPDATE studio_versions SET status = 'ready', plan_json = ? WHERE studio_id = ?").run(JSON.stringify(plan), id);
    const shown = (await call("GET", `/api/external/studio/${id}/plan`)).json() as { scenes: { id: string; startMs: number; texts: { layer: string; text: string }[] }[] };
    expect(shown.scenes.map((scene) => [scene.id, scene.startMs, scene.texts[0]!.text])).toEqual([["uno", 0, "Hola"], ["dos", 2000, "Chau"]]);
    expect((await call("POST", `/api/external/studio/${id}/edit`, { edits: [{ type: "text", scene: "dos", layer: "nada", text: "Nos vemos" }] })).statusCode).toBe(422);
    expect((await call("POST", `/api/external/studio/${id}/edit`, { edits: [] })).statusCode).toBe(400);
    expect((await call("POST", `/api/external/studio/${id}/revise`, { instruction: "Edición directa: cualquier cosa" })).statusCode).toBe(400);
    const edited = await call("POST", `/api/external/studio/${id}/edit`, { edits: [{ type: "text", scene: "dos", layer: "t", text: "Nos vemos" }] });
    expect(edited.statusCode).toBe(201);
    expect(edited.json()).toMatchObject({ version: 2, changes: ["texto de «dos»: «Chau» → «Nos vemos»"] });
    const next = studio.version(id, 2)!;
    expect(next).toMatchObject({ status: "queued", parentVersion: 1, keep: ["uno"] });
    expect(next.instruction).toMatch(/^Edición directa/);
    expect(next.plan?.scenes[1]?.layers[0]).toMatchObject({ text: "Nos vemos" });
  });
});
