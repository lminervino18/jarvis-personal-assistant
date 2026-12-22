import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { ElevenLabsEngine, elevenLabsQuota } from "./elevenlabs-tts.js";
import { OpenAiCompatibleStt } from "./openai-stt.js";
import { decodeWav, encodeWav, toBytes, toSamples } from "./pcm.js";
import { PiperEngine } from "./piper-tts.js";
import { createVoiceServices } from "./providers.js";
import { recoverRecordings } from "./recording-recovery.js";
import { RecordingVault } from "./recording-vault.js";
import { SpeechUnavailableError } from "./types.js";

const FORMAT_16K = { encoding: "pcm_s16le", sampleRate: 16000, channels: 1 } as const;
const idle = new AbortController();

function tone(sampleRate: number, seconds: number): Uint8Array {
  const samples = new Int16Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(5000 * Math.sin((2 * Math.PI * 300 * i) / sampleRate));
  return toBytes(samples);
}

async function collect(audio: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const parts: Uint8Array[] = [];
  for await (const part of audio) parts.push(part);
  return parts;
}

describe("OpenAiCompatibleStt", () => {
  function setup(respond: () => Response) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond();
    }) as unknown as typeof fetch;
    const stt = new OpenAiCompatibleStt({ provider: "groq", baseUrl: "https://stt.example/v1", model: "whisper-large-v3-turbo", apiKey: "secret-key", language: "es", fetch: fetcher });
    return { calls, stt };
  }

  it("uploads the captured turn as a WAV with model and language, and returns the transcript", async () => {
    const { calls, stt } = setup(() => Response.json({ text: "  ¿Qué hora es?  " }));
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    const audio = tone(16000, 1);
    capture.push(audio.subarray(0, 10001));
    capture.push(audio.subarray(10001));
    const result = await capture.finish();
    expect(result).toMatchObject({ text: "¿Qué hora es?", provider: "groq", audioMs: 1000 });
    const call = calls[0] as { url: string; init: RequestInit };
    expect(call.url).toBe("https://stt.example/v1/audio/transcriptions");
    expect((call.init.headers as Record<string, string>).authorization).toBe("Bearer secret-key");
    const form = call.init.body as FormData;
    expect(form.get("model")).toBe("whisper-large-v3-turbo");
    expect(form.get("language")).toBe("es");
    const wav = decodeWav(new Uint8Array(await (form.get("file") as Blob).arrayBuffer()));
    expect(wav.sampleRate).toBe(16000);
    expect(wav.pcm).toEqual(audio);
  });

  it("transcribes with the fallback provider when the first one keeps refusing", async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      return url.startsWith("https://stt.example") ? new Response("limit", { status: 429 }) : Response.json({ text: "hola desde el respaldo" });
    }) as unknown as typeof fetch;
    const stt = new OpenAiCompatibleStt({ provider: "groq", baseUrl: "https://stt.example/v1", model: "m", fetch: fetcher, fallback: { provider: "openai", baseUrl: "https://api.example/v1", model: "n", fetch: fetcher } });
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    capture.push(tone(16000, 1));
    expect(await capture.finish()).toMatchObject({ text: "hola desde el respaldo", provider: "openai" });
    expect(urls.at(-1)).toBe("https://api.example/v1/audio/transcriptions");
  });

  it("keeps the pauses on the main provider and falls back only for the final transcript or a file", async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      return url.startsWith("https://stt.example") ? new Response("limit", { status: 429 }) : Response.json({ text: "respaldo" });
    }) as unknown as typeof fetch;
    const stt = new OpenAiCompatibleStt({ provider: "groq", baseUrl: "https://stt.example/v1", model: "m", fetch: fetcher, fallback: { provider: "openai", baseUrl: "https://api.example/v1", model: "n", fetch: fetcher } });
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    capture.push(tone(16000, 1));
    await expect(capture.peek?.()).rejects.toThrow("status 429");
    const requests = urls.length;
    await expect(capture.peek?.()).rejects.toThrow("paused");
    expect(urls).toHaveLength(requests);
    expect(urls.every((url) => url.startsWith("https://stt.example"))).toBe(true);
    const file = { data: new Uint8Array([1, 2, 3]), mediaType: "audio/ogg", fileName: "nota.ogg" };
    expect(await stt.transcribeFile(file)).toBe("respaldo");
  });

  it("does not use the fallback for audio the provider cannot read, nor without one", async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => { urls.push(url); return new Response("bad", { status: 400 }); }) as unknown as typeof fetch;
    const file = { data: new Uint8Array([1]), mediaType: "audio/ogg", fileName: "a.ogg" };
    const withFallback = new OpenAiCompatibleStt({ provider: "groq", baseUrl: "https://stt.example/v1", model: "m", fetch: fetcher, fallback: { provider: "openai", baseUrl: "https://api.example/v1", model: "n", fetch: fetcher } });
    await expect(withFallback.transcribeFile(file)).rejects.toThrow("status 400");
    const alone = new OpenAiCompatibleStt({ provider: "groq", baseUrl: "https://stt.example/v1", model: "m", fetch: (async () => new Response("", { status: 429 })) as unknown as typeof fetch });
    await expect(alone.transcribeFile(file)).rejects.toThrow("status 429");
    expect(urls).toHaveLength(1);
  });

  it("says why the provider refused, with its own code and nothing else", async () => {
    const fetcher = (async () => Response.json({ error: { code: "insufficient_quota", type: "billing", message: "texto que no se copia" } }, { status: 429 })) as unknown as typeof fetch;
    const stt = new OpenAiCompatibleStt({ provider: "openai", baseUrl: "https://stt.example/v1", model: "m", fetch: fetcher });
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    capture.push(tone(16000, 1));
    await expect(capture.finish()).rejects.toThrow("openai transcription failed with status 429 (insufficient_quota)");
  });

  it("tries again after a server error instead of losing the audio", async () => {
    const answers = [new Response("", { status: 503 }), Response.json({ text: "hola" })];
    const { calls, stt } = setup(() => answers.shift() as Response);
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    capture.push(tone(16000, 1));
    expect((await capture.finish()).text).toBe("hola");
    expect(calls).toHaveLength(2);
  });

  it("transcribes a recording only from the given byte on", async () => {
    const { calls, stt } = setup(() => Response.json({ text: "cola" }));
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    const audio = tone(16000, 2);
    capture.push(audio);
    const result = await capture.peekFrom?.(32001);
    expect(result?.text).toBe("cola");
    const form = (calls[0] as { init: RequestInit }).init.body as FormData;
    const wav = decodeWav(new Uint8Array(await (form.get("file") as Blob).arrayBuffer()));
    expect(wav.pcm).toEqual(audio.subarray(32000));
  });

  it("does not retry a request the provider rejected", async () => {
    const { calls, stt } = setup(() => new Response("", { status: 400 }));
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    capture.push(tone(16000, 1));
    await expect(capture.finish()).rejects.toThrow(/400/);
    expect(calls).toHaveLength(1);
  });

  it("sends the vocabulary prompt and drops a transcript that only echoes it", async () => {
    const calls: RequestInit[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      calls.push(init);
      return Response.json({ text: "Charla con JARVIS en español rioplatense sobre WhatsApp." });
    }) as unknown as typeof fetch;
    const prompt = "Charla con JARVIS en español rioplatense sobre WhatsApp, Gmail, Instagram, la agenda y recordatorios.";
    const stt = new OpenAiCompatibleStt({ provider: "groq", baseUrl: "https://stt.example/v1", model: "m", language: "es", prompt, fetch: fetcher });
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    capture.push(tone(16000, 1));
    expect((await capture.finish()).text).toBe("");
    expect((calls[0]?.body as FormData).get("prompt")).toBe(prompt);
  });

  it("downsamples wideband captures to 16 kHz before uploading", async () => {
    const { calls, stt } = setup(() => Response.json({ text: "hola" }));
    const capture = stt.startCapture({ turnId: "t", format: { ...FORMAT_16K, sampleRate: 48000 }, signal: idle.signal });
    capture.push(tone(48000, 0.5));
    await capture.finish();
    const form = (calls[0] as { init: RequestInit }).init.body as FormData;
    const wav = decodeWav(new Uint8Array(await (form.get("file") as Blob).arrayBuffer()));
    expect(wav.sampleRate).toBe(16000);
    expect(Math.abs(toSamples(wav.pcm).length - 8000)).toBeLessThanOrEqual(2);
  });

  it("skips the request for captures too short to contain speech", async () => {
    const { calls, stt } = setup(() => Response.json({ text: "no" }));
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    capture.push(tone(16000, 0.05));
    expect((await capture.finish()).text).toBe("");
    expect(calls).toHaveLength(0);
  });

  it("fails without leaking the key when the provider rejects the request", async () => {
    const { stt } = setup(() => new Response("bad key secret-key", { status: 401 }));
    const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: idle.signal });
    capture.push(tone(16000, 1));
    const error = await capture.finish().catch((reason: Error) => reason);
    expect((error as Error).message).toBe("groq transcription failed with status 401");
  });
});

describe("ElevenLabsEngine", () => {
  it("requests PCM at the configured rate and streams the body as aligned chunks", async () => {
    let captured: { url: string; init: RequestInit } | undefined;
    const pcm = tone(24000, 0.2);
    const fetcher = (async (url: string, init: RequestInit) => {
      captured = { url, init };
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(pcm.subarray(0, 1001));
          controller.enqueue(pcm.subarray(1001));
          controller.close();
        },
      });
      return new Response(body);
    }) as unknown as typeof fetch;
    const engine = new ElevenLabsEngine({ apiKey: "k", voiceId: "voice 1", languageCode: "es", fetch: fetcher });
    const parts = await collect(engine.synthesize("Hola Loren.", { signal: idle.signal, previousText: "Buen día." }));
    expect(parts.reduce((sum, part) => sum + part.byteLength, 0)).toBe(pcm.byteLength);
    const request = captured as { url: string; init: RequestInit };
    expect(request.url).toBe("https://api.elevenlabs.io/v1/text-to-speech/voice%201/stream?output_format=pcm_24000");
    expect((request.init.headers as Record<string, string>)["xi-api-key"]).toBe("k");
    expect(JSON.parse(request.init.body as string)).toEqual({ text: "Hola Loren.", model_id: "eleven_flash_v2_5", language_code: "es", previous_text: "Buen día." });
    expect(engine.sampleRate).toBe(24000);
  });

  it("streams a reply over one socket: sentences flushed as they come, audio in order, closed with an empty text", async () => {
    const pcm = tone(24000, 0.1);
    const server = new WebSocketServer({ port: 0 });
    const received: unknown[] = [];
    let request: { url?: string; key?: string } = {};
    server.on("connection", (socket, upgrade) => {
      request = { url: upgrade.url, key: upgrade.headers["xi-api-key"] as string };
      socket.on("message", (data) => {
        const message = JSON.parse(String(data)) as { text: string; flush?: boolean };
        received.push(message);
        if (message.flush) socket.send(JSON.stringify({ audio: Buffer.from(pcm).toString("base64") }));
        if (message.text === "") socket.send(JSON.stringify({ audio: null, isFinal: true }));
      });
    });
    await new Promise((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    const engine = new ElevenLabsEngine({ apiKey: "k", voiceId: "voice 1", languageCode: "es", socketUrl: `ws://127.0.0.1:${port}` });
    const stream = engine.openStream(idle.signal);
    stream.send("Hola Loren.");
    stream.send("¿Todo bien?");
    stream.end();
    const parts = await collect(stream.audio);
    server.close();
    expect(parts.reduce((sum, part) => sum + part.byteLength, 0)).toBe(pcm.byteLength * 2);
    expect(request.key).toBe("k");
    expect(request.url).toBe("/v1/text-to-speech/voice%201/stream-input?model_id=eleven_flash_v2_5&output_format=pcm_24000&inactivity_timeout=120&language_code=es");
    expect(received).toEqual([{ text: " " }, { text: "Hola Loren. ", flush: true }, { text: "¿Todo bien? ", flush: true }, { text: "" }]);
  });

  it("throws on provider errors", async () => {
    const fetcher = (async () => new Response("quota", { status: 429 })) as unknown as typeof fetch;
    const engine = new ElevenLabsEngine({ apiKey: "k", voiceId: "v", fetch: fetcher });
    await expect(collect(engine.synthesize("Hola.", { signal: idle.signal, previousText: undefined }))).rejects.toThrow("status 429");
  });

  it("tells an exhausted quota apart, by request and over the socket, since only the owner can fix it", async () => {
    const body = JSON.stringify({ detail: { type: "invalid_request", code: "quota_exceeded", status: "quota_exceeded" } });
    const fetcher = (async () => new Response(body, { status: 401 })) as unknown as typeof fetch;
    const engine = new ElevenLabsEngine({ apiKey: "k", voiceId: "v", fetch: fetcher });
    const byRequest = collect(engine.synthesize("Hola.", { signal: idle.signal, previousText: undefined }));
    await expect(byRequest).rejects.toBeInstanceOf(SpeechUnavailableError);
    await expect(byRequest).rejects.toThrow("ElevenLabs se quedó sin créditos");

    const server = new WebSocketServer({ port: 0 });
    server.on("connection", (socket) => {
      socket.send(JSON.stringify({ message: "This request exceeds your quota.", error: "quota_exceeded", code: 1008 }));
      socket.close(1008, "quota");
    });
    await new Promise((resolve) => server.once("listening", resolve));
    const socketUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const stream = new ElevenLabsEngine({ apiKey: "k", voiceId: "v", socketUrl }).openStream(idle.signal);
    stream.send("Hola.");
    await expect(collect(stream.audio)).rejects.toBeInstanceOf(SpeechUnavailableError);
    server.close();
  });
});

describe("ElevenLabs voice check", () => {
  const probe = (respond: () => Response | Promise<Response>) => {
    const asked: { url: string; key: string | null }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      asked.push({ url, key: new Headers(init.headers).get("xi-api-key") });
      return respond();
    }) as unknown as typeof fetch;
    return { asked, check: () => elevenLabsQuota({ apiKey: "k", baseUrl: "https://el.example", fetch: fetcher })(idle.signal) };
  };
  const plan = (body: object) => () => Response.json(body);

  it("reads the characters left in the subscription", async () => {
    const left = probe(plan({ character_count: 900, character_limit: 10_000 }));
    expect(await left.check()).toEqual({ available: true });
    expect(left.asked).toEqual([{ url: "https://el.example/v1/user/subscription", key: "k" }]);
    expect(await probe(plan({ character_count: 9_990, character_limit: 10_000 })).check()).toEqual({ available: false, reason: "ElevenLabs se quedó sin créditos" });
    expect(await probe(plan({ character_count: 10_000, character_limit: 10_000, can_extend_character_limit: true, allowed_to_extend_character_limit: true })).check()).toEqual({ available: true });
  });

  it("says why when the key is rejected or the service is down, and does not guess when it cannot tell", async () => {
    const rejected = JSON.stringify({ detail: { status: "invalid_api_key" } });
    expect(await probe(() => new Response(rejected, { status: 401 })).check()).toEqual({ available: false, reason: "ElevenLabs rechazó la clave de la API" });
    expect(await probe(() => new Response("", { status: 503 })).check()).toEqual({ available: false, reason: "ElevenLabs no responde" });
    expect(await probe(() => Promise.reject(new Error("offline"))).check()).toEqual({ available: false, reason: "ElevenLabs no responde" });
    const scoped = JSON.stringify({ detail: { status: "missing_permissions" } });
    expect(await probe(() => new Response(scoped, { status: 401 })).check()).toBeUndefined();
    expect(await probe(plan({ tier: "free" })).check()).toBeUndefined();
  });

  it("treats a rejected key as a voice only the owner can bring back", async () => {
    const fetcher = (async () => new Response(JSON.stringify({ detail: { status: "invalid_api_key" } }), { status: 401 })) as unknown as typeof fetch;
    const engine = new ElevenLabsEngine({ apiKey: "k", voiceId: "v", fetch: fetcher });
    await expect(collect(engine.synthesize("Hola.", { signal: idle.signal, previousText: undefined }))).rejects.toBeInstanceOf(SpeechUnavailableError);
  });
});

describe("PiperEngine", () => {
  it("posts the sentence, strips the WAV header and slices the PCM", async () => {
    const pcm = tone(22050, 0.35);
    let captured: { url: string; init: RequestInit } | undefined;
    const fetcher = (async (url: string, init: RequestInit) => {
      captured = { url, init };
      return new Response(encodeWav(pcm, 22050));
    }) as unknown as typeof fetch;
    const engine = new PiperEngine({ baseUrl: "http://piper:5000", fetch: fetcher });
    const parts = await collect(engine.synthesize("Hola Loren.", { signal: idle.signal, previousText: undefined }));
    expect(parts.length).toBeGreaterThan(1);
    expect(Uint8Array.from(parts.flatMap((part) => [...part]))).toEqual(pcm);
    const request = captured as { url: string; init: RequestInit };
    expect(request.url).toBe("http://piper:5000/synthesize");
    expect(JSON.parse(request.init.body as string)).toEqual({ text: "Hola Loren." });
  });

  it("refuses a voice whose rate differs from the configured one", async () => {
    const fetcher = (async () => new Response(encodeWav(tone(16000, 0.1), 16000))) as unknown as typeof fetch;
    const engine = new PiperEngine({ baseUrl: "http://piper:5000", fetch: fetcher });
    await expect(collect(engine.synthesize("Hola.", { signal: idle.signal, previousText: undefined }))).rejects.toThrow("16000 Hz");
  });
});

describe("createVoiceServices", () => {
  const options = { allowFixtures: true };

  it("stays text-only by default", () => {
    const { stt, tts, warnings } = createVoiceServices({}, options);
    expect([stt.available(), tts.available(), warnings]).toEqual([false, false, []]);
  });

  it("builds fixture, Groq, ElevenLabs and Piper providers from the environment", () => {
    expect(createVoiceServices({ STT_PROVIDER: "fixture", TTS_PROVIDER: "fixture" }, options)).toMatchObject({ stt: { provider: "fixture" }, tts: { provider: "fixture" } });
    expect(createVoiceServices({ STT_PROVIDER: "groq", GROQ_API_KEY: "k" }, options).stt.provider).toBe("groq");
    expect(createVoiceServices({ STT_PROVIDER: "faster-whisper", FASTER_WHISPER_URL: "http://fw:8000/v1" }, options).stt.provider).toBe("faster-whisper");
    expect(createVoiceServices({ TTS_PROVIDER: "elevenlabs", ELEVENLABS_API_KEY: "k", ELEVENLABS_VOICE_ID: "v" }, options).tts.provider).toBe("elevenlabs");
    expect(createVoiceServices({ TTS_PROVIDER: "piper", PIPER_URL: "http://piper:5000" }, options).tts.provider).toBe("piper");
  });

  it("keeps Piper only as the voice of calls beside ElevenLabs", () => {
    const both = createVoiceServices({ TTS_PROVIDER: "elevenlabs", ELEVENLABS_API_KEY: "k", ELEVENLABS_VOICE_ID: "v", PIPER_URL: "http://piper:5000" }, options);
    expect([both.tts.provider, both.callFallback?.provider]).toEqual(["elevenlabs", "piper"]);
    expect(createVoiceServices({ TTS_PROVIDER: "elevenlabs", ELEVENLABS_API_KEY: "k", ELEVENLABS_VOICE_ID: "v" }, options).callFallback).toBeUndefined();
  });

  it("falls back to unavailable with a warning when settings are missing or fixtures are forbidden", () => {
    const missing = createVoiceServices({ STT_PROVIDER: "groq", TTS_PROVIDER: "elevenlabs", ELEVENLABS_API_KEY: "k" }, options);
    expect([missing.stt.available(), missing.tts.available(), missing.warnings]).toEqual([
      false,
      false,
      ["STT_PROVIDER=groq needs GROQ_API_KEY", "TTS_PROVIDER=elevenlabs needs ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID"],
    ]);
    const production = createVoiceServices({ STT_PROVIDER: "fixture", TTS_PROVIDER: "fixture" }, { allowFixtures: false });
    expect([production.stt.available(), production.tts.available(), production.warnings]).toEqual([
      false,
      false,
      ["STT_PROVIDER=fixture is not allowed in production", "TTS_PROVIDER=fixture is not allowed in production"],
    ]);
  });

  it("allows the test voice only in development", () => {
    expect(createVoiceServices({ VOICE_DEV_FALLBACK: "1" }, options).testVoice).toBe(true);
    expect(createVoiceServices({}, options).testVoice).toBe(false);
    const production = createVoiceServices({ VOICE_DEV_FALLBACK: "1" }, { allowFixtures: false });
    expect([production.testVoice, production.warnings]).toEqual([false, ["VOICE_DEV_FALLBACK=1 is not allowed in production"]]);
  });

  it("rejects an invalid provider name or intensity", () => {
    expect(() => createVoiceServices({ TTS_PROVIDER: "azure" }, options)).toThrow();
    expect(() => createVoiceServices({ VOICE_ROBOTIC_INTENSITY: "3" }, options)).toThrow();
  });
});

describe("recordings that cannot be transcribed", () => {
  it("keeps the audio when no provider can transcribe it, once, and forgets it when a retry works", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-vault-"));
    try {
      const vault = new RecordingVault(dir);
      let works = false;
      const fetcher = (async () => (works ? Response.json({ text: "hola" }) : new Response("limit", { status: 429 }))) as unknown as typeof fetch;
      const stt = new OpenAiCompatibleStt({ provider: "groq", baseUrl: "https://stt.example/v1", model: "m", fetch: fetcher, recordings: vault });
      const audio = tone(16000, 1);
      for (let i = 0; i < 2; i++) {
        const capture = stt.startCapture({ turnId: `t${i}`, format: FORMAT_16K, signal: idle.signal });
        capture.push(audio);
        await expect(capture.finish()).rejects.toThrow("status 429");
      }
      expect(vault.pending()).toHaveLength(1);
      expect(decodeWav(vault.audio(vault.pending()[0]!.id)!).pcm).toEqual(audio);
      works = true;
      const capture = stt.startCapture({ turnId: "t3", format: FORMAT_16K, signal: idle.signal });
      capture.push(audio);
      expect((await capture.finish()).text).toBe("hola");
      expect(vault.pending()).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("transcribes the waiting recordings later and tells the owner, and keeps one that still fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-vault-"));
    try {
      const vault = new RecordingVault(dir);
      vault.save(tone(16000, 1), 16000);
      const queued: { kind: string; payload: unknown }[] = [];
      const outbox = { enqueue: (entry: { kind: string; payload: unknown }) => queued.push(entry) } as never;
      const log = { warn: () => undefined, info: () => undefined };
      const failing = await recoverRecordings({ vault, transcribe: async () => { throw new Error("status 429"); }, outbox, timezone: "UTC", log });
      expect(failing).toBe(0);
      expect(vault.pending()).toHaveLength(1);
      const recovered = await recoverRecordings({ vault, transcribe: async () => "  texto recuperado ", outbox, timezone: "UTC", log });
      expect(recovered).toBe(1);
      expect(vault.pending()).toHaveLength(0);
      expect(queued.map((entry) => entry.kind)).toEqual(["push", "chat_message"]);
      expect(JSON.stringify(queued[1]?.payload)).toContain("texto recuperado");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("forgets a transcribed recording after a month and never a waiting one, and tries the least tried first", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-vault-"));
    try {
      let now = new Date("2026-12-01T10:00:00Z");
      const vault = new RecordingVault(dir, () => now);
      vault.save(tone(16000, 1), 16000);
      vault.save(tone(16000, 2), 16000);
      const [first, second] = vault.pending();
      vault.failed(first!.id);
      expect(vault.pending().map((item) => item.id)).toEqual([second!.id, first!.id]);
      vault.complete(second!.id, "listo");
      now = new Date("2027-02-01T10:00:00Z");
      vault.purge();
      expect(vault.audio(second!.id)).toBeUndefined();
      expect(vault.audio(first!.id)).toBeDefined();
      expect(new RecordingVault(dir).pending().map((item) => item.id)).toEqual([first!.id]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("saves high sample rate audio at 16 kHz and skips a recording that was cancelled", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-vault-"));
    try {
      const vault = new RecordingVault(dir);
      expect(vault.save(tone(48000, 1), 48000)).toBe(true);
      expect(decodeWav(vault.audio(vault.pending()[0]!.id)!).sampleRate).toBe(16000);
      const fetcher = (async () => new Response("limit", { status: 429 })) as unknown as typeof fetch;
      const stt = new OpenAiCompatibleStt({ provider: "groq", baseUrl: "https://stt.example/v1", model: "m", fetch: fetcher, recordings: new RecordingVault(join(dir, "other")) });
      const cancelled = new AbortController();
      const capture = stt.startCapture({ turnId: "t", format: FORMAT_16K, signal: cancelled.signal });
      capture.push(tone(16000, 1));
      cancelled.abort();
      await expect(capture.finish()).rejects.toThrow();
      expect(new RecordingVault(join(dir, "other")).pending()).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
