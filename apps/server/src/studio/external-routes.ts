import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { StudioRequest } from "@jarvis/contracts";
import { z } from "zod";
import { parsePublicUrl } from "../web/safe-fetch.js";
import { CatalogError, MAX_SAMPLE_CHARS, type VoiceCatalog } from "./voice-catalog.js";
import { IMAGE_TYPES, type AttachmentStore } from "../attachments/attachment-store.js";
import { EXTERNAL_SOURCE, type StudioStore, type StudioVersion } from "./studio-store.js";
import { PronunciationInput, type PronunciationStore } from "./pronunciations.js";
import { CATALOG, CATALOG_LICENSE } from "./music-catalog.js";
import { SongTaste, SongTastes } from "./song-tastes.js";
import { layerTexts } from "./layer-texts.js";
import { applyEdits, DIRECT_EDIT, EditError, PlanEdit, untouchedScenes } from "./edits.js";

const MAX_OPEN = 3;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const UPLOAD_BODY_LIMIT = 12 * 1024 * 1024;
export const UPLOAD_PREFIX = "ovante-";
export const UPLOAD_KEEP_DAYS = 14;
const SOURCE = EXTERNAL_SOURCE;
const OPEN = new Set(["queued", "planning", "draft", "voice", "render", "mix", "verify"]);
const Order = StudioRequest.pick({ request: true, format: true, durationSeconds: true, apps: true, voiceId: true, voiceProfile: true, client: true, attachmentIds: true, captions: true, music: true }).extend({ voice: z.enum(["natural", "none"]).optional() });
const Upload = z.object({ name: z.string().trim().min(1).max(120), mediaType: z.string().refine((type) => IMAGE_TYPES.has(type)), data: z.string().min(4) });
const Search = z.object({ q: z.string().max(80).optional(), gender: z.enum(["female", "male"]).optional(), language: z.string().regex(/^[a-z]{2,3}$/).optional(), accent: z.string().max(40).optional(), page: z.coerce.number().int().min(0).max(50).optional(), scope: z.enum(["cuenta", "biblioteca"]).default("biblioteca") });
const Sample = z.object({ voiceId: z.string().regex(/^[A-Za-z0-9]{10,40}$/), text: z.string().trim().min(2).max(MAX_SAMPLE_CHARS), publicOwnerId: z.string().regex(/^[A-Za-z0-9]{10,80}$/).optional() });
const Edits = z.object({ edits: z.array(PlanEdit).min(1).max(20) });
const Taste = z.object({ taste: SongTaste.nullable() });
const IdParams = z.object({ id: z.uuid() });
const Revision = z.object({ instruction: z.string().trim().min(3).max(3000).refine((text) => !text.startsWith(DIRECT_EDIT), "reserved"), keepScenes: z.array(z.string().max(40)).max(30).default([]) });

const digest = (value: string) => createHash("sha256").update(value).digest();

function authorized(request: FastifyRequest, key: string): boolean {
  const given = /^Bearer (.{16,200})$/.exec(request.headers.authorization ?? "")?.[1];
  return given !== undefined && timingSafeEqual(digest(given), digest(key));
}

function qualityOf({ qa }: StudioVersion) {
  return { passed: qa?.passed ?? false, ...(qa?.score !== undefined ? { score: qa.score } : {}), problems: qa?.checks.filter((check) => !check.ok).map((check) => ({ name: check.name, detail: check.detail, grave: check.grave ?? false })) ?? [] };
}

/** The studio's videos on request of another system of the owner (Ovante's Marketing), with its own key and no access to anything else. */
export function registerExternalStudioRoutes(app: FastifyInstance, studio: StudioStore, attachments: AttachmentStore, pronunciations: PronunciationStore, key: string, catalog?: VoiceCatalog, musicDir?: string): void {
  if (key.length < 16) throw new Error("OVANTE_VIDEO_KEY must have at least 16 characters");
  const limit = { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };

  app.post("/api/external/studio", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const order = Order.safeParse(request.body);
    if (!order.success) return reply.code(400).send({ error: "bad_request" });
    if (order.data.apps?.some((app) => !parsePublicUrl(app.url))) return reply.code(400).send({ error: "bad_app_url" });
    if (order.data.attachmentIds.some((id) => !attachments.get(id)?.name.startsWith(UPLOAD_PREFIX))) return reply.code(400).send({ error: "bad_attachment" });
    if (studio.list(200, true).filter((item) => item.ownerName === SOURCE && OPEN.has(item.status)).length >= MAX_OPEN) return reply.code(429).send({ error: "busy" });
    const full = StudioRequest.parse({ voice: "natural", ...order.data, useBrand: !order.data.client, reviewFirst: false });
    const version = studio.create({ request: full, review: false }, full.request.slice(0, 60), SOURCE, new Date());
    return reply.code(201).send({ id: version.studioId });
  });

  app.post("/api/external/studio/files", { ...limit, bodyLimit: UPLOAD_BODY_LIMIT }, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const upload = Upload.safeParse(request.body);
    if (!upload.success) return reply.code(400).send({ error: "bad_request" });
    const saved = attachments.save({ name: `${UPLOAD_PREFIX}${upload.data.name}`, mediaType: upload.data.mediaType, data: Buffer.from(upload.data.data, "base64") }, new Date(), MAX_IMAGE_BYTES);
    if (!saved) return reply.code(413).send({ error: "invalid_size" });
    return reply.code(201).send({ id: saved.id });
  });

  const refuse = (reply: { code(status: number): { send(body: unknown): unknown } }, error: unknown) => {
    if (!(error instanceof CatalogError)) throw error;
    return reply.code(error.code === "permission" ? 403 : error.code === "not_found" ? 422 : error.code === "limit" ? 429 : 502).send({ error: error.code, message: error.message });
  };

  if (catalog) {
    app.get("/api/external/voices", limit, async (request, reply) => {
      if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
      const query = Search.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: "bad_request" });
      try {
        const { scope, ...filters } = query.data;
        return scope === "cuenta" ? await catalog.mine() : await catalog.search(filters);
      } catch (error) {
        return refuse(reply, error);
      }
    });

    app.post("/api/external/voices/sample", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (request, reply) => {
      if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
      const sample = Sample.safeParse(request.body);
      if (!sample.success) return reply.code(400).send({ error: "bad_request" });
      try {
        const audio = await catalog.sample({ voiceId: sample.data.voiceId, text: sample.data.text, ...(sample.data.publicOwnerId ? { publicOwnerId: sample.data.publicOwnerId } : {}) });
        return reply.header("Content-Type", "audio/mpeg").header("Cache-Control", "private, max-age=86400").send(audio);
      } catch (error) {
        return refuse(reply, error);
      }
    });
  }

  const tastes = musicDir ? new SongTastes(musicDir) : undefined;
  const songs = () => {
    const liked = tastes?.all() ?? {};
    return CATALOG.map(({ id, title, author, kind, energy, bpm, seconds, tags, page }) => ({ id, title, author, kind, energy, bpm, seconds, tags, page, license: CATALOG_LICENSE, ...(liked[id] ? { taste: liked[id] } : {}) }));
  };

  app.get("/api/external/studio/music", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    return songs();
  });

  app.put("/api/external/studio/music/:song", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const song = CATALOG.find((track) => track.id === (request.params as { song: string }).song);
    const body = Taste.safeParse(request.body);
    if (!song || !tastes) return reply.code(404).send({ error: "not_found" });
    if (!body.success) return reply.code(400).send({ error: "bad_request" });
    tastes.set(song.id, body.data.taste ?? undefined);
    return songs();
  });

  app.get("/api/external/studio/music/:song", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const song = CATALOG.find((track) => track.id === (request.params as { song: string }).song);
    const file = song && musicDir ? join(musicDir, "catalog", song.id, "track.mp3") : undefined;
    if (!file || !existsSync(file)) return reply.code(404).send({ error: "not_found" });
    return reply.header("Content-Type", "audio/mpeg").header("Cache-Control", "private, max-age=86400").send(readFileSync(file));
  });

  app.get("/api/external/pronunciations", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    return pronunciations.list();
  });

  app.put("/api/external/pronunciations", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const input = PronunciationInput.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: "bad_request", message: "Escribí una sola palabra y cómo se dice, sin corchetes." });
    pronunciations.save(input.data, new Date());
    return pronunciations.list();
  });

  app.delete("/api/external/pronunciations", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const input = PronunciationInput.pick({ client: true, word: true }).safeParse(request.query);
    if (!input.success) return reply.code(400).send({ error: "bad_request" });
    pronunciations.remove(input.data.client, input.data.word);
    return pronunciations.list();
  });

  app.post("/api/external/studio/:id/approve", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const ready = params.success && studio.get(params.data.id)?.ownerName === SOURCE ? studio.latestReady(params.data.id) : undefined;
    if (!ready) return reply.code(404).send({ error: "not_found" });
    studio.release(ready.studioId, ready.version, new Date());
    return { id: ready.studioId, version: ready.version };
  });

  app.get("/api/external/studio/:id", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const version = params.success && studio.get(params.data.id)?.ownerName === SOURCE ? studio.version(params.data.id) : undefined;
    if (!params.success || !version) return reply.code(404).send({ error: "not_found" });
    const ready = studio.latestReady(params.data.id);
    return { status: version.held ? "review" : version.status, stage: version.stage, progress: version.progress, ...(version.error ? { error: version.error } : {}), ...(ready ? { title: ready.plan?.title ?? studio.get(params.data.id)?.title, durationMs: ready.durationMs, quality: qualityOf(ready) } : {}) };
  });

  app.get("/api/external/studio/:id/plan", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const ready = params.success && studio.get(params.data.id)?.ownerName === SOURCE ? studio.latestReady(params.data.id) : undefined;
    if (!ready?.plan) return reply.code(404).send({ error: "not_found" });
    let startMs = 0;
    const scenes = ready.plan.scenes.map((scene) => {
      const at = startMs;
      startMs += scene.durationMs;
      return { id: scene.id, name: scene.name, startMs: at, durationMs: scene.durationMs, narration: scene.narration?.text, texts: scene.layers.flatMap((item) => layerTexts(item).map(({ layer, text }) => ({ layer, text }))) };
    });
    return { version: ready.version, title: ready.plan.title, format: ready.plan.format, notes: ready.notes, voice: ready.plan.audio.voice, profile: ready.plan.audio.profile, quality: qualityOf(ready), scenes, music: ready.plan.audio.music, captions: ready.plan.captions };
  });

  app.post("/api/external/studio/:id/edit", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const body = Edits.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "bad_request" });
    if (studio.get(params.data.id)?.ownerName !== SOURCE) return reply.code(404).send({ error: "not_found" });
    const parent = studio.latestReady(params.data.id);
    if (!parent?.plan) return reply.code(409).send({ error: "not_ready" });
    if (studio.list(200, true).filter((item) => item.ownerName === SOURCE && item.id !== params.data.id && OPEN.has(item.status)).length >= MAX_OPEN) return reply.code(429).send({ error: "busy" });
    try {
      const edited = applyEdits(parent.plan, body.data.edits, (id) => Boolean(attachments.get(id)));
      const next = studio.revise(params.data.id, { request: { ...parent.request, ...(edited.voiceId ? { voiceId: edited.voiceId } : {}), reviewFirst: false }, plan: edited.plan, review: false, instruction: `${DIRECT_EDIT}: ${edited.summary.join("; ")}`.slice(0, 1000), parentVersion: parent.version, keep: untouchedScenes(parent.plan, edited) }, new Date());
      return next ? reply.code(201).send({ id: params.data.id, version: next.version, changes: edited.summary, warnings: edited.warnings }) : reply.code(404).send({ error: "not_found" });
    } catch (error) {
      if (error instanceof EditError) return reply.code(422).send({ error: "bad_edit", message: error.message });
      throw error;
    }
  });

  app.post("/api/external/studio/:id/revise", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const body = Revision.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "bad_request" });
    if (studio.get(params.data.id)?.ownerName !== SOURCE) return reply.code(404).send({ error: "not_found" });
    const current = studio.version(params.data.id);
    const parent = studio.latestReady(params.data.id) ?? current;
    if (!parent?.plan) return reply.code(409).send({ error: "not_ready" });
    if (body.data.keepScenes.some((id) => !parent.plan?.scenes.some((scene) => scene.id === id))) return reply.code(400).send({ error: "bad_scene" });
    if (studio.list(200, true).filter((item) => item.ownerName === SOURCE && item.id !== params.data.id && OPEN.has(item.status)).length >= MAX_OPEN) return reply.code(429).send({ error: "busy" });
    const change = `\n\nCambio pedido sobre la versión ${parent.version}: ${body.data.instruction}`;
    const brief = `${parent.request.request.slice(0, 4000 - change.length)}${change}`;
    const next = studio.revise(params.data.id, { request: { ...parent.request, request: brief, reviewFirst: false }, review: false, instruction: body.data.instruction, parentVersion: parent.version, keep: body.data.keepScenes }, new Date());
    return next ? reply.code(201).send({ id: params.data.id, version: next.version }) : reply.code(404).send({ error: "not_found" });
  });

  app.get("/api/external/studio/:id/video", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const fileId = params.success && studio.get(params.data.id)?.ownerName === SOURCE ? studio.latestReady(params.data.id)?.files.full : undefined;
    const stored = fileId ? attachments.read(fileId) : undefined;
    if (!stored) return reply.code(404).send({ error: "not_found" });
    return reply.header("Content-Type", "video/mp4").header("Cache-Control", "no-store").send(stored.data);
  });
}
