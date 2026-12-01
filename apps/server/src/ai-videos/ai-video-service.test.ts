import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { Outbox } from "../worker/outbox.js";
import { AiVideoService, type AiVideoRequest } from "./ai-video-service.js";

const MP4 = Buffer.from("fake-mp4-bytes");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

interface Call {
  method: string;
  url: string;
  body?: unknown;
  headers: Record<string, string>;
}

function setup(options: { balance?: number; states?: object[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-ai-video-"));
  dirs.push(dir);
  const db = openMigratedDatabase(":memory:");
  const attachments = new AttachmentStore(db, dir);
  const calls: Call[] = [];
  const sent: { jid: string; text: string; attachmentId: string }[] = [];
  const states = [...(options.states ?? [{ status: "processing" }, { status: "ready" }])];
  const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const service = new AiVideoService({
    apiKey: "cpk_test",
    attachments,
    outbox: new Outbox(db),
    sendWhatsApp: (input) => sent.push(input),
    log: { info: () => {}, warn: () => {} },
    sleep: async () => {},
    fetchFn: (async (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      calls.push({ method: init.method ?? "GET", url, body, headers: (init.headers ?? {}) as Record<string, string> });
      const path = url.replace("https://api.cut.pro/api/v1", "");
      if (path === "/generations/media") return json({ id: `media-${calls.length}`, kind: "image", seconds: null }, 201);
      if (path === "/generations/quote") return json({ credits: 15, seconds: 4, model: (body as { model: string }).model });
      if (path === "/balance") return json({ balance: options.balance ?? 15, unlimited: false });
      if (path === "/generations") return json({ id: "gen-1", status: "processing", credits_charged: 15 }, 201);
      if (path.startsWith("/generations/gen-1?wait=")) return json(states.shift() ?? { status: "ready" });
      if (path === "/generations/gen-1/download") return json({ url: "https://files.cut.pro/gen-1.mp4" });
      if (url === "https://files.cut.pro/gen-1.mp4") return new Response(MP4, { status: 200 });
      return json({ code: "NOT_MOCKED" }, 404);
    }) as typeof fetch,
  });
  const chat = () => db.prepare("SELECT payload_json FROM outbox WHERE kind = 'chat_message'").all().map((row) => JSON.parse((row as { payload_json: string }).payload_json) as { text: string; cards: { attachmentId?: string }[] });
  const photo = (name: string) => attachments.save({ name, mediaType: "image/jpeg", data: Buffer.from(name) }, new Date())!.id;
  return { service, attachments, calls, sent, chat, photo };
}

const request = (overrides: Partial<AiVideoRequest> = {}): AiVideoRequest => ({ prompt: "They raise their glasses and laugh", photoIds: [], photos: "animate", level: "normal", format: "portrait", seconds: 5, ...overrides });

describe("AiVideoService", () => {
  it("animates a photo at the quoted price and leaves the video in the chat and in WhatsApp", async () => {
    const env = setup();
    const photo = env.photo("asado.jpg");
    env.service.start(request({ photoIds: [photo], sendTo: { jid: "120@g.us", name: "BBG" } }));
    await env.service.idle();

    const quote = env.calls.find((call) => call.url.endsWith("/generations/quote"));
    expect(quote?.body).toMatchObject({ kind: "video", model: "google/veo-3.1-lite", mode: "image", seconds: 5, aspect_ratio: "9:16", image_ids: ["media-1"] });
    const created = env.calls.find((call) => call.method === "POST" && call.url.endsWith("/generations"));
    expect(created?.body).toMatchObject({ credits: 15, seconds: 4, image_ids: ["media-1"] });
    expect(created?.headers["idempotency-key"]).toBeTruthy();
    expect(env.calls.every((call) => !call.url.startsWith("https://api.cut.pro") || call.headers["x-api-key"] === "cpk_test")).toBe(true);

    const [message] = env.chat();
    expect(message?.text).toContain("Listo el video y se lo mandé a BBG (15 créditos de cut.pro)");
    const attachmentId = message?.cards[0]?.attachmentId ?? "";
    expect(env.attachments.read(attachmentId)?.data).toEqual(MP4);
    expect(env.sent).toEqual([{ jid: "120@g.us", text: "", attachmentId }]);
  });

  it("puts the people of several photos in a new scene with a references model", async () => {
    const env = setup();
    env.service.start(request({ photoIds: [env.photo("lucas.jpg"), env.photo("gero.jpg")], photos: "references", level: "economico" }));
    await env.service.idle();
    const quote = env.calls.find((call) => call.url.endsWith("/generations/quote"));
    expect(quote?.body).toMatchObject({ model: "bytedance/seedance-2-mini", mode: "references", image_ids: ["media-1", "media-2"] });
  });

  it("stops before spending when the balance does not cover the price", async () => {
    const env = setup({ balance: 9 });
    env.service.start(request());
    await env.service.idle();
    expect(env.calls.some((call) => call.method === "POST" && call.url.endsWith("/generations"))).toBe(false);
    expect(env.chat()[0]?.text).toContain("Cuesta 15 créditos de cut.pro y quedan 9");
  });

  it("explains a refusal for real faces", async () => {
    const env = setup({ states: [{ status: "failed", error_code: "REAL_FACES_BLOCKED" }] });
    env.service.start(request({ photoIds: [env.photo("cara.jpg")] }));
    await env.service.idle();
    expect(env.chat()[0]?.text).toContain("reconoció caras de personas reales");
  });
});
