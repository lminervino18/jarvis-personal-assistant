import { CallLog } from "./call-log.js";
import type { BuildHandlers } from "../ws/client-connection.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BinaryFrameKind, builtinTools, decodeAudioFrame, encodeAudioFrame, type AudioFormat, type ModelRuntime, type ServerMessage } from "@jarvis/contracts";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { buildApp } from "../app.js";
import { hashPassword } from "../auth/password.js";
import { loadConfig } from "../config.js";
import { ConversationStore } from "../conversation/conversation-store.js";
import { ConversationHub } from "../conversation/hub.js";
import { ConversationOrchestrator } from "../conversation/orchestrator.js";
import { TurnToolRegistry } from "../conversation/turn-tool-registry.js";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { BuildChatService } from "../build-chat/build-chat-service.js";
import { BuildChatStore } from "../build-chat/build-chat-store.js";
import { BuildWatch } from "../build-chat/build-watch.js";
import { TaskStore } from "../tasks/task-store.js";
import { ScriptedRuntime } from "../runtime/scripted-runtime.js";
import { loadAssistantContext } from "../runtime/system-prompt.js";
import { allTools } from "../tools/index.js";
import { AckLibrary } from "./acknowledgment.js";
import { EngineTextToSpeech } from "./engine-tts.js";
import { FixtureSpeechEngine, FixtureStt, type FixtureEngineOptions } from "./fixture-providers.js";
import { toBytes } from "./pcm.js";
import { SpeechUnavailableError, type SpeechToTextService } from "./types.js";
import type { VoiceProbe } from "./voice-health.js";

const PASSWORD = "correct horse battery staple";
const passwordHash = await hashPassword(PASSWORD);
const assistantDir = resolve(import.meta.dirname, "../../../../assistant");
const MIC_FORMAT: AudioFormat = { encoding: "pcm_s16le", sampleRate: 16000, channels: 1 };
const SPEAKER_FORMAT: AudioFormat = { encoding: "pcm_s16le", sampleRate: 22050, channels: 1 };
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startServer(
  engineOptions: FixtureEngineOptions = {},
  reply = "Son las diez de la noche. Algo más en lo que te ayude?",
  overrides: { stt?: SpeechToTextService; runtime?: ModelRuntime; acknowledgeAfterMs?: number; acks?: AckLibrary; build?: BuildHandlers; probe?: VoiceProbe; testVoice?: boolean; callFallback?: boolean } = {},
) {
  const dataDir = mkdtempSync(join(tmpdir(), "jarvis-voice-test-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const config = loadConfig({ NODE_ENV: "test", DATA_DIR: dataDir, PORT: "8080", PUBLIC_ORIGIN: "http://localhost:5173", OWNER_PASSWORD_HASH: passwordHash, LOG_LEVEL: "fatal" });
  const db = openMigratedDatabase(config.dbPath);
  const store = new ConversationStore(db);
  const hub = new ConversationHub();
  const logger = pino({ level: "silent" });
  const engine = new FixtureSpeechEngine(engineOptions);
  const app = await buildApp({
    config,
    logger,
    db,
    store,
    hub,
    assistantContext: () =>
      loadAssistantContext({
        instructionsPath: join(assistantDir, "CLAUDE.md"),
        privateProfilePath: join(dataDir, "memory", "loren.md"),
        exampleProfilePath: join(assistantDir, "loren.example.md"),
        allowExampleProfile: true,
        ownerDisplayName: "Alex",
        timezone: config.timezone,
      }),
    calls: new CallLog(db),
    ...(overrides.callFallback ? { callFallbackTts: new EngineTextToSpeech({ provider: "piper", engine: new FixtureSpeechEngine(engineOptions), effectIntensity: 0 }) } : {}),
    testVoice: overrides.testVoice,
    build: overrides.build,
    stt: overrides.stt ?? new FixtureStt({ transcript: "¿Qué hora es?", partials: ["¿Qué"] }),
    tts: new EngineTextToSpeech({ provider: "fixture", engine, effectIntensity: 0.15, ...(overrides.acks ? { acks: overrides.acks } : {}), ...(overrides.probe ? { probe: overrides.probe } : {}) }),
    orchestrator: new ConversationOrchestrator({
      store,
      hub,
      runtime: overrides.runtime ?? new ScriptedRuntime(() => ({ text: reply })),
      toolRegistry: new TurnToolRegistry(),
      services: { db, timezone: config.timezone, backupRetentionDays: 30, statusSources: [] },
      tools: allTools,
      builtinTools,
      ownerName: "Alex",
      sessionMaxTurns: 40,
      log: logger,
      ...(overrides.acknowledgeAfterMs !== undefined ? { acknowledgeAfterMs: overrides.acknowledgeAfterMs } : {}),
    }),
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  cleanups.push(async () => {
    await app.close();
    db.close();
  });
  return { db, engine, hub, port: typeof address === "object" && address ? address.port : 0 };
}

async function login(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:5173" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  return (response.headers.get("set-cookie") ?? "").split(";")[0] as string;
}

class VoiceClient {
  readonly messages: ServerMessage[] = [];
  readonly frames: { turnId: string; bytes: number; at: number }[] = [];

  constructor(readonly socket: WebSocket) {
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        const frame = decodeAudioFrame(new Uint8Array(data as Buffer));
        this.frames.push({ turnId: frame.turnId, bytes: frame.payload.byteLength, at: this.messages.length });
        return;
      }
      this.messages.push(JSON.parse(data.toString()) as ServerMessage);
    });
  }

  static async connect(port: number): Promise<VoiceClient> {
    const cookie = await login(port);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: "http://localhost:5173" } });
    await new Promise<void>((resolveOpen, reject) => {
      socket.once("open", () => resolveOpen());
      socket.once("error", reject);
    });
    const client = new VoiceClient(socket);
    cleanups.push(() => socket.close());
    return client;
  }

  send(message: object): void {
    this.socket.send(JSON.stringify(message));
  }

  async waitFor<T extends ServerMessage["type"]>(type: T, predicate: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const found = this.messages.find((m) => m.type === type && predicate(m as Extract<ServerMessage, { type: T }>));
      if (found) return found as Extract<ServerMessage, { type: T }>;
      await new Promise((resolveTick) => setTimeout(resolveTick, 5));
    }
    throw new Error(`timeout waiting for ${type}`);
  }

  async hello() {
    this.send({ type: "hello", protocol: 1, client: { kind: "web", version: "test" }, audio: { input: [MIC_FORMAT], output: [MIC_FORMAT, SPEAKER_FORMAT] } });
    return this.waitFor("ready");
  }

  begin(conversationId: string, turnId: string, extra: object = {}): void {
    this.send({ type: "audio.begin", conversationId, turnId, format: MIC_FORMAT, replyMode: "voice", ...extra });
  }

  sendFrames(turnId: string, seconds: number): void {
    const chunk = toBytes(new Int16Array(MIC_FORMAT.sampleRate * 0.1).fill(1000));
    for (let i = 0; i < seconds * 10; i++) this.socket.send(encodeAudioFrame(BinaryFrameKind.micAudio, turnId, chunk));
  }

  speak(conversationId: string, turnId: string, seconds = 1, purpose?: "dictation"): void {
    this.send({ type: "audio.begin", conversationId, turnId, format: MIC_FORMAT, replyMode: "voice", ...(purpose ? { purpose } : {}) });
    const chunk = toBytes(new Int16Array(MIC_FORMAT.sampleRate * 0.1).fill(1000));
    for (let i = 0; i < seconds * 10; i++) this.socket.send(encodeAudioFrame(BinaryFrameKind.micAudio, turnId, chunk));
    this.send({ type: "audio.end", turnId });
  }
}

describe("voice over the WebSocket with fixture providers", () => {
  it("transcribes a spoken turn, answers by voice and tags every frame with the turn id", async () => {
    const { db, engine, port } = await startServer({ msPerChar: 15 });
    const client = await VoiceClient.connect(port);
    const ready = await client.hello();
    expect(ready.capabilities).toMatchObject({ stt: true, tts: true, ttsProvider: "fixture", outputFormat: SPEAKER_FORMAT });

    const turnId = crypto.randomUUID();
    client.speak(ready.conversationId, turnId);
    const partial = await client.waitFor("transcript", (m) => !m.final);
    const final = await client.waitFor("transcript", (m) => m.final);
    expect([partial.text, final.text]).toEqual(["¿Qué", "¿Qué hora es?"]);
    const begin = await client.waitFor("audio.begin", (m) => m.turnId === turnId);
    expect(begin).toMatchObject({ format: SPEAKER_FORMAT, processed: true });
    const end = await client.waitFor("audio.end", (m) => m.turnId === turnId);
    expect(end.reason).toBe("complete");
    await client.waitFor("turn.end", (m) => m.turnId === turnId);

    expect(client.frames.length).toBeGreaterThan(0);
    expect(client.frames.every((frame) => frame.turnId === turnId)).toBe(true);
    const beginIndex = client.messages.indexOf(begin);
    const endIndex = client.messages.indexOf(end);
    expect(client.frames.every((frame) => frame.at > beginIndex && frame.at <= endIndex)).toBe(true);
    expect(engine.spoken).toEqual(["Son las diez de la noche.", "Algo más en lo que te ayude?"]);

    const row = db.prepare("SELECT stt_ms, first_text_ms, first_audio_ms FROM turns WHERE id = ?").get(turnId) as Record<string, number | null>;
    expect(row.stt_ms).not.toBeNull();
    expect(row.first_audio_ms as number).toBeGreaterThanOrEqual(row.first_text_ms as number);
  });

  it("closes the turn at a pause at once after a short answer, without waiting for more silence", async () => {
    const stt = new FixtureStt({ transcript: "Dale." });
    const { db, port } = await startServer({}, undefined, { stt });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId);
    client.sendFrames(turnId, 1);
    const pausedAt = Date.now();
    client.send({ type: "audio.pause", turnId });
    const final = await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    expect(final.text).toBe("Dale.");
    expect(Date.now() - pausedAt).toBeLessThan(400);
    await client.waitFor("turn.end", (m) => m.turnId === turnId && m.status === "completed");
    expect(db.prepare("SELECT endpoint_reason FROM turns WHERE id = ?").pluck().get(turnId)).toBe("complete");
  });

  it("does not take Whisper's full stop at a pause as the end, and keeps one turn when the owner goes on", async () => {
    const second = MIC_FORMAT.sampleRate * 2;
    const stt = new FixtureStt({ transcript: (bytes) => (bytes <= second * 1.2 ? "Buscame el vuelo." : "Buscame el vuelo a Córdoba el martes.") });
    const scripted = new ScriptedRuntime(() => ({ text: "Te busco opciones." }));
    const { port } = await startServer({}, undefined, { stt, runtime: scripted });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId);
    client.sendFrames(turnId, 1);
    client.send({ type: "audio.pause", turnId, tentative: true });
    client.send({ type: "audio.pause", turnId });
    await new Promise((resolveTick) => setTimeout(resolveTick, 300));
    expect(client.messages.some((m) => m.type === "transcript" && m.turnId === turnId)).toBe(false);
    client.send({ type: "audio.resume", turnId });
    await new Promise((resolveTick) => setTimeout(resolveTick, 400));
    expect(client.messages.some((m) => m.type === "transcript" && m.turnId === turnId)).toBe(false);
    client.sendFrames(turnId, 1);
    client.send({ type: "audio.pause", turnId });
    const final = await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    expect(final.text).toBe("Buscame el vuelo a Córdoba el martes.");
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect(scripted.calls.map((call) => call.text.split("\n\n").at(-1))).toEqual(["Buscame el vuelo a Córdoba el martes."]);
  });

  it("reuses the transcription started at the tentative pause, so the real pause decides at once", async () => {
    let peeks = 0;
    let resolvePeek!: () => void;
    const peekCompleted = new Promise<void>((resolve) => { resolvePeek = resolve; });
    const fixture = new FixtureStt({ transcript: "¿Qué hora es?", latencyMs: 150 });
    const stt: SpeechToTextService = {
      provider: "fixture",
      available: () => true,
      startCapture: (options) => {
        const capture = fixture.startCapture(options);
        return { ...capture, peek: async () => {
          peeks++;
          try { return await capture.peek!(); }
          finally { resolvePeek(); }
        } };
      },
    };
    const { port } = await startServer({}, undefined, { stt });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId);
    client.sendFrames(turnId, 1);
    client.send({ type: "audio.pause", turnId, tentative: true });
    await peekCompleted;
    client.send({ type: "audio.pause", turnId });
    await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    expect(peeks).toBe(1);
  });

  it("waits through a pause when the sentence hangs, and keeps it as one turn when the owner goes on", async () => {
    const second = MIC_FORMAT.sampleRate * 2;
    const stt = new FixtureStt({ transcript: (bytes) => (bytes <= second * 1.2 ? "Quiero que..." : "Quiero que revises el correo.") });
    const scripted = new ScriptedRuntime(() => ({ text: "Dale, lo reviso." }));
    const { port } = await startServer({}, undefined, { stt, runtime: scripted });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId);
    client.sendFrames(turnId, 1);
    client.send({ type: "audio.pause", turnId });
    await new Promise((resolveTick) => setTimeout(resolveTick, 400));
    expect(client.messages.some((m) => m.type === "transcript" && m.turnId === turnId)).toBe(false);
    client.send({ type: "audio.resume", turnId });
    client.sendFrames(turnId, 1);
    client.send({ type: "audio.pause", turnId });
    const final = await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    expect(final.text).toBe("Quiero que revises el correo.");
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect(scripted.calls.map((call) => call.text.split("\n\n").at(-1))).toEqual(["Quiero que revises el correo."]);
  });

  it("takes the words from the iPhone when it transcribes, closing at its pause and ending with its text", async () => {
    const fixture = new FixtureStt({ transcript: "lo que transcribiría el server" });
    let transcribed = 0;
    const stt: SpeechToTextService = {
      provider: "fixture",
      available: () => true,
      startCapture: (options) => {
        const capture = fixture.startCapture(options);
        return { ...capture, peek: () => (transcribed++, capture.peek!()), finish: () => (transcribed++, capture.finish()) };
      },
    };
    const scripted = new ScriptedRuntime(() => ({ text: "Listo, a las siete." }));
    const { db, port } = await startServer({}, undefined, { stt, runtime: scripted });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId, { transcriber: "device" });
    client.sendFrames(turnId, 1);
    client.send({ type: "audio.pause", turnId });
    client.send({ type: "audio.transcript", turnId, text: "Poneme una alarma a las siete.", audioMs: 1000 });
    const final = await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    expect(final.text).toBe("Poneme una alarma a las siete.");
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect(scripted.calls.map((call) => call.text.split("\n\n").at(-1))).toEqual(["Poneme una alarma a las siete."]);
    expect(db.prepare("SELECT stt_ms FROM turns WHERE id = ?").pluck().get(turnId)).not.toBeNull();
    expect(transcribed).toBe(0);
  });

  it("transcribes on the server when the iPhone's text never comes", async () => {
    const stt = new FixtureStt({ transcript: "¿Qué hora es?" });
    const { port } = await startServer({}, undefined, { stt });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId, { transcriber: "device" });
    client.sendFrames(turnId, 1);
    client.send({ type: "audio.end", turnId, reason: "manual" });
    const final = await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    expect(final.text).toBe("¿Qué hora es?");
  });

  it("keeps the reply playing when the owner only says a backchannel over it", async () => {
    const stt = new FixtureStt({ transcript: "Ajá." });
    const scripted = new ScriptedRuntime(() => ({ text: "No debería correr." }));
    const { port } = await startServer({}, undefined, { stt, runtime: scripted });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId, { duringPlayback: true });
    client.sendFrames(turnId, 0.4);
    client.send({ type: "audio.pause", turnId });
    expect(await client.waitFor("turn.end", (m) => m.turnId === turnId)).toMatchObject({ status: "cancelled" });
    expect(scripted.calls).toHaveLength(0);
    expect(client.messages.some((m) => m.type === "state" && m.state === "transcribing" && m.turnId === turnId)).toBe(false);
  });

  it("waits only a short while after a full stop, and never closes a hanging sentence early", async () => {
    const stt = new FixtureStt({ transcript: "Pasame el de." });
    const { db, port } = await startServer({}, undefined, { stt });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId);
    client.sendFrames(turnId, 1);
    const pausedAt = Date.now();
    client.send({ type: "audio.pause", turnId });
    await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    const waited = Date.now() - pausedAt;
    expect(waited).toBeGreaterThanOrEqual(450);
    expect(waited).toBeLessThan(1200);
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect(db.prepare("SELECT endpoint_reason FROM turns WHERE id = ?").pluck().get(turnId)).toBe("short");
  });

  it("logs a call cut by a lost connection, with the utterances that became turns", async () => {
    const { db, port } = await startServer();
    const client = await VoiceClient.connect(port);
    const ready = await client.hello();
    client.send({ type: "call.state", active: true });
    const turnId = crypto.randomUUID();
    client.speak(ready.conversationId, turnId);
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    client.socket.close();
    await vi.waitFor(() =>
      expect(db.prepare("SELECT end_reason, utterances, turns, other_voices, unverified FROM voice_calls").all()).toEqual([{ end_reason: "disconnected", utterances: 1, turns: 1, other_voices: 0, unverified: 0 }]),
    );
  });

  it("only transcribes a dictation: no turn, no state change, nothing stored", async () => {
    const { db, port } = await startServer();
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId, 1, "dictation");
    const final = await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    expect(final.text).toBe("¿Qué hora es?");
    await new Promise((resolveTick) => setTimeout(resolveTick, 100));
    expect(client.messages.some((m) => (m.type === "state" || m.type === "turn.end") && "turnId" in m && m.turnId === turnId)).toBe(false);
    expect(db.prepare("SELECT count(*) AS n FROM turns WHERE id = ?").get(turnId)).toEqual({ n: 0 });
  });

  it("shows partial text while a long dictation is still going", async () => {
    const { port } = await startServer();
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId, 1, "dictation");
    const partial = await client.waitFor("transcript", (m) => !m.final && m.turnId === turnId);
    expect(partial.text).toBeTruthy();
  });

  it("stops speaking right away when the owner interrupts", async () => {
    const { port } = await startServer({ msPerChar: 80, chunkDelayMs: 20 }, "Esta es una respuesta larga que se va a interrumpir. Y esta otra parte no debería sonar nunca.");
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    await client.waitFor("audio.begin", (m) => m.turnId === turnId);
    while (client.frames.length < 2) await new Promise((resolveTick) => setTimeout(resolveTick, 5));
    client.send({ type: "turn.cancel", turnId, reason: "barge_in" });
    const end = await client.waitFor("audio.end", (m) => m.turnId === turnId);
    expect(end.reason).toBe("cancelled");
    const framesAtCancel = client.frames.length;
    await new Promise((resolveTick) => setTimeout(resolveTick, 150));
    expect(client.frames.length).toBeLessThanOrEqual(framesAtCancel + 1);
    expect(client.messages.filter((m) => m.type === "audio.end")).toHaveLength(1);
  });

  it("drops a turn the owner cancels while it is being transcribed, so its late transcript starts nothing", async () => {
    const stt = new FixtureStt({ transcript: "Mandale a Juan que llego tarde.", latencyMs: 300 });
    const scripted = new ScriptedRuntime(() => ({ text: "No debería correr." }));
    const { db, port } = await startServer({}, undefined, { stt, runtime: scripted });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId);
    client.sendFrames(turnId, 1);
    client.send({ type: "audio.end", turnId, reason: "manual" });
    await client.waitFor("state", (m) => m.state === "transcribing" && m.turnId === turnId);
    client.send({ type: "turn.cancel", turnId, reason: "user_stop" });
    await client.waitFor("state", (m) => m.state === "idle" && client.messages.indexOf(m) > client.messages.findIndex((t) => t.type === "state" && t.state === "transcribing"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(client.messages.some((m) => m.type === "transcript" && m.turnId === turnId)).toBe(false);
    expect(scripted.calls).toHaveLength(0);
    expect(db.prepare("SELECT count(*) FROM turns WHERE id = ?").pluck().get(turnId)).toBe(0);
  });

  it("keeps thinking when the owner only makes noise before the reply", async () => {
    const transcripts = ["qué tengo mañana", "mmm"];
    const stt: SpeechToTextService = {
      provider: "fixture",
      available: () => true,
      startCapture: (options) => new FixtureStt({ transcript: transcripts.shift() ?? "" }).startCapture(options),
    };
    const scripted = new ScriptedRuntime(() => ({ text: "Mañana tenés dentista." }));
    const runtime: ModelRuntime = {
      name: "slow",
      async *runTurn(input) {
        await new Promise((resolveTick) => setTimeout(resolveTick, 300));
        yield* scripted.runTurn(input);
      },
    };
    const { port } = await startServer({}, undefined, { stt, runtime });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const asked = crypto.randomUUID();
    client.speak(conversationId, asked);
    await client.waitFor("state", (m) => m.state === "thinking" && m.turnId === asked);
    const noise = crypto.randomUUID();
    client.speak(conversationId, noise);

    expect(await client.waitFor("turn.end", (m) => m.turnId === noise)).toMatchObject({ status: "cancelled" });
    expect(await client.waitFor("turn.end", (m) => m.turnId === asked)).toMatchObject({ status: "completed" });
    expect(client.messages.some((m) => m.type === "state" && m.state === "interrupted")).toBe(false);
    expect(scripted.calls.map((call) => call.text.split("\n\n").at(-1))).toEqual(["qué tengo mañana"]);
  });

  it("says background news aloud only while the owner is in a call", async () => {
    const { hub, engine, port } = await startServer();
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    hub.announce(conversationId, "Ya está la página «Cena»: https://p.example.test/cena-1a2b3");
    await new Promise((resolveTick) => setTimeout(resolveTick, 50));
    expect(client.messages.some((m) => m.type === "audio.begin")).toBe(false);

    client.send({ type: "call.state", active: true });
    await new Promise((resolveTick) => setTimeout(resolveTick, 20));
    hub.announce(conversationId, "Ya está la página «Cena»: https://p.example.test/cena-1a2b3");
    await client.waitFor("audio.end");
    expect(engine.spoken.join(" ")).toContain("Ya está la página «Cena»: te dejé el link en el chat");
    expect(engine.spoken.join(" ")).not.toContain("https://");
  });

  it("keeps the written answer and reports tts_failed when synthesis breaks", async () => {
    const { port } = await startServer({ failWhen: () => true });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    const done = await client.waitFor("assistant.done", (m) => m.turnId === turnId);
    expect(done.text).toContain("diez de la noche");
    const error = await client.waitFor("error", (m) => m.turnId === turnId);
    expect(error.code).toBe("tts_failed");
    expect(client.messages.some((m) => m.type === "audio.begin")).toBe(false);
  });

  it("says why the voice is out when the provider ran out of credits, instead of a plain failure", async () => {
    const { port } = await startServer({ failWhen: () => true, failure: new SpeechUnavailableError("ElevenLabs se quedó sin créditos") });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    const error = await client.waitFor("error", (m) => m.turnId === turnId);
    expect(error).toMatchObject({ code: "tts_failed", message: "La voz no está disponible: ElevenLabs se quedó sin créditos. La respuesta quedó por escrito.", retryable: false });
  });

  it("says a fixed phrase in JARVIS's voice when a tool runs long, before the reply and once", async () => {
    const acks = new AckLibrary(new FixtureSpeechEngine(), undefined, "test");
    await acks.warm();
    const runtime = new ScriptedRuntime(() => ({
      events: [{ type: "tool_start", toolUseId: "t1", name: "mcp__jarvis__youtube_search" }],
      chunkDelayMs: 900,
      text: "Encontré tres videos.",
    }));
    const { db, engine, port } = await startServer({}, undefined, { runtime, acks, acknowledgeAfterMs: 5000 });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    const row = db.prepare("SELECT ack_ms, first_text_ms, first_audio_ms, endpoint_reason FROM turns WHERE id = ?").get(turnId) as Record<string, number | string | null>;
    expect(row.ack_ms as number).toBeGreaterThan(400);
    expect(row.ack_ms as number).toBeLessThan(row.first_text_ms as number);
    expect(row.first_audio_ms as number).toBeGreaterThan(row.first_text_ms as number);
    expect(row.endpoint_reason).toBe("client_end");
    expect(engine.spoken).toEqual(["Encontré tres videos."]);
    expect(client.messages.filter((m) => m.type === "audio.begin" && m.turnId === turnId)).toHaveLength(1);
    const marker = client.messages.findIndex((m) => m.type === "audio.reply" && m.turnId === turnId);
    const turnFrames = client.frames.filter((frame) => frame.turnId === turnId);
    expect(marker).toBeGreaterThan(-1);
    expect(turnFrames.some((frame) => frame.at <= marker)).toBe(true);
    expect(turnFrames.some((frame) => frame.at > marker)).toBe(true);
  });

  it("does not acknowledge a reply that starts quickly", async () => {
    const acks = new AckLibrary(new FixtureSpeechEngine(), undefined, "test");
    await acks.warm();
    const { db, port } = await startServer({}, undefined, { acks, acknowledgeAfterMs: 2000 });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect((db.prepare("SELECT ack_ms FROM turns WHERE id = ?").get(turnId) as { ack_ms: number | null }).ack_ms).toBeNull();
  });

  it("answers whether the voice can speak before a call, with the provider's reason when it cannot", async () => {
    const probe: VoiceProbe = async () => ({ available: false, reason: "ElevenLabs se quedó sin créditos" });
    const out = await VoiceClient.connect((await startServer({}, undefined, { probe })).port);
    await out.hello();
    out.send({ type: "voice.check" });
    expect(await out.waitFor("voice.status")).toMatchObject({ available: false, reason: "ElevenLabs se quedó sin créditos" });

    const fine = await VoiceClient.connect((await startServer()).port);
    await fine.hello();
    fine.send({ type: "voice.check" });
    expect(await fine.waitFor("voice.status")).toMatchObject({ available: true });
  });

  it("speaks a call with the backup voice when the main one has no credits, and keeps the call", async () => {
    const probe: VoiceProbe = async () => ({ available: false, reason: "ElevenLabs se quedó sin créditos" });
    const { port } = await startServer({}, undefined, { probe, callFallback: true });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    client.send({ type: "voice.check" });
    expect(await client.waitFor("voice.status")).toMatchObject({ available: true });
    client.send({ type: "call.state", active: true });
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect(client.frames.some((frame) => frame.turnId === turnId)).toBe(true);
  });

  it("ends the call's voice when the backup voice fails too", async () => {
    const probe: VoiceProbe = async () => ({ available: false, reason: "ElevenLabs se quedó sin créditos" });
    const { port } = await startServer({ failWhen: () => true, failure: new SpeechUnavailableError("Piper no responde") }, undefined, { probe, callFallback: true });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    client.send({ type: "voice.check" });
    await client.waitFor("voice.status");
    client.send({ type: "call.state", active: true });
    client.speak(conversationId, crypto.randomUUID());
    expect(await client.waitFor("voice.status", (m) => !m.available)).toMatchObject({ reason: "Piper no responde" });
  });

  it("does not use the backup voice outside a call", async () => {
    const { port } = await startServer({ failWhen: () => true, failure: new SpeechUnavailableError("ElevenLabs se quedó sin créditos") }, undefined, { callFallback: true });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    expect(await client.waitFor("voice.status")).toMatchObject({ available: false });
  });

  it("says a test voice is allowed only when the server runs in development with it on", async () => {
    const { port } = await startServer({}, undefined, { testVoice: true });
    const client = await VoiceClient.connect(port);
    expect((await client.hello()).capabilities.testVoice).toBe(true);
    const plain = await VoiceClient.connect((await startServer()).port);
    expect((await plain.hello()).capabilities.testVoice).toBeUndefined();
  });

  it("tells the call at once when the voice runs out mid-reply, and remembers it for the next call", async () => {
    const { port } = await startServer({ failWhen: () => true, failure: new SpeechUnavailableError("ElevenLabs se quedó sin créditos") });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    client.send({ type: "call.state", active: true });
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    const lost = await client.waitFor("voice.status");
    expect(lost).toMatchObject({ available: false, reason: "ElevenLabs se quedó sin créditos" });
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect(client.messages.indexOf(lost)).toBeLessThan(client.messages.findIndex((m) => m.type === "turn.end" && m.turnId === turnId));
    client.messages.length = 0;
    client.send({ type: "voice.check" });
    expect(await client.waitFor("voice.status")).toMatchObject({ available: false, reason: "ElevenLabs se quedó sin créditos" });
  });

  it("keeps the call going with a visible notice when one reply's voice fails for a passing reason", async () => {
    const { port } = await startServer({ failWhen: () => true });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    client.send({ type: "call.state", active: true });
    const turnId = crypto.randomUUID();
    client.speak(conversationId, turnId);
    expect(await client.waitFor("notice", (m) => m.code === "voice_failed")).toMatchObject({ level: "warning" });
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect(client.messages.some((m) => m.type === "voice.status")).toBe(false);
  });

  it("asks to tap Listo when sound goes on without a pause and ends the turn at 45 seconds", async () => {
    const { db, port } = await startServer();
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    client.send({ type: "call.state", active: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId);
    client.sendFrames(turnId, 46);
    const notice = await client.waitFor("notice", (m) => m.code === "noisy_turn");
    expect(notice.message).toContain("Listo");
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect((db.prepare("SELECT endpoint_reason FROM turns WHERE id = ?").get(turnId) as { endpoint_reason: string }).endpoint_reason).toBe("too_long");
  });

  it("closes a turn over 30 seconds at its next pause, even when voices with short breaks leave it hanging", async () => {
    const stt = new FixtureStt({ transcript: "y entonces le dije que" });
    const { db, port } = await startServer({}, undefined, { stt });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const turnId = crypto.randomUUID();
    client.begin(conversationId, turnId);
    client.sendFrames(turnId, 16);
    client.send({ type: "audio.pause", turnId });
    await new Promise((resolve) => setTimeout(resolve, 300));
    client.send({ type: "audio.resume", turnId });
    client.sendFrames(turnId, 16);
    const pausedAt = Date.now();
    client.send({ type: "audio.pause", turnId });
    await client.waitFor("transcript", (m) => m.final && m.turnId === turnId);
    expect(Date.now() - pausedAt).toBeLessThan(400);
    await client.waitFor("turn.end", (m) => m.turnId === turnId);
    expect(db.prepare("SELECT endpoint_reason FROM turns WHERE id = ?").pluck().get(turnId)).toBe("long");
  });

  it("tells the model how much of an interrupted reply the owner heard", async () => {
    const runtime = new ScriptedRuntime(() => ({ text: "Te cuento: el primer punto es largo y tiene muchos detalles que nadie quiere escuchar enteros. El segundo también." }));
    const { db, port } = await startServer({ msPerChar: 20, chunkDelayMs: 30 }, undefined, { runtime });
    const client = await VoiceClient.connect(port);
    const { conversationId } = await client.hello();
    const first = crypto.randomUUID();
    client.speak(conversationId, first);
    await client.waitFor("audio.begin", (m) => m.turnId === first);
    client.send({ type: "turn.cancel", turnId: first, reason: "barge_in", heardMs: 1500 });
    await client.waitFor("turn.end", (m) => m.turnId === first);
    const second = crypto.randomUUID();
    client.speak(conversationId, second);
    await client.waitFor("turn.end", (m) => m.turnId === second);
    expect(runtime.calls[1]?.text).toContain("escuchó solo hasta «…Te cuento: el primer»");
    expect(db.prepare("SELECT cancel_reason, heard_ms FROM turns WHERE id = ?").get(first)).toEqual({ cancel_reason: "barge_in", heard_ms: 1500 });
  });
});

describe("Construir over the WebSocket", () => {
  function construir() {
    const workDb = openMigratedDatabase(":memory:", workMigrations);
    cleanups.push(() => void workDb.close());
    const chats = new BuildChatStore(workDb);
    const tasks = new TaskStore(workDb);
    tasks.beat(new Date(), {});
    const service = new BuildChatService(chats, tasks);
    const watch = new BuildWatch(() => service.version(), 20);
    const build: BuildHandlers = {
      view: (sessionId, legacy) => service.view(sessionId, legacy),
      changes: (sessionId, legacy, rev) => service.changes(sessionId, legacy, rev),
      revision: () => service.revision(),
      watch: (listener) => watch.subscribe(listener),
      request: (text, _files, sessionId) => service.request(text, undefined, sessionId),
      stop: (sessionId) => service.stop(sessionId),
      session: (action) => service.session(action),
      repos: () => service.repos(),
      viewed: (sessionId, previous) => service.viewed(sessionId, previous),
    };
    return { chats, build };
  }

  it("pushes only what changed while Construir is open, including text written in place", async () => {
    const { chats, build } = construir();
    const { port } = await startServer({}, undefined, { build });
    const client = await VoiceClient.connect(port);
    await client.hello();

    client.send({ type: "build.request", text: "Agregá un botón" });
    await client.waitFor("build.chat", (message) => message.messages.length === 1);
    const store = chats.session(chats.latest()!.id);
    const id = store.post("assistant", "Ya", new Date());
    await client.waitFor("build.update", (message) => message.messages.some((item) => item.id === id && item.text === "Ya"));

    store.edit(id, "Ya está");
    const update = await client.waitFor("build.update", (message) => message.messages.some((item) => item.text === "Ya está"));
    expect(update.messages).toEqual([expect.objectContaining({ id, text: "Ya está" })]);
  });

  it("serves sessions as tabs with their activity, and keeps older clients on the shape they know", async () => {
    const { chats, build } = construir();
    const { port } = await startServer({}, undefined, { build });
    const client = await VoiceClient.connect(port);
    await client.hello();

    client.send({ type: "build.session", action: "create", name: "Botones" });
    const opened = await client.waitFor("build.chat", (message) => message.sessions?.length === 1);
    const sessionId = opened.sessionId!;
    expect(opened.sessions?.[0]).toMatchObject({ id: sessionId, name: "Botones", project: "jarvis", projectName: "JARVIS", status: "idle" });
    client.send({ type: "build.repos" });
    expect(await client.waitFor("build.repos")).toMatchObject({ repos: [], error: expect.stringContaining("GitHub no está conectado") });
    const store = chats.session(sessionId);
    store.post("tool", "Corre los chequeos", new Date(), { tool: { name: "Bash", status: "running", input: "pnpm check" } });
    store.update({ status: "thinking" }, new Date());
    const update = await client.waitFor("build.update", (message) => message.messages.some((item) => item.role === "tool"));
    expect(update).toMatchObject({ sessionId, state: { status: "thinking" } });
    expect(chats.get(sessionId)?.viewedAt).toBeDefined();

    const old = await VoiceClient.connect(port);
    await old.hello();
    old.send({ type: "build.list" });
    const legacy = await old.waitFor("build.chat");
    expect(legacy.sessions).toBeUndefined();
    expect(legacy.state.status).toBe("working");
    expect(legacy.messages.some((item) => item.role === "tool")).toBe(false);

    client.send({ type: "build.session", action: "rename", sessionId, name: "Botón nuevo" });
    await client.waitFor("build.update", (message) => message.sessions?.[0]?.name === "Botón nuevo");
    client.send({ type: "build.view", sessionId: null });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(chats.get(sessionId)?.viewedAt).toBeUndefined();
  });
});
