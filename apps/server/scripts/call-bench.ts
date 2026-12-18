import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { BinaryFrameKind, builtinTools, decodeAudioFrame, encodeAudioFrame, type AudioFormat, type ModelRuntime, type RuntimeEvent, type ServerMessage } from "@jarvis/contracts";
import { pino } from "pino";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth/password.js";
import { loadConfig } from "../src/config.js";
import { ConversationStore } from "../src/conversation/conversation-store.js";
import { ConversationHub } from "../src/conversation/hub.js";
import { ConversationOrchestrator } from "../src/conversation/orchestrator.js";
import { TurnToolRegistry } from "../src/conversation/turn-tool-registry.js";
import { openMigratedDatabase } from "../src/db/database.js";
import { loadAssistantContext } from "../src/runtime/system-prompt.js";
import { allTools } from "../src/tools/index.js";
import { EngineTextToSpeech } from "../src/voice/engine-tts.js";
import { FixtureSpeechEngine, FixtureStt } from "../src/voice/fixture-providers.js";
import { summarize, type LatencySummary } from "../src/voice/latency.js";
import { toBytes } from "../src/voice/pcm.js";

/**
 * Simulated call turns through the real server pipeline: WebSocket, endpointing, orchestrator,
 * narration guard and speaker, with fixture providers whose delays copy the measured ones. It is not
 * a real latency; it shows what the code adds on top of the providers, so a change can be compared
 * before and after on the same machine.
 *
 *   pnpm --filter @jarvis/server bench:call --runs 5
 */
const DELAYS = {
  /** Groq Whisper p50 in calls (docs/iphone/testing.md, 2026-12-11). */
  sttMs: 310,
  /** Model time to the first word after the transcript (first text 1.90 s minus STT). */
  firstWordMs: 1_500,
  wordMs: 30,
  /** Assumed: from the model's last word to the end of its stream. */
  tailMs: 400,
  /** ElevenLabs first audio after a sentence (docs/voice-call.md, 2026-11-23). */
  ttsFirstAudioMs: 250,
  /** Assumed: a conversation summary on rotation. */
  summaryMs: 4_000,
  /** The phone's own detector reports a pause after this much silence (docs/voice-call.md). */
  clientPauseMs: 450,
  tentativePauseMs: 250,
  /** Apple's on-device transcription after a pause (finalize plus its 120 ms wait). */
  phoneTextMs: 150,
};

interface Scenario {
  name: string;
  heard: string;
  reply: string;
  /** The phone transcribes; `phoneText` false means its text never comes. */
  phone?: { phoneText: boolean };
  /** The first turn after half an hour without talking: the session rotates and a summary is written. */
  idle?: boolean;
}

const SCENARIOS: Scenario[] = [
  { name: "respuesta corta", heard: "Dale.", reply: "Listo, lo mando." },
  { name: "pregunta, una oración", heard: "¿Qué hora es?", reply: "Son las diez y cuarto." },
  { name: "pregunta, dos oraciones", heard: "¿Qué tengo mañana?", reply: "Mañana tenés dentista a las diez. Después no hay nada más." },
  { name: "punto final y palabra colgada", heard: "Pasame el de.", reply: "Te paso el del viernes." },
  { name: "frase abierta", heard: "Quiero que...", reply: "Decime qué querés que haga." },
  { name: "ruido sin palabras", heard: "", reply: "" },
  { name: "iPhone transcribe", heard: "¿Qué hora es?", reply: "Son las diez y cuarto.", phone: { phoneText: true } },
  { name: "iPhone sin texto", heard: "¿Qué hora es?", reply: "Son las diez y cuarto.", phone: { phoneText: false } },
  { name: "primer turno tras 30 min", heard: "¿Qué hora es?", reply: "Son las diez y cuarto.", idle: true },
];

const PASSWORD = "call bench password";
const MIC_FORMAT: AudioFormat = { encoding: "pcm_s16le", sampleRate: 16000, channels: 1 };
const OUTPUT_FORMAT: AudioFormat = { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 };
const IDLE_MS = 30 * 60_000;

const runs = Number(process.argv[process.argv.indexOf("--runs") + 1] ?? 5) || 5;
const replies = new Map(SCENARIOS.map((scenario) => [scenario.heard, scenario.reply]));
let clockOffset = 0;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
  });
}

const runtime: ModelRuntime = {
  name: "simulated",
  async *runTurn(input): AsyncIterable<RuntimeEvent> {
    const sessionId = input.resumeSessionId ?? randomUUID();
    yield { type: "session", sessionId, model: "simulated", tools: [], mcpServers: [], authSource: "fixture" };
    await sleep(DELAYS.firstWordMs, input.signal);
    const reply = replies.get(input.text.split("\n").at(-1)?.trim() ?? "") ?? "Listo.";
    for (const word of reply.split(/(?<=\s)/)) {
      if (input.signal.aborted) return yield { type: "error", code: "cancelled", message: "cancelled", sessionId };
      yield { type: "text_delta", text: word };
      await sleep(DELAYS.wordMs, input.signal);
    }
    await sleep(DELAYS.tailMs, input.signal);
    yield { type: "result", sessionId, text: reply, durationMs: 0, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } };
  },
  summarize: async () => {
    await sleep(DELAYS.summaryMs);
    return "Resumen simulado de la charla.";
  },
};

async function startServer() {
  const dataDir = mkdtempSync(join(tmpdir(), "jarvis-call-bench-"));
  const config = loadConfig({ NODE_ENV: "test", DATA_DIR: dataDir, PORT: "8080", PUBLIC_ORIGIN: "http://localhost:5173", OWNER_PASSWORD_HASH: await hashPassword(PASSWORD), LOG_LEVEL: "fatal" });
  const db = openMigratedDatabase(config.dbPath);
  const store = new ConversationStore(db);
  const hub = new ConversationHub();
  const logger = pino({ level: "silent" });
  const assistantDir = resolve(import.meta.dirname, "../../../assistant");
  const heardText = (bytes: number) => (bytes > 0 ? currentHeard : "");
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
    stt: new FixtureStt({ transcript: heardText, latencyMs: DELAYS.sttMs }),
    tts: new EngineTextToSpeech({ provider: "fixture", engine: new FixtureSpeechEngine({ sampleRate: 24000, msPerChar: 60, firstChunkDelayMs: DELAYS.ttsFirstAudioMs }), effectIntensity: 0 }),
    orchestrator: new ConversationOrchestrator({
      store,
      hub,
      runtime,
      toolRegistry: new TurnToolRegistry(),
      services: { db, timezone: config.timezone, backupRetentionDays: 30, statusSources: [] },
      tools: allTools,
      builtinTools,
      ownerName: "Alex",
      sessionMaxTurns: 40,
      sessionIdleMs: IDLE_MS,
      acknowledgeAfterMs: 60_000,
      log: logger,
      now: () => new Date(Date.now() + clockOffset),
    }),
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const close = async () => {
    await app.close();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { port, close };
}

let currentHeard = "";

class Client {
  private readonly messages: { message: ServerMessage; at: number }[] = [];
  private readonly frames: { turnId: string; at: number }[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (data, isBinary) => {
      const at = performance.now();
      if (isBinary) this.frames.push({ turnId: decodeAudioFrame(new Uint8Array(data as Buffer)).turnId, at });
      else this.messages.push({ message: JSON.parse(String(data)) as ServerMessage, at });
    });
  }

  static async connect(port: number): Promise<Client> {
    const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:5173" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] as string;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: "http://localhost:5173" } });
    await new Promise<void>((done, fail) => {
      socket.once("open", () => done());
      socket.once("error", fail);
    });
    return new Client(socket);
  }

  send(message: object): void {
    this.socket.send(JSON.stringify(message));
  }

  async waitFor(match: (message: ServerMessage) => boolean, timeoutMs = 20_000): Promise<number> {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const found = this.messages.find((entry) => match(entry.message));
      if (found) return found.at;
      await sleep(5);
    }
    throw new Error("timed out waiting for the server");
  }

  firstFrame(turnId: string): number | undefined {
    return this.frames.find((frame) => frame.turnId === turnId)?.at;
  }

  async hello(): Promise<string> {
    this.send({ type: "hello", protocol: 1, client: { kind: "web", version: "bench" }, audio: { input: [MIC_FORMAT], output: [OUTPUT_FORMAT] } });
    await this.waitFor((message) => message.type === "ready");
    const ready = this.messages.find((entry) => entry.message.type === "ready")?.message;
    return ready?.type === "ready" ? ready.conversationId : "";
  }

  close(): void {
    this.socket.close();
  }

  /** Speaks 1.5 s, goes quiet and reports the pauses as the phone's detector does; resolves at the real pause. */
  async speak(conversationId: string, turnId: string, scenario: Scenario): Promise<number> {
    this.send({ type: "audio.begin", conversationId, turnId, format: MIC_FORMAT, replyMode: "voice", ...(scenario.phone ? { transcriber: "device" } : {}) });
    const chunk = toBytes(new Int16Array(MIC_FORMAT.sampleRate / 10).fill(1000));
    for (let tenth = 0; tenth < 15; tenth++) this.socket.send(encodeAudioFrame(BinaryFrameKind.micAudio, turnId, chunk));
    this.send({ type: "audio.pause", turnId, tentative: true });
    if (scenario.phone?.phoneText) setTimeout(() => this.send({ type: "audio.transcript", turnId, text: scenario.heard, audioMs: 1500 }), DELAYS.phoneTextMs);
    await sleep(DELAYS.clientPauseMs - DELAYS.tentativePauseMs);
    const pausedAt = performance.now();
    this.send({ type: "audio.pause", turnId });
    return pausedAt;
  }
}

interface Sample {
  closeMs: number;
  audioMs?: number;
  doneMs?: number;
}

async function runScenario(client: Client, conversationId: string, scenario: Scenario): Promise<Sample> {
  clockOffset = scenario.idle ? IDLE_MS + 60_000 : 0;
  try {
    return await measure(client, conversationId, scenario);
  } finally {
    clockOffset = 0;
  }
}

async function measure(client: Client, conversationId: string, scenario: Scenario): Promise<Sample> {
  currentHeard = scenario.heard;
  const turnId = randomUUID();
  const pausedAt = await client.speak(conversationId, turnId, scenario);
  const closedAt = await client.waitFor((message) => message.type === "transcript" && message.final && message.turnId === turnId);
  if (scenario.idle) {
    await client.waitFor((message) => message.type === "state" && message.state === "thinking" && message.turnId === turnId);
    clockOffset = 0;
  }
  if (!scenario.reply) {
    await sleep(300);
    return { closeMs: closedAt - pausedAt };
  }
  const doneAt = await client.waitFor((message) => message.type === "turn.end" && message.turnId === turnId);
  const audioAt = client.firstFrame(turnId);
  return { closeMs: closedAt - pausedAt, ...(audioAt ? { audioMs: audioAt - pausedAt } : {}), doneMs: doneAt - pausedAt };
}

function format(summary: LatencySummary | undefined): string {
  return summary ? `${summary.p50.toFixed(0).padStart(5)} / ${summary.p95.toFixed(0).padStart(5)}` : "    - /     -";
}

const server = await startServer();
const client = await Client.connect(server.port);
const conversationId = await client.hello();
for (const warmUp of SCENARIOS.slice(0, 3)) await runScenario(client, conversationId, warmUp);

const results = new Map<string, Sample[]>(SCENARIOS.map((scenario) => [scenario.name, []]));
for (let run = 0; run < runs; run++) {
  for (const scenario of SCENARIOS) {
    results.get(scenario.name)?.push(await runScenario(client, conversationId, scenario));
    await sleep(100);
  }
}
client.close();
await server.close();

console.log(`Simulated call turns, ${runs} runs each (fixture providers with measured delays; not a real latency).`);
console.log(`Times in ms from the pause the phone reports (${DELAYS.clientPauseMs} ms after the owner stops), p50 / p95.`);
console.log(`${"scenario".padEnd(32)} ${"turn closed".padStart(13)} ${"first reply audio".padStart(17)} ${"turn done".padStart(13)}`);
const report: Record<string, { closeMs?: LatencySummary; audioMs?: LatencySummary; doneMs?: LatencySummary }> = {};
for (const [name, samples] of results) {
  const closeMs = summarize(samples.map((sample) => sample.closeMs));
  const audioMs = summarize(samples.flatMap((sample) => (sample.audioMs === undefined ? [] : [sample.audioMs])));
  const doneMs = summarize(samples.flatMap((sample) => (sample.doneMs === undefined ? [] : [sample.doneMs])));
  report[name] = { ...(closeMs ? { closeMs } : {}), ...(audioMs ? { audioMs } : {}), ...(doneMs ? { doneMs } : {}) };
  console.log(`${name.padEnd(32)} ${format(closeMs).padStart(13)} ${format(audioMs).padStart(17)} ${format(doneMs).padStart(13)}`);
}
console.log(JSON.stringify({ delays: DELAYS, runs, report }));
process.exit(0);
