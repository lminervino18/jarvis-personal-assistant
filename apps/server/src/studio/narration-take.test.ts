import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Narrator, expressiveSettings, quietSpans, sliceBounds } from "../videos/narrator.js";
import { encodeWav, toBytes } from "../voice/pcm.js";
import { startsOrEndsCut } from "./speech-check.js";
import { StudioVoices } from "./voice.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-take-"));
  dirs.push(dir);
  return dir;
};

describe("sliceBounds", () => {
  const words = [
    { text: "Hola", startMs: 100, endMs: 400 },
    { text: "Loren.", startMs: 450, endMs: 900 },
    { text: "Todo", startMs: 1500, endMs: 1800 },
    { text: "bien.", startMs: 1850, endMs: 2300 },
  ];

  it("cuts each stretch around its own words and never past the middle of the silence next to it", () => {
    const [first, second] = sliceBounds(words, [2, 2], 2600);
    expect(first).toMatchObject({ fromMs: 30, toMs: 1040 });
    expect(second).toMatchObject({ fromMs: 1430, toMs: 2440 });
    expect(first!.toMs).toBeLessThanOrEqual(second!.fromMs);
  });

  it("splits a short silence in half", () => {
    const close = [
      { text: "a.", startMs: 0, endMs: 500 },
      { text: "b.", startMs: 600, endMs: 1000 },
    ];
    const [one, two] = sliceBounds(close, [1, 1], 1200);
    expect(one!.toMs).toBe(550);
    expect(two!.fromMs).toBe(550);
  });
});

describe("the real silences of a take", () => {
  const tone = (ms: number, level: number) => Array.from({ length: ms * 24 }, (_, i) => Math.round(Math.sin(i / 6) * level));
  const samples = Int16Array.from([...tone(100, 0), ...tone(900, 8000), ...tone(300, 20), ...tone(800, 8000), ...tone(200, 0)]);

  it("finds them against how loud the voice is", () => {
    expect(quietSpans(samples, 24000)).toEqual([{ fromMs: 0, toMs: 100 }, { fromMs: 1000, toMs: 1300 }, { fromMs: 2100, toMs: 2300 }]);
  });

  it("tells a stretch cut in the middle of a sound from one that ends in silence", () => {
    const saved = (name: string, piece: Int16Array) => {
      const path = join(temp(), name);
      writeFileSync(path, encodeWav(toBytes(piece), 24000));
      return path;
    };
    expect(startsOrEndsCut(saved("bien.wav", samples.slice(50 * 24, 1100 * 24)))).toBe(false);
    expect(startsOrEndsCut(saved("cortada.wav", samples.slice(50 * 24, 900 * 24)))).toBe(true);
    expect(startsOrEndsCut(saved("tarde.wav", samples.slice(300 * 24, 1100 * 24)))).toBe(true);
  });

  it("cuts there although the reported times fall on the voice", () => {
    const words = [{ text: "uno.", startMs: 150, endMs: 850 }, { text: "Dos.", startMs: 890, endMs: 1900 }];
    const [one, two] = sliceBounds(words, [1, 1], 2300, quietSpans(samples, 24000));
    expect(one).toMatchObject({ fromMs: 30, toMs: 1140 });
    expect(two).toMatchObject({ fromMs: 1230, toMs: 2240 });
  });
});

describe("Narrator.narrateScript", () => {
  const text = "Hola Loren. Todo bien.";
  const characters = [...text];
  const starts = characters.map((_, i) => i * 0.1);
  const ends = characters.map((_, i) => i * 0.1 + 0.08);

  function narrator(bodies: Record<string, unknown>[], model = "eleven_v3") {
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      const pcm = new Int16Array(24000 * 3).fill(1000);
      return new Response(JSON.stringify({ audio_base64: Buffer.from(pcm.buffer).toString("base64"), alignment: { characters, character_start_times_seconds: starts, character_end_times_seconds: ends } }));
    }) as typeof fetch;
    return new Narrator({ apiKey: "k", voiceId: "v", model, languageCode: "es", effectIntensity: 0, voiceSettings: expressiveSettings(model), fetch: fakeFetch }, temp());
  }

  it("asks once for the whole script and hands back one tight stretch per text", async () => {
    const bodies: Record<string, unknown>[] = [];
    const takes = await narrator(bodies).narrateScript([{ text: "Hola Loren." }, { text: "Todo bien." }]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ text, model_id: "eleven_v3", voice_settings: { stability: 0.5 } });
    expect(takes).toHaveLength(2);
    expect(takes[0]!.words.map((word) => word.text)).toEqual(["Hola", "Loren."]);
    expect(takes[1]!.words.map((word) => word.text)).toEqual(["Todo", "bien."]);
    expect(takes[0]!.words[0]!.startMs).toBeLessThan(100);
    expect(takes[1]!.words[0]!.startMs).toBeLessThan(100);
    expect(takes[0]!.durationMs).toBeGreaterThan(takes[0]!.words[1]!.endMs);
  });

  it("ends a text without a stop with one so the voice lets its tone fall", async () => {
    const bodies: Record<string, unknown>[] = [];
    await narrator(bodies).narrateScript([{ text: "Hola Loren" }, { text: "Todo bien" }]).catch(() => undefined);
    expect(bodies[0]).toMatchObject({ text: "Hola Loren. Todo bien." });
  });

  it("keeps the comma of a phrase that goes on in the next scene", async () => {
    const bodies: Record<string, unknown>[] = [];
    await narrator(bodies).narrateScript([{ text: "Hola Loren," }, { text: "Todo bien" }]).catch(() => undefined);
    expect(bodies[0]).toMatchObject({ text: "Hola Loren, Todo bien." });
  });

  it("sends v4 only the settings it has", async () => {
    const bodies: Record<string, unknown>[] = [];
    await narrator(bodies, "eleven_v4").narrateScript([{ text: "Hola Loren." }, { text: "Todo bien." }]);
    expect(bodies[0]).toMatchObject({ model_id: "eleven_v4", language_code: "es" });
    expect(Object.keys(bodies[0]!.voice_settings as object).sort()).toEqual(["similarity_boost", "stability"]);
  });

  it("refuses a take whose words do not match the script", async () => {
    await expect(narrator([]).narrateScript([{ text: "Uno" }, { text: "dos tres cuatro cinco" }])).rejects.toThrow("does not match");
  });
});

describe("StudioVoices", () => {
  it("prefers v3 and keeps multilingual v2 as the one to fall back to", async () => {
    const urls: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { model_id: string };
      urls.push(body.model_id);
      if (body.model_id === "eleven_v3") return new Response("nope", { status: 500 });
      const characters = [..."Hola."];
      return new Response(JSON.stringify({ audio_base64: Buffer.from(new Int16Array(2400).buffer).toString("base64"), alignment: { characters, character_start_times_seconds: characters.map((_, i) => i * 0.01), character_end_times_seconds: characters.map((_, i) => i * 0.01 + 0.01) } }));
    }) as typeof fetch;
    try {
      const voices = new StudioVoices({ elevenLabs: { apiKey: "k", voiceId: "v", model: "eleven_v3", fallbackModel: "eleven_multilingual_v2", languageCode: "es", roboticIntensity: 0.4 } }, temp());
      const takes = await voices.choose("natural")!.narrateScript([{ text: "Hola." }]);
      expect(takes).toHaveLength(1);
      expect(urls).toEqual(["eleven_v3", "eleven_multilingual_v2"]);
    } finally {
      globalThis.fetch = real;
    }
  });
});
