import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { strToU8, zipSync } from "fflate";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { bearerToken } from "../devices/device-gateway.js";
import type { DeviceScope, DeviceStore } from "../devices/device-store.js";
import { AgentInput, nextStep, type Complete } from "./browser-agent.js";
import { MAX_PART_BYTES, MeetingInput, Segment, type MeetingStore } from "./meeting-store.js";
import { QuickSessions } from "./quick-sessions.js";
import { transcribeAudioFile, type AudioFileTranscriber } from "../voice/audio-file-transcription.js";
import { externalGuidePage, INSTALL_TABS, installPage, installScript, meetingPage, meetingsPage, type InstallTab } from "./extension-pages.js";

export const EXTENSIONS = {
  jarvis: { device: "Chrome (JARVIS)", scope: "browser", file: "jarvis-extension.zip" },
  reuniones: { device: "Chrome (reuniones)", scope: "meetings", file: "grabador-de-reuniones.zip" },
} as const;
const LEGACY_DEVICE_NAME = "Chrome (extensión)";
const KeyBody = z.object({ kind: z.enum(["jarvis", "reuniones"]) });
const ZipParams = z.object({ kind: z.enum(["jarvis", "reuniones"]) });
const RATE = { max: 120, timeWindow: "1 minute" };
const MODEL_TIMEOUT_MS = 90_000;
const OWN_VOICE_PAUSE_MS = 5 * 60_000;
const IdParams = z.object({ id: z.uuid() });
const PartQuery = z.object({ part: z.coerce.number().int().min(0).max(999_999) });
const SegmentsBody = z.object({ segments: z.array(Segment).min(1).max(500) });
const SpeakBody = z.object({ text: z.string().trim().min(1).max(700) });
const MAX_VOICE_BYTES = 5 * 1024 * 1024;
const CompleteBody = z.object({ parts: z.number().int().min(0).max(100_000) });

export interface ExtensionRoutesDeps {
  devices: DeviceStore;
  meetings: MeetingStore;
  ownerName: string;
  publicOrigin: string;
  extensionDir?: string;
  complete?: Complete;
  stt?: () => AudioFileTranscriber | undefined;
  speaker?: () => { make(text: string): Promise<{ data: Buffer }> } | undefined;
  /** The voice of calls (Piper), used when JARVIS's own voice has no credits. */
  fallbackVoice?: (text: string) => Promise<Buffer>;
  sessions?: QuickSessions;
  now?(): Date;
  newId?(): string;
}

function filesUnder(dir: string): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (!/\.test\.js$/.test(entry.name) && !(folder === dir && entry.name === "package.json")) files[relative(dir, path).split("\\").join("/")] = readFileSync(path);
    }
  };
  walk(dir);
  return files;
}

function sendVideo(request: FastifyRequest, reply: FastifyReply, path: string): FastifyReply {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return reply.code(404).send({ error: "not_found" });
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
  reply.header("Content-Type", "video/webm").header("Accept-Ranges", "bytes").header("Cache-Control", "private, no-store");
  if (!range) return reply.header("Content-Length", size).send(createReadStream(path));
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (!(start <= end) || start >= size) return reply.code(416).header("Content-Range", `bytes */${size}`).send();
  return reply
    .code(206)
    .header("Content-Range", `bytes ${start}-${end}/${size}`)
    .header("Content-Length", end - start + 1)
    .send(createReadStream(path, { start, end }));
}

export function registerExtensionRoutes(app: FastifyInstance, helpers: RouteHelpers, deps: ExtensionRoutesDeps): void {
  const now = () => deps.now?.() ?? new Date();
  const sessions = deps.sessions ?? new QuickSessions();
  let ownVoiceDownUntil = 0;
  const newId = () => deps.newId?.() ?? randomUUID();
  const scoped = (request: FastifyRequest, scope: DeviceScope) => deps.devices.authorize(bearerToken(request), scope, now());
  const browser = (request: FastifyRequest) => scoped(request, "browser");
  const meetingKey = (request: FastifyRequest) => scoped(request, "meetings");
  const owner = (request: FastifyRequest, reply: FastifyReply): boolean => {
    if (helpers.requireOwner(request)) return true;
    void reply.code(401).send({ error: "unauthorized" });
    return false;
  };
  const ownerPage = (request: FastifyRequest, reply: FastifyReply): boolean => {
    if (helpers.requireOwner(request)) return true;
    void reply.redirect("/");
    return false;
  };

  app.addContentTypeParser(/^audio\//, { parseAs: "buffer", bodyLimit: MAX_VOICE_BYTES }, (_request, body, done) => done(null, body));
  app.addContentTypeParser(/^video\/webm/, { parseAs: "buffer", bodyLimit: MAX_PART_BYTES }, (_request, body, done) => done(null, body));

  app.post("/api/extension/key", { config: { rateLimit: RATE } }, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const body = KeyBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "bad_request" });
    const extension = EXTENSIONS[body.data.kind];
    deps.devices.revokeNamed(extension.device, now());
    if (body.data.kind === "jarvis") deps.devices.revokeNamed(LEGACY_DEVICE_NAME, now());
    const { token } = deps.devices.create(extension.device, now(), [extension.scope]);
    return reply.code(201).send({ token });
  });

  app.get("/api/extension/ping", { config: { rateLimit: RATE } }, async (request, reply) => {
    const assistant = Boolean(browser(request));
    if (!assistant && !meetingKey(request)) return reply.code(401).send({ error: "unauthorized" });
    return { kind: "jarvis", name: deps.ownerName, assistant: assistant && Boolean(deps.complete) };
  });

  app.post("/api/extension/meetings", { config: { rateLimit: RATE } }, async (request, reply) => {
    if (!meetingKey(request)) return reply.code(401).send({ error: "unauthorized" });
    const body = MeetingInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "bad_request" });
    const { meeting, created } = deps.meetings.create(body.data, newId, now());
    return reply.code(created ? 201 : 200).send({ id: meeting.id });
  });

  app.post("/api/extension/meetings/:id/segments", { bodyLimit: 1024 * 1024, config: { rateLimit: RATE } }, async (request, reply) => {
    if (!meetingKey(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const body = SegmentsBody.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "bad_request" });
    const count = deps.meetings.addSegments(params.data.id, body.data.segments);
    return count === undefined ? reply.code(404).send({ error: "not_found" }) : { count };
  });

  app.put("/api/extension/meetings/:id/video", { bodyLimit: MAX_PART_BYTES, config: { rateLimit: RATE } }, async (request, reply) => {
    if (!meetingKey(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const query = PartQuery.safeParse(request.query);
    if (!params.success || !query.success || !Buffer.isBuffer(request.body) || request.body.length === 0) return reply.code(400).send({ error: "bad_request" });
    if (!deps.meetings.get(params.data.id)) return reply.code(404).send({ error: "not_found" });
    return deps.meetings.putPart(params.data.id, query.data.part, request.body) === "no_video" ? reply.code(409).send({ error: "no_video" }) : { stored: true };
  });

  app.post("/api/extension/meetings/:id/complete", { config: { rateLimit: RATE } }, async (request, reply) => {
    if (!meetingKey(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const body = CompleteBody.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "bad_request" });
    const result = await deps.meetings.complete(params.data.id, body.data.parts, now());
    if (!result) return reply.code(404).send({ error: "not_found" });
    if ("missing" in result) return reply.code(409).send({ error: "missing_parts", missing: result.missing });
    return { id: result.done.id, url: `${deps.publicOrigin}/extension/reuniones/${result.done.id}`, videoExpiresAt: result.done.videoExpiresAt };
  });

  app.post("/api/extension/agent", { bodyLimit: 8 * 1024 * 1024, config: { rateLimit: { max: 90, timeWindow: "1 minute" } } }, async (request, reply) => {
    if (!browser(request)) return reply.code(401).send({ error: "unauthorized" });
    if (!deps.complete) return reply.code(503).send({ error: "assistant_off" });
    const body = AgentInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "bad_request" });
    let failure: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const step = await nextStep(deps.complete, body.data, sessions.recall(body.data.session), AbortSignal.timeout(MODEL_TIMEOUT_MS));
        if (body.data.session && step.action.type === "done" && step.say) sessions.remember(body.data.session, body.data.goal, step.say);
        return step;
      } catch (error) {
        failure = error;
        if (reply.raw.destroyed) break;
      }
    }
    request.log.warn({ err: String(failure).slice(0, 200) }, "extension agent step failed");
    return reply.code(502).send({ error: "model_failed" });
  });

  app.post("/api/extension/transcribe", { bodyLimit: MAX_VOICE_BYTES, config: { rateLimit: { max: 40, timeWindow: "1 minute" } } }, async (request, reply) => {
    if (!browser(request)) return reply.code(401).send({ error: "unauthorized" });
    const stt = deps.stt?.();
    if (!stt) return reply.code(503).send({ error: "voice_off" });
    if (!Buffer.isBuffer(request.body)) return reply.code(400).send({ error: "bad_request" });
    const result = await transcribeAudioFile(stt, { data: request.body, mediaType: request.headers["content-type"] ?? "" }, AbortSignal.timeout(MODEL_TIMEOUT_MS));
    if (!result.ok) return reply.code(result.error === "unsupported_type" || result.error === "empty_file" ? 400 : 502).send({ error: result.error });
    return { text: result.text.trim() };
  });

  app.post("/api/extension/speak", { config: { rateLimit: { max: 40, timeWindow: "1 minute" } } }, async (request, reply) => {
    if (!browser(request)) return reply.code(401).send({ error: "unauthorized" });
    const speaker = deps.speaker?.();
    if (!speaker && !deps.fallbackVoice) return reply.code(503).send({ error: "voice_off" });
    const body = SpeakBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "bad_request" });
    if (speaker && now().getTime() >= ownVoiceDownUntil) {
      try {
        const note = await speaker.make(body.data.text);
        return reply.type("audio/ogg").header("Cache-Control", "no-store").send(note.data);
      } catch (error) {
        request.log.warn({ err: String(error).slice(0, 200) }, "extension voice failed");
        if (deps.fallbackVoice) ownVoiceDownUntil = now().getTime() + OWN_VOICE_PAUSE_MS;
      }
    }
    if (!deps.fallbackVoice) return reply.code(502).send({ error: "voice_failed" });
    try {
      return reply.type("audio/wav").header("Cache-Control", "no-store").send(await deps.fallbackVoice(body.data.text));
    } catch (error) {
      request.log.warn({ err: String(error).slice(0, 200) }, "extension fallback voice failed");
      return reply.code(502).send({ error: "voice_failed" });
    }
  });

  app.get("/extension", async (request, reply) => {
    if (!ownerPage(request, reply)) return reply;
    const asked = (request.query as { tab?: string }).tab;
    const tab: InstallTab = INSTALL_TABS.find((item) => item.id === asked)?.id ?? "jarvis";
    return reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(installPage(deps.publicOrigin, Boolean(deps.extensionDir), tab));
  });

  app.get("/extension/page.js", async (_request, reply) => reply.type("text/javascript; charset=utf-8").header("Cache-Control", "no-cache").send(installScript()));

  app.get("/extension/guia", async (request, reply) => {
    if (!ownerPage(request, reply)) return reply;
    return reply.redirect("/extension?tab=jarvis");
  });

  app.get("/extension/guia/grabador", { config: { rateLimit: RATE } }, async (_request, reply) =>
    reply.type("text/html; charset=utf-8").header("Cache-Control", "no-cache").send(externalGuidePage(Boolean(deps.extensionDir))),
  );

  app.get("/extension/version/:kind", { config: { rateLimit: RATE } }, async (request, reply) => {
    const params = ZipParams.safeParse(request.params);
    const manifest = params.success && deps.extensionDir ? join(deps.extensionDir, params.data.kind, "manifest.json") : undefined;
    if (!params.success || !manifest || !existsSync(manifest)) return reply.code(404).send({ error: "not_found" });
    const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
    const guide = params.data.kind === "reuniones" ? "/extension/guia/grabador" : "/extension?tab=jarvis";
    return reply
      .header("Access-Control-Allow-Origin", "*")
      .header("Cache-Control", "no-cache")
      .send({ version, zip: `${deps.publicOrigin}/extension/zip/${params.data.kind}`, guide: `${deps.publicOrigin}${guide}` });
  });

  const zips = new Map<string, Buffer>();
  const zipOf = (kind: string, folder: string): Buffer => {
    const cached = zips.get(kind);
    if (cached) return cached;
    const built = Buffer.from(zipSync({ ...filesUnder(folder), "update.json": strToU8(JSON.stringify({ origin: deps.publicOrigin })) }));
    zips.set(kind, built);
    return built;
  };
  app.get("/extension/zip/:kind", { config: { rateLimit: RATE } }, async (request, reply) => {
    const params = ZipParams.safeParse(request.params);
    if (!(params.success && params.data.kind === "reuniones") && !ownerPage(request, reply)) return reply;
    const folder = params.success && deps.extensionDir ? join(deps.extensionDir, params.data.kind) : undefined;
    if (!params.success || !folder || !existsSync(folder)) return reply.code(404).send({ error: "not_found" });
    return reply
      .type("application/zip")
      .header("Content-Disposition", `attachment; filename="${EXTENSIONS[params.data.kind].file}"`)
      .header("Cache-Control", "no-store")
      .send(zipOf(params.data.kind, folder));
  });

  app.get("/extension/reuniones", async (request, reply) => {
    if (!ownerPage(request, reply)) return reply;
    return reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(meetingsPage(deps.meetings.list()));
  });

  app.get("/extension/reuniones/:id", async (request, reply) => {
    if (!ownerPage(request, reply)) return reply;
    const params = IdParams.safeParse(request.params);
    const meeting = params.success ? deps.meetings.get(params.data.id) : undefined;
    if (!meeting) return reply.code(404).type("text/html; charset=utf-8").send(meetingsPage([]));
    return reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(meetingPage(meeting, deps.meetings.segments(meeting.id), deps.meetings.videoPath(meeting.id) !== undefined));
  });

  app.get("/extension/reuniones/:id/video", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const path = params.success ? deps.meetings.videoPath(params.data.id) : undefined;
    return path ? sendVideo(request, reply, path) : reply.code(404).send({ error: "not_found" });
  });

  app.delete("/api/extension/meetings/:id", { config: { rateLimit: RATE } }, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const params = IdParams.safeParse(request.params);
    return params.success && deps.meetings.remove(params.data.id) ? { removed: true } : reply.code(404).send({ error: "not_found" });
  });
}
