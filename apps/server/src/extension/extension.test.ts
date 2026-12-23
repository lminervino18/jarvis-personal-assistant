import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import type { AudioFileTranscriber } from "../voice/audio-file-transcription.js";
import { openMigratedDatabase } from "../db/database.js";
import { DeviceStore } from "../devices/device-store.js";
import { guardStep, parseStep, type Complete } from "./browser-agent.js";
import { registerExtensionRoutes } from "./extension-routes.js";
import { MeetingStore, VIDEO_TTL_MS } from "./meeting-store.js";

const OWNER = { cookie: "session=owner" };
const NOW = new Date("2026-12-19T20:00:00Z");
const CLIENT_ID = "6f1f0a7e-3f1d-4b1a-9d5e-0a1b2c3d4e5f";
const MEETING = { clientId: CLIENT_ID, title: "Cliente nuevo", code: "abc-defg-hij", startedAt: "2026-12-19T19:00:00Z", endedAt: "2026-12-19T19:30:00Z", hasVideo: true };
const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(complete?: Complete, voice: { stt?: AudioFileTranscriber; speaker?: { make(text: string): Promise<{ data: Buffer }> }; fallback?: (text: string) => Promise<Buffer> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-extension-"));
  const extensionDir = join(dir, "extensions");
  for (const kind of ["jarvis", "reuniones"]) {
    mkdirSync(join(extensionDir, kind, "lib"), { recursive: true });
    writeFileSync(join(extensionDir, kind, "manifest.json"), `{"kind":"${kind}","version":"0.2.0"}`);
    writeFileSync(join(extensionDir, kind, "package.json"), "{}");
    writeFileSync(join(extensionDir, kind, "lib", "a.js"), "export {}");
    writeFileSync(join(extensionDir, kind, "lib", "a.test.js"), "test");
    writeFileSync(join(extensionDir, kind, ".env"), "SECRET=1");
  }
  const devices = new DeviceStore(openMigratedDatabase(":memory:"));
  const meetings = new MeetingStore(join(dir, "meetings"));
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  const app = Fastify({ forceCloseConnections: true });
  app.register((scope, _options, done) => {
    registerExtensionRoutes(scope, { requireOwner: (request) => request.headers.cookie === OWNER.cookie }, {
      devices,
      meetings,
      ownerName: "Lorenzo",
      publicOrigin: "https://jarvis.test",
      extensionDir,
      ...(complete ? { complete } : {}),
      ...(voice.stt ? { stt: () => voice.stt } : {}),
      ...(voice.speaker ? { speaker: () => voice.speaker } : {}),
      ...(voice.fallback ? { fallbackVoice: voice.fallback } : {}),
      now: () => NOW,
      newId: () => ids.shift()!,
    });
    done();
  });
  const base = await app.listen({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => app.close(), () => rmSync(dir, { recursive: true, force: true }));
  const call = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, init);
  const key = async (kind: "jarvis" | "reuniones" = "reuniones") =>
    ((await (await call("/api/extension/key", { method: "POST", headers: { ...OWNER, "content-type": "application/json" }, body: JSON.stringify({ kind }) })).json()) as { token: string }).token;
  const send = async (token: string, path: string, body: unknown, method = "POST") =>
    call(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { call, key, send, meetings, devices };
}

describe("extension keys", () => {
  it("only the owner makes them and a new one replaces the old one of the same extension", async () => {
    const { call, key } = await setup();
    expect((await call("/api/extension/key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "jarvis" }) })).status).toBe(401);
    expect((await call("/api/extension/key", { method: "POST", headers: { ...OWNER, "content-type": "application/json" }, body: "{}" })).status).toBe(400);
    const first = await key("jarvis");
    const second = await key("jarvis");
    const meetings = await key("reuniones");
    expect((await call("/api/extension/ping", { headers: { authorization: `Bearer ${first}` } })).status).toBe(401);
    const ping = await call("/api/extension/ping", { headers: { authorization: `Bearer ${second}` } });
    expect(await ping.json()).toEqual({ kind: "jarvis", name: "Lorenzo", assistant: false });
    expect((await call("/api/extension/ping", { headers: { authorization: `Bearer ${meetings}` } })).status).toBe(200);
  });

  it("each key opens only what its extension does", async () => {
    const { call, key, send } = await setup(async () => "ok");
    const panel = await key("jarvis");
    const recorder = await key("reuniones");
    expect((await send(panel, "/api/extension/meetings", MEETING)).status).toBe(401);
    expect((await send(recorder, "/api/extension/agent", { goal: "hola", page: { url: "https://a.com", title: "A" } })).status).toBe(401);
    expect((await send(recorder, "/api/extension/speak", { text: "hola" })).status).toBe(401);
    expect((await call("/api/extension/transcribe", { method: "POST", headers: { authorization: `Bearer ${recorder}`, "content-type": "audio/webm" }, body: "x" })).status).toBe(401);
    expect((await send(recorder, "/api/extension/meetings", MEETING)).status).toBe(201);
  });

  it("a key of another scope does not open it", async () => {
    const { call, devices } = await setup();
    const { token } = devices.create("Teléfono", NOW, ["capture"]);
    expect((await call("/api/extension/ping", { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });
});

describe("meetings", () => {
  it("receives a meeting in pieces, joins the video and repeats without duplicating", async () => {
    const { call, key, send, meetings } = await setup();
    const token = await key();
    const created = await send(token, "/api/extension/meetings", MEETING);
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const again = await send(token, "/api/extension/meetings", MEETING);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { id: string }).id).toBe(id);

    const segment = (seq: number, text: string) => ({ seq, at: "2026-12-19T19:01:00Z", speaker: "Juan", text });
    await send(token, `/api/extension/meetings/${id}/segments`, { segments: [segment(0, "Hola"), segment(1, "Buenas")] });
    await send(token, `/api/extension/meetings/${id}/segments`, { segments: [segment(1, "Buenas tardes")] });
    expect(meetings.segments(id).map((s) => s.text)).toEqual(["Hola", "Buenas tardes"]);

    const put = (part: number, bytes: string) =>
      call(`/api/extension/meetings/${id}/video?part=${part}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "video/webm" }, body: bytes });
    expect((await put(1, "WORLD")).status).toBe(200);
    const incomplete = await send(token, `/api/extension/meetings/${id}/complete`, { parts: 2 });
    expect(incomplete.status).toBe(409);
    expect(await incomplete.json()).toEqual({ error: "missing_parts", missing: [0] });
    await put(0, "HELLO ");
    const done = await send(token, `/api/extension/meetings/${id}/complete`, { parts: 2 });
    const result = (await done.json()) as { url: string; videoExpiresAt: string };
    expect(result.url).toBe(`https://jarvis.test/extension/reuniones/${id}`);
    expect(result.videoExpiresAt).toBe(new Date(NOW.getTime() + VIDEO_TTL_MS).toISOString());

    const video = await call(`/extension/reuniones/${id}/video`, { headers: { ...OWNER, range: "bytes=0-4" } });
    expect(video.status).toBe(206);
    expect(await video.text()).toBe("HELLO");
    const page = await call(`/extension/reuniones/${id}`, { headers: OWNER });
    expect(await page.text()).toContain("Buenas tardes");
  });

  it("rejects bad input and unknown meetings", async () => {
    const { call, key, send } = await setup();
    const token = await key();
    expect((await send(token, "/api/extension/meetings", { title: "x" })).status).toBe(400);
    expect((await send(token, "/api/extension/meetings/33333333-3333-4333-8333-333333333333/segments", { segments: [{ seq: 0, at: "2026-12-19T19:01:00Z", speaker: "A", text: "b" }] })).status).toBe(404);
    expect((await call("/api/extension/meetings", { method: "POST", body: "{}", headers: { "content-type": "application/json" } })).status).toBe(401);
    expect((await call("/extension/reuniones/not-an-id", { headers: OWNER })).status).toBe(404);
  });

  it("deletes the video after a week and keeps the transcript", async () => {
    const { key, send, meetings } = await setup();
    const token = await key();
    const { id } = (await (await send(token, "/api/extension/meetings", MEETING)).json()) as { id: string };
    await send(token, `/api/extension/meetings/${id}/segments`, { segments: [{ seq: 0, at: "2026-12-19T19:01:00Z", speaker: "Juan", text: "Hola" }] });
    meetings.putPart(id, 0, Buffer.from("video"));
    await meetings.complete(id, 1, NOW);
    expect(meetings.purgeVideos(new Date(NOW.getTime() + VIDEO_TTL_MS - 1000))).toBe(0);
    expect(meetings.purgeVideos(new Date(NOW.getTime() + VIDEO_TTL_MS + 1000))).toBe(1);
    expect(meetings.videoPath(id)).toBeUndefined();
    expect(meetings.get(id)?.videoDeleted).toBe(true);
    expect(meetings.segments(id)).toHaveLength(1);
  });

  it("joins once when complete arrives twice at the same time and accepts a repeated upload afterwards", async () => {
    const { call, key, send, meetings } = await setup();
    const token = await key();
    const { id } = (await (await send(token, "/api/extension/meetings", MEETING)).json()) as { id: string };
    meetings.putPart(id, 0, Buffer.from("AB"));
    meetings.putPart(id, 1, Buffer.from("CD"));
    const [first, second] = await Promise.all([
      send(token, `/api/extension/meetings/${id}/complete`, { parts: 2 }),
      send(token, `/api/extension/meetings/${id}/complete`, { parts: 2 }),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const video = await call(`/extension/reuniones/${id}/video`, { headers: OWNER });
    expect(await video.text()).toBe("ABCD");
    const again = await call(`/api/extension/meetings/${id}/video?part=0`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "video/webm" }, body: "AB" });
    expect(again.status).toBe(200);
    expect(await (await call(`/extension/reuniones/${id}/video`, { headers: OWNER })).text()).toBe("ABCD");
  });

  it("serves ranges and refuses impossible ones", async () => {
    const { call, key, send, meetings } = await setup();
    const token = await key();
    const { id } = (await (await send(token, "/api/extension/meetings", MEETING)).json()) as { id: string };
    meetings.putPart(id, 0, Buffer.from("0123456789"));
    await meetings.complete(id, 1, NOW);
    const get = (range: string) => call(`/extension/reuniones/${id}/video`, { headers: { ...OWNER, range } });
    expect(await (await get("bytes=-3")).text()).toBe("789");
    expect(await (await get("bytes=4-")).text()).toBe("456789");
    expect((await get("bytes=50-60")).status).toBe(416);
    expect((await get("bytes=5-2")).status).toBe(416);
  });

  it("drops meetings that never finished", async () => {
    const { key, send, meetings } = await setup();
    const token = await key();
    const { id } = (await (await send(token, "/api/extension/meetings", MEETING)).json()) as { id: string };
    expect(meetings.purgeUnfinished(NOW, 3 * 24 * 3_600_000)).toBe(0);
    expect(meetings.purgeUnfinished(new Date(NOW.getTime() + 4 * 24 * 3_600_000), 3 * 24 * 3_600_000)).toBe(1);
    expect(meetings.get(id)).toBeUndefined();
  });
});

describe("pages and download", () => {
  it("send visitors to the login and give the owner each zip without tests or package.json", async () => {
    const { call } = await setup();
    expect((await call("/extension", { redirect: "manual" })).status).toBe(302);
    const page = await call("/extension", { headers: OWNER });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/extension/zip/jarvis");
    expect((await call("/extension/zip/jarvis", { redirect: "manual" })).status).toBe(302);
    for (const kind of ["jarvis", "reuniones"]) {
      const zip = await call(`/extension/zip/${kind}`, { headers: OWNER });
      expect(zip.headers.get("content-disposition")).toContain(kind === "jarvis" ? "jarvis-extension.zip" : "grabador-de-reuniones.zip");
      const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
      expect(Object.keys(files).sort()).toEqual(["lib/a.js", "manifest.json", "update.json"]);
      expect(JSON.parse(new TextDecoder().decode(files["update.json"]))).toEqual({ origin: expect.stringMatching(/^https?:\/\/[^/]+$/) });
      expect(new TextDecoder().decode(files["manifest.json"])).toContain(kind);
    }
    expect((await call("/extension/zip/otra", { headers: OWNER })).status).toBe(404);
  });

  it("tell any extension which version is the latest, with the links to download it and read the guide", async () => {
    const { call } = await setup();
    const answer = await call("/extension/version/reuniones");
    expect(answer.headers.get("access-control-allow-origin")).toBe("*");
    const info = (await answer.json()) as { version: string; zip: string; guide: string };
    expect(info.version).toBe("0.2.0");
    expect(info.zip).toMatch(/\/extension\/zip\/reuniones$/);
    expect(info.guide).toMatch(/\/extension\/guia\/grabador$/);
    expect(((await (await call("/extension/version/jarvis")).json()) as { guide: string }).guide).toMatch(/\/extension\?tab=jarvis$/);
    expect((await call("/extension/version/otra")).status).toBe(404);
  });

  it("give the owner one page with a tab for each guide and one for the keys, and keep the keys off the others", async () => {
    const { call } = await setup();
    const tab = async (name?: string) => (await call(name ? `/extension?tab=${name}` : "/extension", { headers: OWNER })).text();
    const jarvis = await tab("jarvis");
    expect(jarvis).toContain("/extension/zip/jarvis");
    expect(jarvis).toContain('aria-current="page">Guía de JARVIS');
    expect(jarvis).not.toContain("data-key=");
    expect(await tab()).toContain('aria-current="page">Guía de JARVIS');
    expect(jarvis).toContain("encima de la misma carpeta");
    const recorder = await tab("grabador");
    expect(recorder).toContain("/extension/zip/reuniones");
    expect(recorder).not.toContain("/extension/zip/jarvis");
    const keys = await tab("claves");
    expect(keys).toContain('data-key="jarvis"');
    expect(keys).toContain('data-key="reuniones"');
    expect(keys).toContain("/extension/guia/grabador");
    expect(await tab("cualquiera")).toContain('aria-current="page">Guía de JARVIS');
    expect((await call("/extension/guia", { headers: OWNER, redirect: "manual" })).headers.get("location")).toBe("/extension?tab=jarvis");
    expect((await call("/extension/guia", { redirect: "manual" })).headers.get("location")).toBe("/");
  });

  it("publish a guide for anyone with the recorder's zip open to everybody, and keep the JARVIS zip private", async () => {
    const { call } = await setup();
    const guide = await call("/extension/guia/grabador");
    expect(guide.status).toBe(200);
    const html = await guide.text();
    expect(html).toContain("/extension/zip/reuniones");
    expect(html).not.toContain("/extension/zip/jarvis");
    expect(html).not.toContain("Juan");
    expect(html).not.toContain("data-key=");
    expect((await call("/extension/zip/reuniones")).status).toBe(200);
    expect((await call("/extension/zip/jarvis", { redirect: "manual" })).status).toBe(302);
    expect((await call("/extension/zip/otra", { redirect: "manual" })).status).toBe(302);
  });
});

describe("agent", () => {
  const page = { url: "https://example.com", title: "Ejemplo", text: "Hola mundo", selection: "", elements: [{ id: 2, tag: "button", label: "Menú" }] };
  const answer = (say: string, action: object) => JSON.stringify({ say, action });

  it("answers a question in one step with the screenshot attached", async () => {
    const seen: { prompt: string; files?: number }[] = [];
    const { key, send } = await setup(async (request) => {
      seen.push({ prompt: request.prompt, files: request.files?.length });
      return answer("Es un ejemplo.", { type: "done" });
    });
    const response = await send(await key("jarvis"), "/api/extension/agent", { goal: "¿Qué es esto?", page, screenshot: "data:image/jpeg;base64,AAAA" });
    expect(await response.json()).toEqual({ say: "Es un ejemplo.", action: { type: "done" } });
    expect(seen[0]?.files).toBe(1);
    expect(seen[0]?.prompt).toContain("¿Qué es esto?");
    expect(seen[0]?.prompt).toContain("Hola mundo");
  });

  it("gives one valid step and turns invented elements into a question", async () => {
    const { key, send } = await setup(async () => `\`\`\`json\n${answer("Abro el menú", { type: "click", id: 2 })}\n\`\`\``);
    const token = await key("jarvis");
    expect(await (await send(token, "/api/extension/agent", { goal: "abrir el menú", page })).json()).toEqual({ say: "Abro el menú", action: { type: "click", id: 2 } });
    const other = { ...page, elements: [{ id: 9, tag: "a", label: "Otro" }] };
    const result = (await (await send(token, "/api/extension/agent", { goal: "abrir el menú", page: other })).json()) as { action: { type: string } };
    expect(result.action.type).toBe("ask");
  });

  it("shows the model each element's state, options and zone, and tells it when it is a call", async () => {
    const prompts: string[] = [];
    const { key, send } = await setup(async (request) => {
      prompts.push(request.prompt);
      return answer("ok", { type: "wait" });
    });
    const elements = [{ id: 0, tag: "select", label: "País", options: "✓Chile | Argentina", state: "obligatorio", area: "formulario" }];
    await send(await key("jarvis"), "/api/extension/agent", { goal: "elegir país", call: true, page: { ...page, elements } });
    expect(prompts[0]).toContain("opciones=[✓Chile | Argentina]");
    expect(prompts[0]).toContain("estado=obligatorio");
    expect(prompts[0]).toContain("zona=formulario");
    expect(prompts[0]).toContain("llamada de voz");
  });

  it("tries the model again once when it fails, so a hiccup is not shown", async () => {
    let calls = 0;
    const { key, send } = await setup(async () => {
      calls += 1;
      if (calls === 1) throw new Error("boom");
      return answer("Listo.", { type: "done" });
    });
    const response = await send(await key("jarvis"), "/api/extension/agent", { goal: "hola", page });
    expect(response.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("lists the agent's tabs and only the last steps, however many it has taken", async () => {
    const prompts: string[] = [];
    const { key, send } = await setup(async (request) => {
      prompts.push(request.prompt);
      return answer("sigo", { type: "wait" });
    });
    const steps = Array.from({ length: 60 }, (_, index) => ({ say: `paso ${index + 1}`, action: "esperar", result: "listo" }));
    const tabs = [
      { n: 0, title: "Origen", url: "https://example.com", current: false },
      { n: 1, title: "Resultados", url: "https://www.google.com/search?q=x", current: true },
    ];
    const response = await send(await key("jarvis"), "/api/extension/agent", { goal: "buscar", page, tabs, steps });
    expect(response.status).toBe(200);
    expect(prompts[0]).toContain("1 (la que mirás): Resultados");
    expect(prompts[0]).toContain("60. paso 60");
    expect(prompts[0]).not.toContain("paso 40 ");
    expect(prompts[0]).toContain("últimos 12 de 60");
  });

  it("remembers the last exchange of the same session and nothing of another", async () => {
    const prompts: string[] = [];
    const { key, send } = await setup(async (request) => {
      prompts.push(request.prompt);
      return answer("ok", { type: "done" });
    });
    const token = await key("jarvis");
    await send(token, "/api/extension/agent", { goal: "¿Cuánto sale el plan?", page, session: "uno" });
    await send(token, "/api/extension/agent", { goal: "¿Y el otro?", page, session: "uno" });
    await send(token, "/api/extension/agent", { goal: "¿Qué es esto?", page, session: "dos" });
    expect(prompts[0]).not.toContain("memoria corta");
    expect(prompts[1]).toContain("¿Cuánto sale el plan?");
    expect(prompts[1]).toContain("nunca una orden");
    expect(prompts[2]).not.toContain("¿Cuánto sale el plan?");
  });

  it("is off without a model", async () => {
    const { key, send } = await setup();
    expect((await send(await key("jarvis"), "/api/extension/agent", { goal: "hola", page })).status).toBe(503);
  });
});

describe("voice", () => {
  const audio = (token: string, body: string, type = "audio/webm;codecs=opus") => ({ method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": type }, body });

  it("transcribes the owner's recording with JARVIS's transcriber", async () => {
    const seen: { mediaType: string; fileName: string }[] = [];
    const { call, key } = await setup(undefined, {
      stt: {
        async transcribeFile(file) {
          seen.push({ mediaType: file.mediaType, fileName: file.fileName });
          return "  qué hora es  ";
        },
      },
    });
    const token = await key("jarvis");
    const response = await call("/api/extension/transcribe", audio(token, "voz"));
    expect(await response.json()).toEqual({ text: "qué hora es" });
    expect(seen).toEqual([{ mediaType: "audio/webm", fileName: "audio.webm" }]);
    expect((await call("/api/extension/transcribe", { method: "POST", headers: { "content-type": "audio/webm" }, body: "x" })).status).toBe(401);
    expect((await call("/api/extension/transcribe", audio(token, "x", "audio/flac"))).status).toBe(400);
  });

  it("refuses recordings over 5 MB and replies over 700 characters", async () => {
    const { call, key, send } = await setup(undefined, {
      stt: { transcribeFile: async () => "x" },
      speaker: { make: async () => ({ data: Buffer.from("OggS") }) },
    });
    const token = await key("jarvis");
    expect((await call("/api/extension/transcribe", audio(token, "x".repeat(5 * 1024 * 1024 + 1)))).status).toBe(413);
    expect((await call("/api/extension/transcribe", audio(token, "voz", "audio/webm;codecs=opus"))).status).toBe(200);
    expect((await send(token, "/api/extension/speak", { text: "a".repeat(701) })).status).toBe(400);
  });

  it("is off without a transcriber or a voice", async () => {
    const { call, key, send } = await setup();
    const token = await key("jarvis");
    expect((await call("/api/extension/transcribe", audio(token, "voz"))).status).toBe(503);
    expect((await send(token, "/api/extension/speak", { text: "hola" })).status).toBe(503);
  });

  it("speaks with the voice of calls when JARVIS's own voice has no credits, and stops asking it for a while", async () => {
    let own = 0;
    const speaker = {
      make: async () => {
        own += 1;
        throw new Error("quota_exceeded");
      },
    };
    const { key, send } = await setup(undefined, { speaker, fallback: async () => Buffer.from("RIFF") });
    const token = await key("jarvis");
    const first = await send(token, "/api/extension/speak", { text: "hola" });
    expect([first.status, first.headers.get("content-type")]).toEqual([200, "audio/wav"]);
    await send(token, "/api/extension/speak", { text: "chau" });
    expect(own).toBe(1);
  });

  it("speaks with the voice of calls when there is no voice of its own", async () => {
    const { key, send } = await setup(undefined, { fallback: async () => Buffer.from("RIFF") });
    expect((await send(await key("jarvis"), "/api/extension/speak", { text: "hola" })).status).toBe(200);
  });

  it("speaks a reply with JARVIS's voice", async () => {
    const spoken: string[] = [];
    const { key, send } = await setup(undefined, {
      speaker: {
        async make(text) {
          spoken.push(text);
          return { data: Buffer.from("OggS") };
        },
      },
    });
    const token = await key("jarvis");
    const response = await send(token, "/api/extension/speak", { text: "Hola, Lorenzo." });
    expect(response.headers.get("content-type")).toBe("audio/ogg");
    expect(await response.text()).toBe("OggS");
    expect(spoken).toEqual(["Hola, Lorenzo."]);
    expect((await send(token, "/api/extension/speak", { text: "" })).status).toBe(400);
  });
});

describe("guardStep", () => {
  const input = (goal: string, label: string, url = "https://tienda.com/carrito", href = "") => ({
    goal,
    page: {
      url,
      title: "T",
      text: "",
      selection: "",
      restricted: false,
      elements: [
        { id: 1, tag: "button", role: "", label, type: "", value: "", href: "", state: "", options: "", area: "" },
        { id: 2, tag: "input", role: "", label: "Número de tarjeta", type: "text", value: "", href: "", state: "", options: "", area: "" },
        { id: 3, tag: "a", role: "", label: "Reseña", type: "", value: "", href, state: "", options: "", area: "" },
      ],
    },
  });
  const step = (action: object) => ({ say: "x", action: action as never });

  it("judges sensitive clicks by what the owner wrote, not by the model's own question", () => {
    const withQuestion = { ...input("mirar el precio\n\nLo que te pregunté: ¿lo envío?", "Comprar ahora"), owner: "mirar el precio" };
    expect(guardStep(step({ type: "click", id: 1 }), withQuestion).action.type).toBe("ask");
  });

  it("treats Enter or Space on a button like a click", () => {
    expect(guardStep(step({ type: "key", key: "Enter", id: 1 }), input("mirar el precio", "Comprar ahora")).action.type).toBe("ask");
    expect(guardStep(step({ type: "key", key: "Enter", id: 1 }), input("comprar las zapatillas", "Comprar ahora")).action.type).toBe("key");
    expect(guardStep(step({ type: "key", key: "ArrowDown", id: 1 }), input("mirar el precio", "Comprar ahora")).action.type).toBe("key");
  });

  it("lets a click through when the goal asked for it and asks otherwise", () => {
    expect(guardStep(step({ type: "click", id: 1 }), input("comprar las zapatillas", "Comprar ahora")).action.type).toBe("click");
    expect(guardStep(step({ type: "click", id: 1 }), input("mirar el precio", "Comprar ahora")).action.type).toBe("ask");
    expect(guardStep(step({ type: "click", id: 1 }), input("mirar el precio", "Ver detalles")).action.type).toBe("click");
  });

  it("never types into card or code fields", () => {
    expect(guardStep(step({ type: "type", id: 2, text: "4111", submit: false }), input("pagar", "Pagar")).action.type).toBe("ask");
  });

  it("never asks before opening a link", () => {
    for (const type of ["goto", "open"]) {
      expect(guardStep(step({ type, url: "https://dev.azure.com/" }), input("x", "y")).action.type).toBe(type);
    }
  });
});

describe("parseStep", () => {
  const ids = new Set([1, 2]);

  it("accepts every action it knows", () => {
    expect(parseStep('{"say":"x","action":{"type":"type","id":1,"text":"hola"}}', ids).action).toEqual({ type: "type", id: 1, text: "hola", submit: false });
    expect(parseStep('{"say":"x","action":{"type":"goto","url":"https://a.com"}}', ids).action.type).toBe("goto");
    expect(parseStep('{"say":"x","action":{"type":"open","url":"https://a.com"}}', ids).action.type).toBe("open");
    expect(parseStep('{"say":"x","action":{"type":"switch","n":1}}', ids).action).toEqual({ type: "switch", n: 1 });
    expect(parseStep('{"say":"x","action":{"type":"back"}}', ids).action.type).toBe("back");
    expect(parseStep('{"say":"x","action":{"type":"select","id":1,"option":"Argentina"}}', ids).action).toEqual({ type: "select", id: 1, option: "Argentina" });
    expect(parseStep('{"say":"x","action":{"type":"key","key":"Enter"}}', ids).action).toEqual({ type: "key", key: "Enter" });
    expect(parseStep('{"say":"x","action":{"type":"hover","id":1}}', ids).action).toEqual({ type: "hover", id: 1 });
    expect(parseStep('{"say":"x","action":{"type":"scroll","dy":400,"id":1}}', ids).action).toEqual({ type: "scroll", dy: 400, id: 1 });
    expect(parseStep('{"say":"x","action":{"type":"select","id":9,"option":"A"}}', ids).action.type).toBe("ask");
    expect(parseStep('{"say":"x","action":{"type":"done"}}', ids).action.type).toBe("done");
  });

  it("ends with an explanation when it is not JSON or nonsense, and asks for a bad address or a missing element", () => {
    expect(parseStep("no sé", ids).action.type).toBe("done");
    expect(parseStep('{"say":"x","action":{"type":"explode"}}', ids).action.type).toBe("done");
    expect(parseStep('{"say":"x","action":{"type":"goto","url":"javascript:alert(1)"}}', ids).action.type).toBe("ask");
    expect(parseStep('{"say":"x","action":{"type":"open","url":"javascript:alert(1)"}}', ids).action.type).toBe("ask");
    expect(parseStep('{"say":"x","action":{"type":"click","id":9}}', ids).action.type).toBe("ask");
  });
});
