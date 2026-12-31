import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CatalogError, VoiceCatalog } from "./voice-catalog.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function catalogWith(handler: (url: string, init: RequestInit) => Response) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-voices-"));
  dirs.push(dir);
  const calls: { url: string; body: unknown }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { catalog: new VoiceCatalog({ apiKey: "k".repeat(32), model: "eleven_flash_v2_5", languageCode: "es" }, dir, fake), calls };
}

describe("voice catalog", () => {
  it("lists library voices with what matters to choose one", async () => {
    const { catalog, calls } = catalogWith(() => new Response(JSON.stringify({ voices: [{ public_owner_id: "own1234567", voice_id: "voz1234567", name: "Lucía", gender: "female", age: "young", accent: "argentinian", descriptive: "confident", use_case: "social_media", language: "es", description: "Cálida", preview_url: "https://x.test/a.mp3" }] })));
    const [voice] = await catalog.search({ q: "lucia", gender: "female", language: "es" });
    expect(voice).toMatchObject({ id: "voz1234567", name: "Lucía", source: "biblioteca", accent: "argentinian", publicOwnerId: "own1234567" });
    expect(calls[0]?.url).toContain("gender=female");
    expect(calls[0]?.url).toContain("search=lucia");
  });

  it("explains a key that cannot read voices", async () => {
    const { catalog } = catalogWith(() => new Response("{}", { status: 401 }));
    await expect(catalog.search({})).rejects.toMatchObject({ code: "permission" });
    await expect(catalog.mine()).rejects.toBeInstanceOf(CatalogError);
  });

  it("makes a sample once, adds a library voice the first time it fails and caches the audio", async () => {
    let attempts = 0;
    const { catalog, calls } = catalogWith((url) => {
      if (url.includes("/voices/add/")) return new Response("{}");
      attempts += 1;
      return attempts === 1 ? new Response("{}", { status: 404 }) : new Response(Buffer.from("mp3"));
    });
    const input = { voiceId: "voz1234567", text: "Hola, esto es una prueba", publicOwnerId: "own1234567" };
    expect((await catalog.sample(input)).toString()).toBe("mp3");
    expect(calls.map((call) => call.url.split("?")[0]?.split("/").slice(-2).join("/"))).toEqual(["text-to-speech/voz1234567", "own1234567/voz1234567", "text-to-speech/voz1234567"]);
    const before = calls.length;
    await catalog.sample(input);
    expect(calls.length).toBe(before);
  });

  it("cuts a long text to the sample limit", async () => {
    const { catalog, calls } = catalogWith(() => new Response(Buffer.from("mp3")));
    await catalog.sample({ voiceId: "voz1234567", text: "a".repeat(900) });
    expect((calls[0]?.body as { text: string }).text).toBe(`${"a".repeat(300)}.`);
  });

  it("adds a library voice only when ElevenLabs does not know it, and says why when it cannot", async () => {
    const { catalog: other, calls: otherCalls } = catalogWith(() => new Response("{}", { status: 400 }));
    await expect(other.sample({ voiceId: "voz1234567", text: "Hola, probando", publicOwnerId: "own1234567" })).rejects.toMatchObject({ code: "not_found" });
    expect(otherCalls).toHaveLength(1);
    const { catalog: full } = catalogWith((url) => new Response("{}", { status: url.includes("/voices/add/") ? 422 : 404 }));
    await expect(full.sample({ voiceId: "voz1234567", text: "Hola, probando", publicOwnerId: "own1234567" })).rejects.toThrow(/cupo/);
    const { catalog: blocked } = catalogWith(() => new Response("{}", { status: 401 }));
    await expect(blocked.sample({ voiceId: "voz1234567", text: "Hola, probando" })).rejects.toMatchObject({ code: "permission" });
  });

  it("makes one request for two identical samples at once and stops at the daily limit", async () => {
    const { catalog, calls } = catalogWith(() => new Response(Buffer.from("mp3")));
    const input = { voiceId: "voz1234567", text: "Hola, probando una voz" };
    await Promise.all([catalog.sample(input), catalog.sample(input)]);
    expect(calls).toHaveLength(1);
    const long = { voiceId: "voz1234567" };
    const now = new Date("2026-12-23T12:00:00Z");
    for (let turn = 0; turn < 133; turn += 1) await catalog.sample({ ...long, text: `${turn} ${"a".repeat(296)}` }, now);
    await expect(catalog.sample({ ...long, text: "b".repeat(300) }, now)).rejects.toMatchObject({ code: "limit" });
    await expect(catalog.sample({ ...long, text: "al otro día sí" }, new Date("2026-12-24T12:00:00Z"))).resolves.toBeInstanceOf(Buffer);
  });
});
