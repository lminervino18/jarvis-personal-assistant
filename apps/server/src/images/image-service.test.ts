import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { Outbox } from "../worker/outbox.js";
import { CodexImageError, type CodexImageRequest } from "./codex-image.js";
import { ImageService, type ImageServiceDeps } from "./image-service.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake-png-bytes")]);
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(respond: (url: string, init: RequestInit) => Response, extra: Partial<ImageServiceDeps> = { apiKey: "sk-test" }) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-images-"));
  dirs.push(dir);
  const db = openMigratedDatabase(":memory:");
  const attachments = new AttachmentStore(db, dir);
  const calls: { url: string; init: RequestInit }[] = [];
  const sent: { jid: string; text: string; attachmentId: string }[] = [];
  const followUps: { text: string }[] = [];
  const service = new ImageService({
    attachments,
    outbox: new Outbox(db),
    sendWhatsApp: (input) => sent.push(input),
    followUp: (input) => followUps.push(input),
    log: { info: () => {}, warn: () => {} },
    fetchFn: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond(url, init);
    }) as typeof fetch,
    ...extra,
  });
  const chat = () => db.prepare("SELECT payload_json FROM outbox WHERE kind = 'chat_message'").all().map((row) => JSON.parse((row as { payload_json: string }).payload_json));
  return { service, attachments, calls, sent, followUps, chat };
}

const image = () => new Response(JSON.stringify({ data: [{ b64_json: PNG.toString("base64") }] }), { status: 200 });
const photo = { name: "yo.jpg", mediaType: "image/jpeg", data: Buffer.from("jpeg") };

function codex(outcome: Buffer | CodexImageError) {
  const requests: CodexImageRequest[] = [];
  return {
    requests,
    generate: async (request: CodexImageRequest) => {
      requests.push(request);
      if (outcome instanceof CodexImageError) throw outcome;
      return outcome;
    },
  };
}

describe("ImageService", () => {
  it("generates on ChatGPT first and never touches the API when it works", async () => {
    const chatgpt = codex(PNG);
    const { service, calls, chat, attachments } = setup(image, { apiKey: "sk-test", codex: chatgpt });
    service.start({ prompt: "Un robot leyendo el diario", references: [photo], quality: "medium", format: "portrait" });
    await service.idle();
    expect(chatgpt.requests).toEqual([{ prompt: "Un robot leyendo el diario", references: [photo], format: "portrait" }]);
    expect(calls).toEqual([]);
    const [message] = chat();
    expect(message.text).toMatch(/^Lista la imagen\. \[imagen /);
    expect(message.cards[0]).toMatchObject({ kind: "attachment", mediaType: "image/png" });
    expect(attachments.read(message.cards[0].attachmentId)?.data).toEqual(PNG);
  });

  it("falls back to the API when ChatGPT has no quota left, and says so", async () => {
    const { service, calls, chat } = setup(image, { apiKey: "sk-test", codex: codex(new CodexImageError("quota_exceeded", "Sin cuota")) });
    service.start({ prompt: "Un gato", references: [], quality: "medium", format: "square" });
    await service.idle();
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/images/generations");
    expect(chat()[0].text).toContain("con la API de OpenAI: ChatGPT Plus no tenía cuota");
  });

  it("does not pay the API for a picture ChatGPT refused", async () => {
    const { service, calls, chat } = setup(image, { apiKey: "sk-test", codex: codex(new CodexImageError("refused", "ChatGPT no generó ninguna imagen.")) });
    service.start({ prompt: "Algo prohibido", references: [], quality: "medium", format: "square" });
    await service.idle();
    expect(calls).toEqual([]);
    expect(chat()[0].text).toBe("No pude hacer la imagen: ChatGPT no generó ninguna imagen.");
  });

  it("tells the owner when ChatGPT has no quota and there is no API key", async () => {
    const { service, chat } = setup(image, { codex: codex(new CodexImageError("quota_exceeded", "Se terminó la cuota de ChatGPT Plus por ahora.")) });
    service.start({ prompt: "Un gato", references: [], quality: "medium", format: "square" });
    await service.idle();
    expect(chat()[0].text).toBe("No pude hacer la imagen: Se terminó la cuota de ChatGPT Plus por ahora.");
  });

  it("edits with the API from the references and sends the result to the chat that was named", async () => {
    const { service, calls, sent } = setup(image);
    service.start({ prompt: "Poneme un casco de astronauta", references: [photo], quality: "low", format: "square", sendTo: { jid: "123@s.whatsapp.net", name: "Ana", text: "Mirá" } });
    await service.idle();
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/images/edits");
    const form = calls[0]?.init.body as FormData;
    expect(form.get("prompt")).toBe("Poneme un casco de astronauta");
    expect(form.getAll("image[]")).toHaveLength(1);
    expect(sent).toEqual([{ jid: "123@s.whatsapp.net", text: "Mirá", attachmentId: expect.any(String) }]);
  });

  it("carries on with what was asked once the image is ready", async () => {
    const { service, followUps, chat } = setup(image, { codex: codex(PNG) });
    service.start({ prompt: "Portada del reel", references: [], quality: "medium", format: "portrait", then: "Agregala a la edición 5 como primer plano" });
    await service.idle();
    const attachmentId = chat()[0].cards[0].attachmentId as string;
    expect(followUps).toEqual([{ text: expect.stringContaining(`attachmentId ${attachmentId}`) }]);
    expect(followUps[0]?.text).toContain("«Agregala a la edición 5 como primer plano»");
  });

  it("does not carry on when the image failed", async () => {
    const { service, followUps } = setup(() => new Response("{}", { status: 500 }));
    service.start({ prompt: "Un gato", references: [], quality: "medium", format: "square", then: "Subila a Drive" });
    await service.idle();
    expect(followUps).toEqual([]);
  });

  it("explains a missing OpenAI balance instead of failing silently", async () => {
    const { service, chat, sent } = setup(() => new Response(JSON.stringify({ error: { code: "insufficient_quota" } }), { status: 429 }));
    service.start({ prompt: "Un gato", references: [], quality: "medium", format: "square", sendTo: { jid: "1@s.whatsapp.net", name: "Ana" } });
    await service.idle();
    expect(chat()[0].text).toBe("No pude hacer la imagen: OpenAI no tiene crédito: cargalo en platform.openai.com › Billing.");
    expect(sent).toEqual([]);
  });

  it("delivers the sticker instead of the picture, straight to the chat and with no follow-up turn", async () => {
    const webp = Buffer.from("webp");
    const { service, attachments, sent, followUps } = setup(image, { apiKey: "sk-test", makeSticker: async () => webp });
    service.start({ prompt: "Una manzana", references: [], quality: "low", format: "square", sticker: { text: "ÑAM" }, sendTo: { jid: "1@s.whatsapp.net", name: "Ana", text: "ignorado" } });
    await service.idle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ jid: "1@s.whatsapp.net", text: "" });
    expect(attachments.get(sent[0]!.attachmentId)).toMatchObject({ mediaType: "image/webp", name: expect.stringMatching(/\.sticker\.webp$/) });
    expect(followUps).toEqual([]);
  });

  it("says so and sends nothing when the sticker cannot be made", async () => {
    const { service, chat, sent } = setup(image, { apiKey: "sk-test", makeSticker: async () => undefined });
    service.start({ prompt: "Una manzana", references: [], quality: "low", format: "square", sticker: {}, sendTo: { jid: "1@s.whatsapp.net", name: "Ana" } });
    await service.idle();
    expect(sent).toEqual([]);
    expect(chat()[0].text).toContain("No pude hacer la imagen: No pude armar el sticker");
  });
});
