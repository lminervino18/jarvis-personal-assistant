import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  Card,
  BinaryFrameKind,
  ClientMessage,
  MAX_TEXT_CHARS,
  ServerMessage,
  decodeAudioFrame,
  distanceMeters,
  encodeAudioFrame,
  mapsDirectionsUrl,
  mapsSearchUrl,
  stateChangingTools,
  toolInputs,
  untrustedContentTools,
} from "./index.js";

describe("audio frames", () => {
  it("round-trips kind, turn id and payload", () => {
    const turnId = crypto.randomUUID();
    const payload = new Uint8Array([1, 2, 3, 250]);
    const frame = encodeAudioFrame(BinaryFrameKind.ttsAudio, turnId, payload);
    const decoded = decodeAudioFrame(frame);
    expect(decoded.kind).toBe(BinaryFrameKind.ttsAudio);
    expect(decoded.turnId).toBe(turnId);
    expect(Array.from(decoded.payload)).toEqual([1, 2, 3, 250]);
  });

  it("rejects truncated and unknown frames", () => {
    expect(() => decodeAudioFrame(new Uint8Array(5))).toThrow();
    const bad = encodeAudioFrame(BinaryFrameKind.micAudio, crypto.randomUUID(), new Uint8Array(1));
    bad[0] = 0x7f;
    expect(() => decodeAudioFrame(bad)).toThrow();
  });
});

describe("protocol", () => {
  it("accepts a valid text turn and rejects an empty one", () => {
    const base = { type: "user.text", conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(), replyMode: "text" };
    expect(ClientMessage.safeParse({ ...base, text: "¿Qué tengo mañana?" }).success).toBe(true);
    expect(ClientMessage.safeParse({ ...base, text: "   " }).success).toBe(false);
  });

  it("takes a long pasted prompt, up to the limit", () => {
    const base = { type: "user.text", conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(), replyMode: "text" };
    expect(ClientMessage.safeParse({ ...base, text: "a".repeat(MAX_TEXT_CHARS) }).success).toBe(true);
    expect(ClientMessage.safeParse({ ...base, text: "a".repeat(MAX_TEXT_CHARS + 1) }).success).toBe(false);
    expect(ClientMessage.safeParse({ type: "build.request", text: "a".repeat(12_000) }).success).toBe(true);
  });

  it("addresses Construir sessions and still takes what older clients send", () => {
    expect(ClientMessage.safeParse({ type: "build.list" }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "build.list", sessions: true, sessionId: "main" }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "build.request", text: "hola", sessionId: "../x" }).success).toBe(false);
    expect(ClientMessage.safeParse({ type: "build.session", action: "rename", sessionId: "main", name: "  Botones  " }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "build.session", action: "delete", sessionId: "main" }).success).toBe(false);
    expect(ClientMessage.safeParse({ type: "build.view", sessionId: null }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "build.session", action: "create", repo: "owner/my.app" }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "build.session", action: "create", repo: "../x" }).success).toBe(false);
    expect(ClientMessage.safeParse({ type: "build.session", action: "create", repo: "owner/.." }).success).toBe(false);
    expect(ClientMessage.safeParse({ type: "build.repos" }).success).toBe(true);
    expect(ServerMessage.safeParse({ type: "build.repos", seq: 2, repos: [{ repo: "owner/app", private: true }] }).success).toBe(true);
    const tool = { id: 3, role: "tool", text: "pnpm check", at: "2026-12-18T10:00:00Z", tool: { name: "Bash", status: "error", output: "1 failed" } };
    expect(ServerMessage.safeParse({ type: "build.update", seq: 1, sessionId: "main", messages: [tool], state: { status: "thinking", steps: [] } }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "build.request", text: "Azul, Rojo", sessionId: "main", answerTo: 7 }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "build.request", text: "Azul", answerTo: 0 }).success).toBe(false);
    const question = { id: 7, role: "assistant", text: "¿Qué colores?", at: "2026-12-19T10:00:00Z", options: ["Azul", "Rojo"], multiple: true };
    expect(ServerMessage.safeParse({ type: "build.update", seq: 2, sessionId: "main", messages: [question], state: { status: "asking", steps: [] } }).success).toBe(true);
  });

  it("does not let the server emit client-owned states", () => {
    expect(ServerMessage.safeParse({ type: "state", seq: 1, state: "thinking" }).success).toBe(true);
    expect(ServerMessage.safeParse({ type: "state", seq: 1, state: "listening" }).success).toBe(false);
  });
});

describe("activity events", () => {
  const base = {
    type: "activity",
    seq: 1,
    conversationId: crypto.randomUUID(),
    turnId: crypto.randomUUID(),
    executionId: "toolu_1",
    tool: "gmail_search",
    phase: "running",
    version: 1,
    at: 1_700_000_000_000,
  };

  it("accepts an execution update without arguments or content", () => {
    expect(ServerMessage.safeParse(base).success).toBe(true);
    expect(ServerMessage.safeParse({ ...base, phase: "failed", errorCode: "upstream_error" }).success).toBe(true);
  });

  it("rejects unknown phases and invented progress", () => {
    expect(ServerMessage.safeParse({ ...base, phase: "almost" }).success).toBe(false);
    expect(ServerMessage.safeParse({ ...base, progress: { done: 1, total: 0 } }).success).toBe(false);
  });
});

describe("tool contracts", () => {
  it("requires timezone offsets on reminder due dates", () => {
    const schema = z.object(toolInputs.reminders_create);
    expect(schema.safeParse({ text: "pagar la luz", dueAt: "2026-10-30T09:00:00-03:00" }).success).toBe(true);
    expect(schema.safeParse({ text: "pagar la luz", dueAt: "2026-10-30T09:00:00" }).success).toBe(false);
  });

  it("validates dates server side without repeating a date-time pattern in the JSON schema", () => {
    const json = JSON.stringify(z.toJSONSchema(z.object(toolInputs.calendar_list)));
    expect(json).not.toContain("pattern");
    expect(z.object(toolInputs.calendar_list).safeParse({ from: "2026-10-30", to: "2026-10-31T00:00:00-03:00" }).success).toBe(false);
  });

  it("classifies downloads that persist files as both writes and untrusted sources", () => {
    expect([...untrustedContentTools].filter((name) => stateChangingTools.has(name))).toEqual([
      "gmail_get_attachment", "whatsapp_get_file", "drive_download",
    ]);
    expect(stateChangingTools.has("pdf_create")).toBe(true);
    expect(stateChangingTools.has("png_edit")).toBe(true);
    expect(stateChangingTools.has("sticker_make")).toBe(true);
    for (const name of ["flyer_render", "document_render", "page_review", "design_edit"] as const) expect(stateChangingTools.has(name)).toBe(true);
  });
});

describe("document card", () => {
  it("takes a long text but not an endless one", () => {
    expect(Card.safeParse({ kind: "document", title: "Mail", text: "a".repeat(30_000) }).success).toBe(true);
    expect(Card.safeParse({ kind: "document", title: "Mail", text: "a".repeat(30_001) }).success).toBe(false);
    expect(Card.safeParse({ kind: "document", title: "t".repeat(101), text: "a" }).success).toBe(false);
  });
});

describe("place and product cards", () => {
  it("takes a place with coordinates in range and refuses an invented place id", () => {
    const place = { kind: "place", name: "Tu ubicación", lat: -34.6037, lng: -58.3816, accuracyMeters: 12, capturedAt: "2026-12-18T12:00:00Z", source: "iphone" };
    expect(Card.safeParse(place).success).toBe(true);
    expect(Card.safeParse({ ...place, lat: 91 }).success).toBe(false);
    expect(Card.safeParse({ ...place, placeId: "a b" }).success).toBe(false);
    expect(Card.safeParse({ kind: "place", address: "Av. Corrientes 1234, CABA", source: "owner" }).success).toBe(true);
  });

  it("compares one to four publications and says whether each was verified", () => {
    const option = { title: "Auriculares", url: "https://articulo.mercadolibre.com.ar/MLA-123456-auriculares-_JM", price: 25000, currency: "ARS", verified: true, checkedAt: "2026-12-18T12:00:00Z" };
    expect(Card.safeParse({ kind: "product", source: "mercadolibre", options: [option] }).success).toBe(true);
    expect(Card.safeParse({ kind: "product", source: "mercadolibre", options: [] }).success).toBe(false);
    expect(Card.safeParse({ kind: "product", source: "mercadolibre", options: Array(5).fill(option) }).success).toBe(false);
    expect(Card.safeParse({ kind: "product", source: "mercadolibre", options: [{ ...option, verified: undefined }] }).success).toBe(false);
  });

  it("tells a browser that reads its location from the iPhone app", () => {
    expect(ClientMessage.safeParse({ type: "phone.ready", kinds: ["location"], device: "browser" }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "phone.ready", kinds: ["alarm"] }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "phone.ready", kinds: ["location"], device: "watch" }).success).toBe(false);
  });
});

describe("map links", () => {
  it("opens coordinates in Google Maps, with the place id when a search gave one", () => {
    expect(mapsSearchUrl({ lat: -34.6037209, lng: -58.3815704 })).toBe("https://www.google.com/maps/search/?api=1&query=-34.603721%2C-58.38157");
    expect(mapsSearchUrl({ lat: -34.6, lng: -58.38, placeId: "ChIJvQz5TjvKvJURh47oiC6Bs6A" })).toBe(
      "https://www.google.com/maps/search/?api=1&query=-34.6%2C-58.38&query_place_id=ChIJvQz5TjvKvJURh47oiC6Bs6A",
    );
    expect(mapsDirectionsUrl({ lat: -34.6, lng: -58.38 })).toBe("https://www.google.com/maps/dir/?api=1&destination=-34.6%2C-58.38");
  });

  it("searches by name and address when there are no coordinates, and gives nothing for an empty place", () => {
    expect(mapsSearchUrl({ name: "Café Tortoni", address: "Av. de Mayo 825, CABA" })).toBe("https://www.google.com/maps/search/?api=1&query=Caf%C3%A9+Tortoni%2C+Av.+de+Mayo+825%2C+CABA");
    expect(mapsDirectionsUrl({ address: "Av. de Mayo 825", placeId: "ChIJvQz5TjvKvJURh47oiC6Bs6A" })).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=Av.+de+Mayo+825&destination_place_id=ChIJvQz5TjvKvJURh47oiC6Bs6A",
    );
    expect(mapsSearchUrl({})).toBeUndefined();
  });

  it("measures the distance between two points", () => {
    expect(Math.round(distanceMeters({ lat: -34.6037, lng: -58.3816 }, { lat: -34.6037, lng: -58.3816 }))).toBe(0);
    expect(Math.round(distanceMeters({ lat: -34.6083, lng: -58.3712 }, { lat: -34.6037, lng: -58.3816 }) / 10) * 10).toBe(1080);
  });
});
