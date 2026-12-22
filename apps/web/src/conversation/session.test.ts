import { BinaryFrameKind, decodeAudioFrame, encodeAudioFrame, type CaptureReport } from "@jarvis/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MicError, type AudioEngine } from "../audio/engine.js";
import { SpeechVad } from "../audio/speech-vad.js";
import type { DetectorFactory } from "../audio/voice-loop.js";
import { pcm16ToBytes } from "../audio/pcm.js";
import { PcmPlayer, type PcmPlayerOptions } from "../audio/playback.js";
import { FakePlaybackContext } from "../audio/testing.js";
import type { TransportHandlers } from "../protocol/client.js";
import { Session, type SessionDeps } from "./session.js";

const CONVERSATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

class FakeSocket {
  sent: (string | Uint8Array)[] = [];
  seq = 0;
  constructor(readonly handlers: TransportHandlers) {}

  json(): { type: string; [key: string]: unknown }[] {
    return this.sent.filter((s): s is string => typeof s === "string").map((s) => JSON.parse(s));
  }

  last(type: string): { [key: string]: unknown } | undefined {
    return this.json().filter((m) => m.type === type).at(-1);
  }

  binaryFrames(): ReturnType<typeof decodeAudioFrame>[] {
    return this.sent.filter((s): s is Uint8Array => typeof s !== "string").map((s) => decodeAudioFrame(s));
  }

  server(message: object): void {
    this.handlers.text(JSON.stringify({ ...message, seq: ++this.seq }));
  }
}

class FakeEngine implements AudioEngine {
  readonly context = new FakePlaybackContext();
  readonly player: PcmPlayer;
  running = true;
  frames: ((pcm: Int16Array) => void) | null = null;
  micError: Error | null = null;
  report: CaptureReport | null = null;
  ducked = false;
  listener: () => void = () => {};

  duck(ducked: boolean): void {
    this.ducked = ducked;
  }

  clipPlaying = false;
  clips: number[] = [];
  endClip: () => void = () => {};

  async playClip(data: ArrayBuffer, onStart: () => void): Promise<void> {
    this.clips.push(data.byteLength);
    this.clipPlaying = true;
    onStart();
    await new Promise<void>((resolve) => (this.endClip = resolve));
    this.clipPlaying = false;
  }

  stopClip(): void {
    this.endClip();
  }

  captureReport(): CaptureReport | null {
    return this.report;
  }

  constructor(options: PcmPlayerOptions) {
    this.player = new PcmPlayer(this.context, {}, options);
  }

  get currentTime(): number {
    return this.context.currentTime;
  }

  hangResume = false;

  async resume(): Promise<void> {
    if (this.hangResume) return new Promise<void>(() => {});
    this.running = true;
  }

  outputLevel(): number {
    return 0;
  }

  hangMic = false;
  abandoned = 0;

  abandonMicrophone(): void {
    this.abandoned++;
  }

  micStarts = 0;
  micLive = true;

  async startMicrophone(onFrame: (pcm: Int16Array) => void): Promise<void> {
    if (this.hangMic) return new Promise<void>(() => {});
    if (this.micError) throw this.micError;
    this.micStarts++;
    this.micLive = true;
    this.frames = onFrame;
  }

  microphoneLive(): boolean {
    return this.frames !== null && this.micLive;
  }

  stopMicrophone(): void {
    this.frames = null;
  }

  onRunningChange(listener: () => void): void {
    this.listener = listener;
  }

  feed(amplitude: number, count: number): void {
    const frame = new Int16Array(320).fill(Math.round(amplitude * 32767));
    for (let i = 0; i < count; i++) this.frames?.(frame);
  }
}

function readyMessage(voice: boolean, followUpWindowMs = 12_000, testVoice = false) {
  return {
    type: "ready",
    protocol: 1,
    conversationId: CONVERSATION,
    owner: { displayName: "Test" },
    capabilities: {
      stt: voice,
      tts: voice,
      ttsProvider: voice ? "fake" : null,
      outputFormat: voice ? { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 } : null,
      followUpWindowMs,
      pushPublicKey: null,
      ...(testVoice ? { testVoice } : {}),
    },
  };
}

type VoiceAnswer = { available: boolean; reason?: string } | null;

function setup(overrides: Partial<SessionDeps> = {}) {
  const sockets: FakeSocket[] = [];
  const engines: FakeEngine[] = [];
  let ids = 0;
  let clock = 0;
  const voice: { answer: VoiceAnswer } = { answer: { available: true } };
  const session = new Session({
    url: "ws://test/ws",
    transport: (_url, handlers) => {
      const socket = new FakeSocket(handlers);
      sockets.push(socket);
      const send = (data: string | Uint8Array) => {
        socket.sent.push(data);
        const answer = voice.answer;
        if (typeof data === "string" && answer && data.includes('"voice.check"')) queueMicrotask(() => socket.server({ type: "voice.status", ...answer }));
      };
      return { send, close: () => {} };
    },
    createEngine: (options) => {
      const engine = new FakeEngine(options);
      engines.push(engine);
      return engine;
    },
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    now: () => clock,
    ...overrides,
  });
  const socket = () => sockets.at(-1) as FakeSocket;
  const engine = () => engines[0] as FakeEngine;
  const connect = (speech = false, followUpWindowMs = 12_000, testVoice = false) => {
    session.start();
    socket().handlers.open();
    socket().server(readyMessage(speech, followUpWindowMs, testVoice));
    socket().server({ type: "history", conversationId: CONVERSATION, items: [], hasMore: false });
    socket().server({ type: "state", state: "idle" });
  };
  return { session, socket, engine, connect, voice, advance: (ms: number) => void (clock += ms) };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Session suggestions for the composer", () => {
  it("leaves the text for the owner to finish, never sending it", () => {
    const { session } = setup();
    session.suggest("Anotá esta idea: ");
    const first = session.getSnapshot().dictated;
    expect(first).toMatchObject({ text: "Anotá esta idea: ", send: false });
    session.suggest("Anotá esta idea: ");
    expect(session.getSnapshot().dictated?.id).toBe((first?.id ?? 0) + 1);
  });
});

describe("Session call asked from outside the app", () => {
  it("waits for the connection, then starts the call the owner asked Siri or a control for", async () => {
    const { session, socket, connect } = setup();
    session.requestCall();
    expect(session.getSnapshot().callActive).toBe(false);
    connect(true);
    await vi.waitFor(() => expect(socket().last("call.state")).toEqual({ type: "call.state", active: true }));
    expect(session.getSnapshot().callActive).toBe(true);
  });

  it("opens the call with the owner's first turn, so JARVIS speaks first", async () => {
    const { session, socket, connect } = setup();
    session.requestCall("Buen día. Contame cómo viene mi día.");
    connect(true);
    await vi.waitFor(() => expect(socket().last("user.text")).toMatchObject({ text: "Buen día. Contame cómo viene mi día.", replyMode: "voice" }));
    expect(session.getSnapshot().callActive).toBe(true);
  });

  it("tells the server what the iPhone app can do and hands it back the app's answers", async () => {
    const run = vi.fn(async () => ({ ok: true, result: { scheduled: true } }));
    const { socket, connect } = setup({ phone: { kinds: async () => ["alarm", "location"], run } });
    connect(true);
    await vi.waitFor(() => expect(socket().last("phone.ready")).toEqual({ type: "phone.ready", kinds: ["alarm", "location"] }));
    const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    socket().server({ type: "phone.action", id, kind: "alarm", payload: { at: "2026-12-16T10:00:00.000Z" } });
    await vi.waitFor(() => expect(socket().last("phone.result")).toEqual({ type: "phone.result", id, ok: true, result: { scheduled: true } }));
    expect(run).toHaveBeenCalledWith({ id, kind: "alarm", payload: { at: "2026-12-16T10:00:00.000Z" } });
  });

  it("answers a failed phone action instead of leaving the server waiting", async () => {
    const { socket, connect } = setup({ phone: { kinds: async () => ["location"], run: async () => Promise.reject(new Error("bridge")) } });
    connect(true);
    const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    socket().server({ type: "phone.action", id, kind: "location", payload: {} });
    await vi.waitFor(() => expect(socket().last("phone.result")).toEqual({ type: "phone.result", id, ok: false, error: "La app no pudo hacerlo." }));
  });

  it("never announces phone actions outside the app", async () => {
    const { socket, connect } = setup();
    connect(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket().last("phone.ready")).toBeUndefined();
  });

  it("says so when the server cannot take calls, instead of opening a dead one", () => {
    const { session, connect } = setup();
    connect(false);
    session.requestCall();
    expect(session.getSnapshot()).toMatchObject({ callActive: false, notice: { level: "warning", text: "Las llamadas no están disponibles ahora." } });
  });
});

describe("Session call run by the iPhone app", () => {
  function appCall(supported = true) {
    return {
      supported: vi.fn(async () => supported),
      start: vi.fn(async (_conversationId: string) => {}),
      end: vi.fn(),
      setMuted: vi.fn(),
      finishUtterance: vi.fn(),
      stopReply: vi.fn(),
    };
  }
  const listening = { active: true, state: "listening" as const, muted: false, capturing: false, hint: null };

  it("hands the call to the app on the chat's conversation and never opens the web's microphone", async () => {
    const nativeCall = appCall();
    const { session, socket, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    expect(nativeCall.start).toHaveBeenCalledWith(CONVERSATION, undefined);
    expect(session.getSnapshot()).toMatchObject({ callActive: true, micOpen: false, state: "connecting" });
    expect(socket().last("call.state")).toBeUndefined();
  });

  it("hands the app the first turn, also for a call already running", async () => {
    const nativeCall = appCall();
    const { session, connect } = setup({ nativeCall });
    connect(true);
    session.requestCall("Buen día.");
    await vi.waitFor(() => expect(nativeCall.start).toHaveBeenCalledWith(CONVERSATION, "Buen día."));
    session.appCallChanged(listening);
    session.requestCall("Cierro el día.");
    expect(nativeCall.start).toHaveBeenLastCalledWith(CONVERSATION, "Cierro el día.");
    session.requestCall();
    expect(nativeCall.start).toHaveBeenCalledTimes(2);
  });

  it("shows what the app reports: state, levels, mute and the hint", async () => {
    const nativeCall = appCall();
    const { session, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    session.appCallChanged({ ...listening, state: "speaking" });
    session.appCallLevels(0.2, 0.7);
    expect(session.getSnapshot()).toMatchObject({ callActive: true, state: "speaking", capturing: false });
    expect(session.getLevels()).toEqual({ input: 0.2, output: 0.7 });
    session.appCallChanged({ ...listening, capturing: true, muted: false, hint: "Hay ruido: tocá Listo" });
    expect(session.getSnapshot()).toMatchObject({ state: "listening", capturing: true, busy: true, callHint: "Hay ruido: tocá Listo" });
    session.appCallChanged({ ...listening, active: false });
    expect(session.getSnapshot()).toMatchObject({ callActive: false, capturing: false, callHint: null });
  });

  it("passes the call's buttons to the app", async () => {
    const nativeCall = appCall();
    const { session, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    session.appCallChanged(listening);
    await session.toggleCallMute();
    expect(nativeCall.setMuted).toHaveBeenCalledWith(true);
    expect(session.getSnapshot().callMuted).toBe(true);
    session.finishUtterance();
    session.stopReply();
    expect(nativeCall.finishUtterance).toHaveBeenCalled();
    expect(nativeCall.stopReply).toHaveBeenCalled();
    session.endCall();
    expect(nativeCall.end).toHaveBeenCalled();
    expect(session.getSnapshot().callActive).toBe(false);
    session.appCallChanged(listening);
    expect(session.getSnapshot().callActive).toBe(false);
    session.appCallChanged({ ...listening, active: false });
    session.appCallChanged(listening);
    expect(session.getSnapshot().callActive).toBe(true);
  });

  it("keeps the app's call when the web reconnects or hears the farewell", async () => {
    const nativeCall = appCall();
    const { session, socket, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    session.appCallChanged(listening);
    socket().server(readyMessage(true));
    socket().server({ type: "conversation.end", reason: "farewell" });
    expect(socket().last("call.state")).toBeUndefined();
    expect(session.getSnapshot().callActive).toBe(true);
  });

  it("types without the reply spoken here while the app is in a call", async () => {
    const nativeCall = appCall();
    const { session, socket, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    session.appCallChanged(listening);
    session.say("Anotá esto");
    expect(socket().last("user.text")).toMatchObject({ replyMode: "text" });
  });

  it("says why the app could not start the call", async () => {
    const nativeCall = appCall();
    nativeCall.start.mockRejectedValueOnce(Object.assign(new Error("No tengo permiso para usar el micrófono."), { code: "denied" }));
    const { session, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    expect(session.getSnapshot()).toMatchObject({ callActive: false, notice: { level: "warning", text: "No tengo permiso para usar el micrófono." } });
  });

  it("never hands the app a call when JARVIS's voice is out, and says why", async () => {
    const nativeCall = appCall();
    const { session, connect, voice } = setup({ nativeCall });
    voice.answer = { available: false, reason: "ElevenLabs se quedó sin créditos" };
    connect(true);
    await session.startCall();
    expect(nativeCall.start).not.toHaveBeenCalled();
    expect(session.getSnapshot()).toMatchObject({
      callActive: false,
      notice: { level: "warning", text: "No puedo empezar la llamada: ElevenLabs se quedó sin créditos. El chat por escrito sigue funcionando." },
    });
  });

  it("shows the reason the app gives when its call ended because JARVIS's voice went out", async () => {
    const nativeCall = appCall();
    const { session, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    const hint = "Corté la llamada porque la voz de JARVIS dejó de estar disponible: ElevenLabs se quedó sin créditos. El chat por escrito sigue funcionando.";
    session.appCallChanged({ ...listening, active: false, ended: "voiceUnavailable", hint });
    expect(session.getSnapshot()).toMatchObject({ callActive: false, notice: { level: "warning", text: hint } });
  });

  it("says why the app's call ended by itself", async () => {
    const nativeCall = appCall();
    const { session, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    session.appCallChanged({ ...listening, active: false, ended: "unavailable" });
    expect(session.getSnapshot()).toMatchObject({ callActive: false, notice: { level: "warning", text: "Se cortó el audio del iPhone y terminé la llamada." } });
  });

  it("runs the call in the web when this version of the app cannot", async () => {
    const nativeCall = appCall(false);
    const { session, socket, connect } = setup({ nativeCall });
    connect(true);
    await session.startCall();
    expect(nativeCall.start).not.toHaveBeenCalled();
    expect(session.getSnapshot()).toMatchObject({ callActive: true, micOpen: true });
    expect(socket().last("call.state")).toEqual({ type: "call.state", active: true });
  });
});

describe("Session Live Activity for Construir", () => {
  const activity = { activityId: "A1", kind: "build" as const, token: "cd".repeat(32), environment: "sandbox" as const };

  it("starts the activity when a session starts real work, never for a request that is only a question", () => {
    const buildActivity = vi.fn();
    const { session, socket, connect } = setup({ buildActivity });
    connect();
    const at = "2026-12-18T10:00:00.000Z";
    const tab = (status: "thinking" | "working" | "idle", work: boolean) => ({ id: "s1", name: "Botones", project: "jarvis", status, work, createdAt: at, updatedAt: at });
    socket().server({ type: "build.chat", sessionId: "s1", sessions: [tab("idle", false)], projects: [], messages: [], state: { status: "idle", steps: [] } });
    expect(session.requestBuild("  Cambiá el color del botón  ")).toBe(true);
    socket().server({ type: "build.update", sessionId: "s1", sessions: [tab("thinking", false)], messages: [], state: { status: "thinking", steps: [] } });
    expect(buildActivity).not.toHaveBeenCalled();
    socket().server({ type: "build.update", sessionId: "s1", sessions: [tab("working", true)], messages: [], state: { status: "working", steps: [], work: true } });
    socket().server({ type: "build.update", sessionId: "s1", sessions: [tab("working", true)], messages: [], state: { status: "working", steps: [], work: true } });
    expect(buildActivity).toHaveBeenCalledTimes(1);
    expect(buildActivity).toHaveBeenCalledWith("Botones");
    socket().server({ type: "build.update", sessionId: "s1", sessions: [tab("idle", true)], messages: [], state: { status: "idle", steps: [] } });
    socket().server({ type: "build.update", sessionId: "s1", sessions: [tab("working", true)], messages: [], state: { status: "working", steps: [] } });
    expect(buildActivity).toHaveBeenCalledTimes(2);
  });

  it("sends the activity's token now, or once the connection is back", () => {
    const { session, socket, connect } = setup();
    const work = { activityId: "W1", kind: "work", ref: "video:v1", token: "cd".repeat(32), environment: "production" } as const;
    session.registerActivity(activity);
    session.registerActivity(work);
    connect();
    expect(socket().json().filter((message) => message.type === "activity.register")).toEqual([
      { type: "activity.register", ...activity },
      { type: "activity.register", ...work },
    ]);
    session.registerActivity({ ...activity, token: "ef".repeat(32) });
    expect(socket().last("activity.register")).toEqual({ type: "activity.register", ...activity, token: "ef".repeat(32) });
  });
});

describe("Session notifications in the iPhone app", () => {
  const device = { token: "ab".repeat(32), environment: "sandbox" as const, appVersion: "1.0 (7)" };
  const registrations = (socket: FakeSocket) => socket.json().filter((message) => message.type === "device.register");

  it("registers the iPhone on every connection once notifications are allowed, even without Web Push keys", async () => {
    const { socket, connect } = setup({ currentDevice: async () => device });
    connect();
    await vi.waitFor(() => expect(registrations(socket())).toEqual([{ type: "device.register", platform: "ios", ...device }]));
  });

  it("turns notifications on through the app and passes a refusal on", async () => {
    const answers = [{ ok: true as const, device }, { ok: false as const, message: "Las bloqueaste antes." }];
    const { session, socket, connect } = setup({ registerDevice: async () => answers.shift() ?? { ok: false, message: "" } });
    connect();
    await expect(session.enablePush()).resolves.toEqual({ ok: true });
    await expect(session.enablePush()).resolves.toEqual({ ok: false, message: "Las bloqueaste antes." });
    expect(registrations(socket())).toHaveLength(1);
  });
});

describe("Session notification offer", () => {
  const reminder = { kind: "reminder", reminderId: "r1", text: "Pagar el alquiler", dueAt: "2026-12-15T12:00:00.000Z", timezone: "America/Argentina/Buenos_Aires", status: "scheduled" };

  function offerSetup(status: string) {
    let asked = false;
    const harness = setup({ pushOffer: { status: async () => status, asked: () => asked, markAsked: () => void (asked = true) } });
    harness.connect();
    const offers = () => harness.session.getSnapshot().thread.messages.flatMap((message) => message.cards).filter((card) => card.kind === "push_permission");
    return { ...harness, offers };
  }

  it("offers notifications once, when something that finishes later starts on a device without them", async () => {
    const { socket, offers } = offerSetup("off");
    socket().server({ type: "card", card: { kind: "link", url: "https://example.test/", title: "Link" } });
    socket().server({ type: "card", card: reminder });
    await vi.waitFor(() => expect(offers()).toEqual([{ kind: "push_permission", reason: expect.stringContaining("cuando sea la hora") }]));
    socket().server({ type: "card", card: { ...reminder, reminderId: "r2" } });
    await Promise.resolve();
    expect(offers()).toHaveLength(1);
  });

  it("stays quiet where notifications are on, blocked or need installing first", async () => {
    for (const status of ["on", "blocked", "install"]) {
      const { socket, offers } = offerSetup(status);
      socket().server({ type: "card", card: reminder });
      await Promise.resolve();
      await Promise.resolve();
      expect(offers()).toEqual([]);
    }
  });
});

describe("Session text turns", () => {
  it("goes from connecting to idle with the owner's data", () => {
    const { session, connect } = setup();
    expect(session.getSnapshot().state).toBe("offline");
    connect();
    expect(session.getSnapshot()).toMatchObject({ state: "idle", ownerName: "Test", connection: "ready" });
  });

  it("sends the text, follows the server states and reports first text latency", () => {
    const { session, socket, connect, advance } = setup();
    connect();
    expect(session.sendText("  hola  ")).toBe(true);
    expect(socket().last("user.text")).toMatchObject({ text: "hola", replyMode: "text", conversationId: CONVERSATION });
    const turnId = socket().last("user.text")?.turnId as string;
    expect(session.getSnapshot()).toMatchObject({ state: "thinking", busy: true });
    expect(session.getSnapshot().thread.messages[0]).toMatchObject({ role: "user", text: "hola" });

    socket().server({ type: "state", state: "using_tool", turnId, tool: "agenda" });
    expect(session.getSnapshot().state).toBe("using_tool");
    advance(850);
    socket().server({ type: "assistant.delta", turnId, text: "Buenas" });
    socket().server({ type: "assistant.done", turnId, messageId: "m1", text: "Buenas", interrupted: false });
    socket().server({ type: "turn.end", turnId, status: "completed" });
    socket().server({ type: "state", state: "idle" });
    expect(session.getSnapshot()).toMatchObject({ state: "idle", busy: false });
    expect(socket().last("client.metrics")).toEqual({ type: "client.metrics", turnId, firstTextMs: 850 });
  });

  it("sends attachments with or without text and shows them in the owner's bubble", () => {
    const { session, socket, connect } = setup();
    connect();
    const photo = { kind: "attachment" as const, attachmentId: "5b0f8c3e-7a4b-4c1d-9e2f-0a1b2c3d4e5f", name: "foto.jpg", mediaType: "image/jpeg", size: 2048 };
    expect(session.sendText("  ", [photo])).toBe(true);
    expect(socket().last("user.text")).toMatchObject({ text: "", attachments: [photo.attachmentId] });
    expect(session.getSnapshot().thread.messages[0]).toMatchObject({ role: "user", text: "", cards: [photo] });
  });

  it("says a pasted text is too long instead of sending it", () => {
    const { session, socket, connect } = setup();
    connect();
    expect(session.sendText("a".repeat(20_001))).toBe(false);
    expect(socket().last("user.text")).toBeUndefined();
    expect(session.getSnapshot().notice?.text).toBe("El mensaje es muy largo: tiene 20.001 caracteres y el máximo es 20.000. No se envió.");
    expect(session.sendText("a".repeat(20_000))).toBe(true);
  });

  it("refuses to send while offline and keeps the notice", () => {
    const { session } = setup();
    expect(session.sendText("hola")).toBe(false);
    expect(session.getSnapshot().notice?.level).toBe("warning");
    expect(session.sendText("   ")).toBe(false);
  });

  it("cuts the running turn from the stop button", () => {
    const { session, socket, connect } = setup();
    connect();
    session.sendText("contame algo largo");
    const turnId = socket().last("user.text")?.turnId;
    session.stopAll();
    expect(socket().last("turn.cancel")).toEqual({ type: "turn.cancel", turnId, reason: "user_stop" });
    expect(session.getSnapshot().state).toBe("idle");
  });

  it("falls back to offline when the socket drops", () => {
    const { session, socket, connect } = setup();
    connect();
    session.sendText("hola");
    socket().handlers.close(1006);
    expect(session.getSnapshot()).toMatchObject({ state: "offline", busy: false });
  });

  it("asks for a new login when the session expired", async () => {
    const { session, socket, connect } = setup({ isSessionValid: async () => false });
    connect();
    socket().handlers.close(4001);
    await vi.advanceTimersByTimeAsync(10);
    expect(session.getSnapshot().needsLogin).toBe(true);
  });

  it("applies player commands that arrive before the card is mounted", () => {
    const { session, socket, connect } = setup();
    connect();
    const calls: string[] = [];
    socket().server({ type: "player.command", requestId: "r1", action: "play" });
    session.registerPlayer("r1", { play: () => calls.push("play"), pause: () => calls.push("pause") });
    socket().server({ type: "player.command", requestId: "r1", action: "pause" });
    expect(calls).toEqual(["play", "pause"]);
    session.reportPlayer("r1", "dQw4w9WgXcQ", "playing");
    expect(socket().last("player.state")).toMatchObject({ requestId: "r1", state: "playing" });
  });
});

describe("Session voice turns", () => {
  it("degrades to text when the server has no speech-to-text", async () => {
    const { session, connect, engine } = setup();
    connect();
    await session.toggleMicrophone();
    expect(session.getSnapshot()).toMatchObject({ micOpen: false });
    expect(session.getSnapshot().notice?.text).toContain("voz");
    expect(engine()).toBeUndefined();
  });

  it("reports a denied microphone without opening it", async () => {
    const { session, connect, engine } = setup();
    connect(true);
    await session.toggleMicrophone();
    await session.toggleMicrophone();
    engine().micError = new MicError("denied");
    await session.toggleMicrophone();
    expect(session.getSnapshot().micOpen).toBe(false);
    expect(session.getSnapshot().notice?.text).toContain("permiso");
  });

  it("captures an utterance, sends it, plays the reply and keeps listening for a follow-up", async () => {
    const { session, socket, engine, connect, advance } = setup();
    connect(true);
    await session.toggleMicrophone();
    expect(session.getSnapshot()).toMatchObject({ micOpen: true, state: "listening" });

    engine().feed(0.0008, 40);
    engine().feed(0.1, 25);
    const begin = socket().last("audio.begin");
    expect(begin).toMatchObject({ replyMode: "voice", format: { sampleRate: 16000 } });
    const turnId = begin?.turnId as string;
    expect(session.getSnapshot().state).toBe("listening");
    expect(socket().binaryFrames().every((f) => f.kind === BinaryFrameKind.micAudio && f.turnId === turnId)).toBe(true);
    expect(socket().binaryFrames().length).toBeGreaterThanOrEqual(25);

    advance(1000);
    engine().feed(0.0008, 60);
    expect(socket().last("audio.end")).toEqual({ type: "audio.end", turnId, reason: "silence" });
    expect(session.getSnapshot().state).toBe("transcribing");

    socket().server({ type: "transcript", turnId, text: "qué hora es", final: true });
    socket().server({ type: "state", state: "thinking", turnId });
    advance(1500);
    socket().server({ type: "audio.begin", turnId, format: { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 }, processed: false });
    socket().server({ type: "state", state: "speaking", turnId });
    socket().server({ type: "audio.reply", turnId });
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, turnId, pcm16ToBytes(new Int16Array(2400).fill(500))));
    expect(session.getSnapshot().state).toBe("speaking");
    expect(engine().context.sources).toHaveLength(1);

    socket().server({ type: "audio.end", turnId, reason: "complete" });
    socket().server({ type: "turn.end", turnId, status: "completed" });
    socket().server({ type: "state", state: "idle" });
    expect(session.getSnapshot().state).toBe("speaking");
    engine().context.sources[0]?.finish();
    expect(session.getSnapshot().state).toBe("listening");
    const metrics = socket().last("client.metrics");
    expect(metrics?.turnId).toBe(turnId);
    expect(metrics?.firstAudioMs).toBe(1620);

    vi.advanceTimersByTime(11_999);
    expect(session.getSnapshot().micOpen).toBe(true);
    vi.advanceTimersByTime(1);
    expect(session.getSnapshot()).toMatchObject({ micOpen: false, state: "idle" });
    expect(engine().frames).toBeNull();
  });

  it("times the reply itself, not the acknowledgment that played before it", async () => {
    const { session, socket, engine, connect, advance } = setup();
    connect(true);
    session.sendText("buscame algo");
    const turnId = socket().last("user.text")?.turnId as string;
    advance(1000);
    socket().server({ type: "audio.begin", turnId, format: { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 }, processed: false });
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, turnId, pcm16ToBytes(new Int16Array(24000))));
    advance(500);
    socket().server({ type: "audio.reply", turnId });
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, turnId, pcm16ToBytes(new Int16Array(2400))));
    socket().server({ type: "audio.end", turnId, reason: "complete" });
    socket().server({ type: "turn.end", turnId, status: "completed" });
    expect(engine().context.sources).toHaveLength(2);
    expect(socket().last("client.metrics")).toMatchObject({ turnId, firstAudioMs: 1500 + 1120 });
  });

  it("plays a new reply at full volume after an interruption the server confirmed", async () => {
    const { session, socket, engine, connect } = setup();
    connect(true);
    await session.toggleMicrophone();
    engine().feed(0.0008, 40);
    session.sendText("contame un cuento");
    const first = socket().last("user.text")?.turnId as string;
    socket().server({ type: "audio.begin", turnId: first, format: { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 }, processed: false });
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, first, pcm16ToBytes(new Int16Array(24000))));
    engine().feed(0.0008, 30);
    engine().feed(0.5, 18);
    const candidate = socket().last("audio.begin")?.turnId as string;
    expect(engine().ducked).toBe(true);
    socket().server({ type: "audio.begin", turnId: candidate, format: { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 }, processed: false });
    expect(engine().ducked).toBe(false);
    expect(engine().player.turnId).toBe(candidate);
  });

  it("never plays a cut turn's audio, even when it had not started when the owner cut it", async () => {
    const { session, socket, engine, connect } = setup();
    connect(true);
    session.sendText("hablame");
    const cut = socket().last("user.text")?.turnId as string;
    session.sendText("mejor otra cosa");
    expect(socket().last("turn.cancel")).toMatchObject({ turnId: cut, reason: "superseded" });
    socket().server({ type: "audio.begin", turnId: cut, format: { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 }, processed: false });
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, cut, pcm16ToBytes(new Int16Array(2400))));
    expect(engine()?.player.turnId ?? null).toBeNull();
    expect(engine()?.context.sources ?? []).toHaveLength(0);
  });

  it("drops speech frames of a turn the owner cut", async () => {
    const { session, socket, engine, connect } = setup();
    connect(true);
    await session.toggleMicrophone();
    session.sendText("hablame");
    const turnId = socket().last("user.text")?.turnId as string;
    socket().server({ type: "audio.begin", turnId, format: { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 }, processed: false });
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, turnId, pcm16ToBytes(new Int16Array(2400))));
    expect(engine().context.sources).toHaveLength(1);

    session.stopAll();
    expect(engine().context.sources[0]?.stopped).toBe(true);
    expect(engine().frames).toBeNull();
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, turnId, pcm16ToBytes(new Int16Array(2400))));
    expect(engine().context.sources).toHaveLength(1);
    expect(session.getSnapshot().micOpen).toBe(false);
  });

  it("interrupts the reply when the owner speaks over it", async () => {
    const { session, socket, engine, connect } = setup();
    connect(true);
    await session.toggleMicrophone();
    engine().feed(0.0008, 40);
    session.sendText("contame un cuento");
    const turnId = socket().last("user.text")?.turnId as string;
    socket().server({ type: "state", state: "speaking", turnId });
    socket().server({ type: "audio.begin", turnId, format: { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 }, processed: false });
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, turnId, pcm16ToBytes(new Int16Array(24000))));

    engine().feed(0.0008, 30);
    engine().feed(0.5, 20);
    expect(socket().last("audio.begin")).toMatchObject({ duringPlayback: true });
    expect(socket().last("turn.cancel")).toBeUndefined();
    expect(engine().ducked).toBe(true);
    expect(engine().context.sources[0]?.stopped).toBe(false);

    engine().feed(0.5, 30);
    expect(socket().last("turn.cancel")).toMatchObject({ turnId, reason: "barge_in" });
    expect(engine().context.sources[0]?.stopped).toBe(true);
    expect(engine().ducked).toBe(false);
    expect(socket().last("audio.begin")?.turnId).not.toBe(turnId);
    expect(session.getSnapshot().state).toBe("listening");
  });

  it("keeps the reply playing at full volume when the speech over it was a backchannel", async () => {
    const { session, socket, engine, connect } = setup();
    connect(true);
    await session.toggleMicrophone();
    engine().feed(0.0008, 40);
    session.sendText("contame un cuento");
    const turnId = socket().last("user.text")?.turnId as string;
    socket().server({ type: "audio.begin", turnId, format: { encoding: "pcm_s16le", sampleRate: 24000, channels: 1 }, processed: false });
    socket().handlers.binary(encodeAudioFrame(BinaryFrameKind.ttsAudio, turnId, pcm16ToBytes(new Int16Array(24000))));
    engine().feed(0.0008, 30);
    engine().feed(0.5, 18);
    const candidate = socket().last("audio.begin")?.turnId as string;
    expect(engine().ducked).toBe(true);

    socket().server({ type: "turn.end", turnId: candidate, status: "cancelled" });
    expect(engine().ducked).toBe(false);
    expect(engine().context.sources[0]?.stopped).toBe(false);
    expect(socket().json().some((message) => message.type === "turn.cancel" && message.turnId === turnId)).toBe(false);
  });

  it("tells the server about pauses and stops streaming when the server closes the turn", async () => {
    const detectors: DetectorFactory = () => {
      const vad = new SpeechVad();
      return { push: (pcm) => vad.push(Math.abs(pcm[0] ?? 0) > 1000 ? 0.9 : 0.05), reset: () => vad.reset(), get voicedMs() { return vad.voicedTotalMs; } };
    };
    const { session, socket, engine, connect } = setup({ loadDetectors: async () => detectors });
    connect(true);
    await session.enableAudio();
    engine().report = { supported: {}, applied: {}, contextSampleRate: 48000 };
    await session.startCall();
    await Promise.resolve();
    engine().feed(0.1, 20);
    const turnId = socket().last("audio.begin")?.turnId as string;
    engine().feed(0.0008, 25);
    expect(socket().json().filter((message) => message.type === "audio.pause")).toEqual([
      { type: "audio.pause", turnId, tentative: true },
      { type: "audio.pause", turnId },
    ]);
    expect(socket().last("audio.end")).toBeUndefined();

    socket().server({ type: "state", state: "transcribing", turnId });
    const streamed = socket().binaryFrames().filter((frame) => frame.turnId === turnId).length;
    engine().feed(0.0008, 10);
    expect(socket().binaryFrames().filter((frame) => frame.turnId === turnId)).toHaveLength(streamed);
    expect(socket().last("client.audio")).toMatchObject({ detector: "silero" });
  });

  it("keeps a thinking turn alive when the owner speaks before the reply starts", async () => {
    const { session, socket, engine, connect } = setup();
    connect(true);
    await session.toggleMicrophone();
    engine().feed(0.0008, 40);
    session.sendText("qué tengo mañana");
    const turnId = socket().last("user.text")?.turnId as string;
    socket().server({ type: "state", state: "thinking", turnId });

    engine().feed(0.0008, 30);
    engine().feed(0.5, 30);
    expect(socket().last("turn.cancel")).toBeUndefined();
    expect(socket().last("audio.begin")?.turnId).toEqual(expect.any(String));
    expect(socket().last("audio.begin")?.turnId).not.toBe(turnId);
  });

  it("asks for the Construir chat, keeps it and sends requests and stops", () => {
    const { session, socket, connect } = setup();
    connect(true);
    session.refreshBuild();
    expect(socket().last("build.list")).toEqual({ type: "build.list", sessions: true });
    const chat = { sessionId: "s1", sessions: [], projects: [{ id: "jarvis", name: "JARVIS" }], messages: [{ id: 1, role: "owner" as const, text: "hola", at: "2026-11-28T10:00:00.000Z" }], state: { status: "idle" as const, steps: [] } };
    socket().server({ type: "build.chat", ...chat });
    expect(session.getSnapshot().buildChat).toEqual(chat);

    expect(session.requestBuild("  agregá un botón  ")).toBe(true);
    expect(socket().last("build.request")).toEqual({ type: "build.request", text: "agregá un botón", sessionId: "s1" });
    expect(session.requestBuild("   ")).toBe(false);
    session.stopBuild();
    expect(socket().last("build.stop")).toEqual({ type: "build.stop", sessionId: "s1" });
    session.refreshBuild("s2");
    expect(socket().last("build.list")).toEqual({ type: "build.list", sessions: true, sessionId: "s2" });
    session.manageBuildSession("rename", { sessionId: "s1", name: "Botones" });
    expect(socket().last("build.session")).toEqual({ type: "build.session", action: "rename", sessionId: "s1", name: "Botones" });
    session.viewBuild(null);
    expect(socket().last("build.view")).toEqual({ type: "build.view", sessionId: null });
  });

  it("opens every new Construir session on JARVIS and sends an answer once, to the session that asked", () => {
    const { session, socket, connect } = setup();
    connect(true);
    session.manageBuildSession("create");
    expect(socket().last("build.session")).toEqual({ type: "build.session", action: "create" });
    socket().server({ type: "build.chat", sessionId: "s1", sessions: [], projects: [], messages: [], state: { status: "idle", steps: [] } });
    expect(session.requestBuild("Azul, Rojo", [], { sessionId: "s2", to: 7 })).toBe(true);
    expect(socket().last("build.request")).toEqual({ type: "build.request", text: "Azul, Rojo", sessionId: "s2", answerTo: 7 });
  });

  it("applies Construir's pushed changes: a message written in place is replaced, a new one appended", () => {
    const { session, socket, connect } = setup();
    connect(true);
    socket().server({ type: "build.update", messages: [{ id: 9, role: "assistant", text: "suelto", at: "2026-12-07T10:00:00.000Z" }], state: { status: "working", steps: [] } });
    expect(session.getSnapshot().buildChat).toBeNull();

    const owner = { id: 1, role: "owner" as const, text: "hola", at: "2026-12-07T10:00:00.000Z" };
    socket().server({ type: "build.chat", sessionId: "s1", messages: [owner, { id: 2, role: "assistant", text: "Ya", at: "2026-12-07T10:00:01.000Z" }], state: { status: "working", steps: [] } });
    socket().server({
      type: "build.update",
      messages: [
        { id: 2, role: "assistant", text: "Ya está", at: "2026-12-07T10:00:01.000Z" },
        { id: 3, role: "assistant", text: "¿Azul o rojo?", at: "2026-12-07T10:00:02.000Z", options: ["Azul", "Rojo"] },
      ],
      state: { status: "idle", steps: [] },
    });
    expect(session.getSnapshot().buildChat).toEqual({
      sessionId: "s1",
      sessions: [],
      projects: [],
      messages: [owner, { id: 2, role: "assistant", text: "Ya está", at: "2026-12-07T10:00:01.000Z" }, { id: 3, role: "assistant", text: "¿Azul o rojo?", at: "2026-12-07T10:00:02.000Z", options: ["Azul", "Rojo"] }],
      state: { status: "idle", steps: [] },
    });
    socket().server({ type: "build.update", sessionId: "other", sessions: [], messages: [{ id: 9, role: "assistant", text: "de otra sesión", at: "2026-12-07T10:00:03.000Z" }], state: { status: "working", steps: [] } });
    expect(session.getSnapshot().buildChat?.messages).toHaveLength(3);
  });

  it("closes the microphone when the conversation ends", async () => {
    const { session, socket, connect } = setup();
    connect(true);
    await session.toggleMicrophone();
    socket().server({ type: "conversation.end", conversationId: CONVERSATION, reason: "farewell" });
    expect(session.getSnapshot().micOpen).toBe(false);
  });
});

describe("Session integration result", () => {
  it("shows the outcome after the history loads and keeps it out of the way before", () => {
    const { session, connect } = setup();
    session.showIntegrationResult({ provider: "gmail", status: "connected", label: "personal", reason: null });
    expect(session.getSnapshot().thread.messages).toEqual([]);
    connect();
    const messages = session.getSnapshot().thread.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe("system");
    expect(messages[0]?.cards[0]).toMatchObject({ kind: "integration", status: "connected" });
  });

  it("shows it immediately when the conversation is already loaded", () => {
    const { session, connect } = setup();
    connect();
    session.showIntegrationResult({ provider: "gmail", status: "error", label: "work", reason: "denied" });
    expect(session.getSnapshot().thread.messages[0]?.cards[0]).toMatchObject({ status: "error", actionLabel: "Reintentar" });
  });
});

describe("speaker, voice notes and calls", () => {
  it("speaks replies to typed messages unless the speaker is muted", () => {
    const { session, socket, connect } = setup();
    connect(true);
    if (!session.getSnapshot().speakerOn) session.toggleSpeaker();
    session.sendText("hola");
    expect(socket().last("user.text")).toMatchObject({ replyMode: "voice" });
    socket().server({ type: "state", state: "idle" });
    session.toggleSpeaker();
    expect(session.getSnapshot().speakerOn).toBe(false);
    session.sendText("de nuevo");
    expect(socket().last("user.text")).toMatchObject({ replyMode: "text" });
    session.toggleSpeaker();
  });

  it("dictates into the composer: records until stopped and returns the text without sending a turn", async () => {
    const { session, socket, engine, connect } = setup();
    connect(true);
    await session.startDictation();
    expect(session.getSnapshot()).toMatchObject({ dictation: "recording", state: "listening" });
    const begin = socket().last("audio.begin");
    expect(begin).toMatchObject({ purpose: "dictation" });
    const turnId = begin?.turnId as string;
    engine().feed(0.1, 10);
    expect(socket().binaryFrames().filter((frame) => frame.turnId === turnId)).toHaveLength(10);
    session.stopDictation();
    expect(socket().last("audio.end")).toEqual({ type: "audio.end", turnId });
    expect(session.getSnapshot()).toMatchObject({ dictation: "transcribing" });
    expect(engine().frames).toBeNull();

    socket().server({ type: "transcript", turnId, text: "comprar", final: false });
    socket().server({ type: "transcript", turnId, text: "comprar pan", final: true });
    expect(session.getSnapshot()).toMatchObject({ dictation: "idle", dictated: { id: 1, text: "comprar pan" } });
    expect(session.getSnapshot().thread.messages).toHaveLength(0);
    expect(socket().last("user.text")).toBeUndefined();
  });

  it("transcribes a dictation on the iPhone without sending its audio to the server", async () => {
    const transcribe = vi.fn(async (_pcm: Uint8Array) => "comprar pan" as string | null);
    const { session, socket, engine, connect } = setup({ phoneDictation: { available: async () => true, transcribe } });
    connect(true);
    await session.startDictation();
    expect(session.getSnapshot()).toMatchObject({ dictation: "recording" });
    engine().feed(0.1, 10);
    session.stopDictation();
    await vi.advanceTimersByTimeAsync(0);
    expect(transcribe).toHaveBeenCalledOnce();
    expect(transcribe.mock.calls[0]?.[0].length).toBeGreaterThan(0);
    expect(session.getSnapshot()).toMatchObject({ dictation: "idle", dictated: { id: 1, text: "comprar pan" } });
    expect(socket().last("audio.begin")).toBeUndefined();
    expect(socket().last("audio.end")).toBeUndefined();
    expect(socket().binaryFrames()).toHaveLength(0);
  });

  it("sends the dictation to the server when the iPhone cannot transcribe it", async () => {
    const { session, socket, engine, connect } = setup({ phoneDictation: { available: async () => true, transcribe: async () => null } });
    connect(true);
    await session.startDictation();
    engine().feed(0.1, 5);
    session.stopDictation();
    await vi.advanceTimersByTimeAsync(0);
    const begin = socket().last("audio.begin");
    expect(begin).toMatchObject({ purpose: "dictation" });
    const turnId = begin?.turnId as string;
    expect(socket().binaryFrames().filter((frame) => frame.turnId === turnId)).toHaveLength(5);
    expect(socket().last("audio.end")).toEqual({ type: "audio.end", turnId });
    socket().server({ type: "transcript", turnId, text: "comprar pan", final: true });
    expect(session.getSnapshot()).toMatchObject({ dictation: "idle", dictated: { text: "comprar pan" } });
  });

  it("sends the dictation to the server when the iPhone hears nothing or takes too long", async () => {
    const { session, socket, engine, connect } = setup({ phoneDictation: { available: async () => true, transcribe: () => new Promise<string>(() => undefined) } });
    connect(true);
    await session.startDictation();
    engine().feed(0.1, 5);
    session.stopDictation();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(socket().last("audio.begin")).toMatchObject({ purpose: "dictation" });
    expect(socket().last("audio.end")).toBeDefined();
  });

  it("does not open a second recorder when the mic is tapped twice while the iPhone is asked", async () => {
    const { session, socket, connect } = setup({ phoneDictation: { available: async () => true, transcribe: async () => "hola" } });
    connect(true);
    await Promise.all([session.startDictation(), session.startDictation()]);
    expect(session.getSnapshot()).toMatchObject({ dictation: "recording" });
    expect(socket().binaryFrames()).toHaveLength(0);
  });

  it("drops a dictation on the iPhone that was cancelled while it transcribed", async () => {
    let finish: (text: string) => void = () => undefined;
    const transcribe = () => new Promise<string>((resolve) => (finish = resolve));
    const { session, engine, connect } = setup({ phoneDictation: { available: async () => true, transcribe } });
    connect(true);
    await session.startDictation();
    engine().feed(0.1, 3);
    session.stopDictation();
    session.cancelDictation();
    finish("tarde");
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot()).toMatchObject({ dictation: "idle", dictated: null });
  });

  it("shows what was heard while dictating and keeps the recording to send it again when the transcript fails", async () => {
    vi.useFakeTimers();
    try {
      const { session, socket, engine, connect } = setup();
      connect(true);
      await session.startDictation();
      const first = socket().last("audio.begin")?.turnId as string;
      engine().feed(0.1, 5);
      socket().server({ type: "transcript", turnId: first, text: "comprar", final: false });
      expect(session.getSnapshot().dictationPartial).toBe("comprar");
      session.stopDictation();
      socket().server({ type: "error", code: "stt_failed", message: "No pude transcribir el audio.", turnId: first, retryable: true });
      expect(session.getSnapshot()).toMatchObject({ dictation: "transcribing", notice: null });
      await vi.advanceTimersByTimeAsync(2000);
      const retry = socket().last("audio.begin");
      expect(retry?.turnId).not.toBe(first);
      expect(socket().binaryFrames().filter((frame) => frame.turnId === retry?.turnId)).toHaveLength(5);
      expect(socket().last("audio.end")).toEqual({ type: "audio.end", turnId: retry?.turnId });
      socket().server({ type: "transcript", turnId: retry?.turnId as string, text: "comprar pan", final: true });
      expect(session.getSnapshot()).toMatchObject({ dictation: "idle", dictationPartial: "", dictated: { text: "comprar pan" } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands over what was understood when every retry fails, and resends after a dropped connection", async () => {
    vi.useFakeTimers();
    try {
      const { session, socket, engine, connect } = setup();
      connect(true);
      await session.startDictation();
      let turn = socket().last("audio.begin")?.turnId as string;
      engine().feed(0.1, 3);
      socket().server({ type: "transcript", turnId: turn, text: "comprar pan", final: false });
      session.stopDictation();
      for (let attempt = 0; attempt < 3; attempt++) {
        socket().server({ type: "error", code: "stt_failed", message: "x", turnId: turn, retryable: true });
        await vi.advanceTimersByTimeAsync(2000);
        turn = socket().last("audio.begin")?.turnId as string;
        if (attempt < 2) socket().server({ type: "transcript", turnId: turn, text: "comprar pan", final: false });
      }
      expect(session.getSnapshot()).toMatchObject({ dictation: "idle", dictated: { text: "comprar pan" } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not stay dead when the phone's audio freezes: it gives up, says so and works again on the next try", async () => {
    vi.useFakeTimers();
    try {
      const { session, socket, engine, connect } = setup();
      connect(true);
      await session.enableAudio();
      engine().hangResume = true;
      const stuck = session.startDictation();
      await vi.advanceTimersByTimeAsync(5000);
      await stuck;
      expect(session.getSnapshot()).toMatchObject({ dictation: "idle" });
      expect(session.getSnapshot().notice?.text).toContain("No pude abrir el micrófono");
      await session.startDictation();
      expect(session.getSnapshot().dictation).toBe("recording");
      expect(socket().last("audio.begin")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up a microphone that never opens after 20 seconds and records on the next try", async () => {
    vi.useFakeTimers();
    try {
      const { session, engine, connect } = setup();
      connect(true);
      await session.enableAudio();
      engine().hangMic = true;
      const stuck = session.startDictation();
      await vi.advanceTimersByTimeAsync(21_000);
      await stuck;
      expect(engine().abandoned).toBe(1);
      expect(session.getSnapshot().dictation).toBe("idle");
      engine().hangMic = false;
      await session.startDictation();
      expect(session.getSnapshot().dictation).toBe("recording");
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a cancelled dictation, even when its transcript arrives later", async () => {
    const { session, socket, connect } = setup();
    connect(true);
    await session.startDictation();
    const turnId = socket().last("audio.begin")?.turnId as string;
    session.cancelDictation();
    expect(socket().last("turn.cancel")).toMatchObject({ turnId, reason: "user_stop" });
    socket().server({ type: "transcript", turnId, text: "esto no", final: true });
    expect(session.getSnapshot()).toMatchObject({ dictation: "idle", dictated: null });
    expect(session.getSnapshot().thread.messages).toHaveLength(0);

    const pending = session.startDictation();
    session.cancelDictation();
    await pending;
    expect(socket().json().filter((message) => message.type === "audio.begin")).toHaveLength(1);
  });

  it("asks the composer to send a dictation when the owner taps send instead of write", async () => {
    const { session, socket, connect } = setup();
    connect(true);
    await session.startDictation();
    const turnId = socket().last("audio.begin")?.turnId as string;
    session.stopDictation(true);
    socket().server({ type: "transcript", turnId, text: "comprar pan", final: true });
    expect(session.getSnapshot().dictated).toEqual({ id: 1, text: "comprar pan", send: true });
  });

  it("reports what the browser really applied to the microphone", async () => {
    const { session, socket, engine, connect } = setup();
    connect(true);
    await session.enableAudio();
    engine().report = { supported: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, applied: { echoCancellation: true, noiseSuppression: false, autoGainControl: true, sampleRate: 48000, channelCount: 1 }, contextSampleRate: 48000 };
    await session.startCall();
    expect(socket().last("client.audio")).toEqual({ type: "client.audio", ...engine().report, detector: "energy" });
  });

  it("plays the welcome on the chat as JARVIS speaking, without opening the microphone", async () => {
    const { session, engine, connect } = setup();
    connect(true);
    const played = session.playWelcome(new ArrayBuffer(8));
    await vi.waitFor(() => expect(engine().clipPlaying).toBe(true));
    expect(session.getSnapshot()).toMatchObject({ callActive: false, state: "speaking", micOpen: false });
    engine().endClip();
    expect(await played).toBe(true);
    expect(engine().clips).toEqual([8]);
    expect(session.getSnapshot()).toMatchObject({ state: "idle", audioBlocked: false });
  });

  it("answers that the sound is still held, so the welcome waits for the owner's touch", async () => {
    const { session, engine, connect } = setup();
    connect(true);
    await session.enableAudio();
    engine().running = false;
    engine().resume = async () => {};
    expect(await session.playWelcome(new ArrayBuffer(4))).toBe(false);
    expect(engine().clips).toEqual([]);
    expect(session.getSnapshot().audioBlocked).toBe(false);
  });

  it("asks whether JARVIS's voice can speak and does not open a call when it cannot", async () => {
    const { session, socket, connect, engine, voice } = setup();
    voice.answer = { available: false, reason: "ElevenLabs se quedó sin créditos" };
    connect(true);
    await session.startCall();
    expect(socket().last("voice.check")).toEqual({ type: "voice.check" });
    expect(engine().micStarts).toBe(0);
    expect(socket().last("call.state")).toBeUndefined();
    expect(session.getSnapshot()).toMatchObject({
      callActive: false,
      micOpen: false,
      notice: { level: "warning", text: "No puedo empezar la llamada: ElevenLabs se quedó sin créditos. El chat por escrito sigue funcionando." },
    });
    expect(session.sendText("¿Qué hora es?")).toBe(true);
  });

  it("goes ahead in JARVIS's voice when the server does not answer the check", async () => {
    const { session, connect, voice } = setup();
    voice.answer = null;
    connect(true);
    const starting = session.startCall();
    await vi.advanceTimersByTimeAsync(5000);
    await starting;
    expect(session.getSnapshot()).toMatchObject({ callActive: true, testVoice: false });
  });

  it("ends the call and says why when the voice is lost in the middle of a reply", async () => {
    const { session, socket, connect } = setup();
    connect(true);
    await session.startCall();
    socket().server({ type: "voice.status", available: false, reason: "ElevenLabs se quedó sin créditos" });
    expect(socket().last("call.state")).toEqual({ type: "call.state", active: false });
    expect(session.getSnapshot()).toMatchObject({
      callActive: false,
      micOpen: false,
      notice: { level: "warning", text: "Corté la llamada porque la voz de JARVIS dejó de estar disponible: ElevenLabs se quedó sin créditos. El chat por escrito sigue funcionando." },
    });
  });

  it("shows on the call screen when one reply could not be said, and keeps the call", async () => {
    const { session, socket, connect } = setup();
    connect(true);
    await session.startCall();
    socket().server({ type: "notice", level: "warning", code: "voice_failed", message: "No pude decir esta respuesta; quedó escrita en el chat." });
    expect(session.getSnapshot()).toMatchObject({ callActive: true, callHint: "No pude decir esta respuesta; quedó escrita en el chat.", notice: null });
  });

  it("speaks with the device's own voice, labeled as a test, only when a development server allows it", async () => {
    const spoken: string[] = [];
    let finish: () => void = () => {};
    const systemVoice = { speak: vi.fn((text: string, onEnd: () => void) => (spoken.push(text), (finish = onEnd))), cancel: vi.fn() };
    const { session, socket, connect, engine, voice } = setup({ systemVoice });
    voice.answer = { available: false, reason: "ElevenLabs se quedó sin créditos" };
    connect(true, 12_000, true);
    await session.startCall();
    expect(session.getSnapshot()).toMatchObject({ callActive: true, testVoice: true });
    engine().feed(0.0008, 40);
    engine().feed(0.1, 25);
    expect(socket().last("audio.begin")).toMatchObject({ replyMode: "text" });
    const turnId = socket().last("audio.begin")?.turnId as string;
    socket().server({ type: "state", state: "transcribing", turnId });
    socket().server({ type: "assistant.done", turnId, messageId: "m1", text: "Son las **tres**: mirá https://example.com/x", interrupted: false });
    socket().server({ type: "turn.end", turnId, status: "completed" });
    socket().server({ type: "state", state: "idle" });
    expect(spoken).toEqual(["Son las tres: mirá el enlace"]);
    expect(session.getSnapshot().state).toBe("speaking");
    finish();
    expect(session.getSnapshot().state).toBe("listening");
    session.endCall();
    expect(session.getSnapshot().testVoice).toBe(false);
  });

  it("tells the server when a call starts and ends, so it can speak background news", async () => {
    const { session, socket, connect } = setup();
    connect(true);
    await session.startCall();
    expect(socket().last("call.state")).toEqual({ type: "call.state", active: true });
    session.endCall();
    expect(socket().last("call.state")).toEqual({ type: "call.state", active: false });
  });

  it("keeps the screen on for the whole call, so iOS does not lock it and cut the microphone", async () => {
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ release }));
    Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
    try {
      const { session, connect } = setup();
      connect(true);
      await session.startCall();
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith("screen"));
      session.endCall();
      await vi.waitFor(() => expect(release).toHaveBeenCalled());
    } finally {
      Reflect.deleteProperty(navigator, "wakeLock");
    }
  });

  it("opens the microphone again when the owner comes back to a call whose microphone iOS cut", async () => {
    const { session, engine, connect } = setup();
    connect(true);
    await session.startCall();
    expect(engine().micStarts).toBe(1);
    session.wake();
    expect(engine().micStarts).toBe(1);
    engine().micLive = false;
    session.wake();
    await vi.waitFor(() => expect(engine().micStarts).toBe(2));
    expect(session.getSnapshot()).toMatchObject({ callActive: true, micOpen: true });
  });

  it("keeps a call listening past the follow-up window until hang-up, and mutes on demand", async () => {
    const { session, connect } = setup();
    connect(true, 12_000);
    await session.startCall();
    expect(session.getSnapshot()).toMatchObject({ callActive: true, micOpen: true, state: "listening" });
    vi.advanceTimersByTime(10 * 60_000);
    expect(session.getSnapshot().micOpen).toBe(true);

    await session.toggleCallMute();
    expect(session.getSnapshot()).toMatchObject({ callActive: true, callMuted: true, micOpen: false });
    await session.toggleCallMute();
    expect(session.getSnapshot()).toMatchObject({ callMuted: false, micOpen: true });

    session.endCall();
    expect(session.getSnapshot()).toMatchObject({ callActive: false, micOpen: false });
  });

  it("stays muted when the microphone cannot open again, so the button matches the real microphone", async () => {
    const { session, connect, engine } = setup();
    connect(true);
    await session.startCall();
    await session.toggleCallMute();
    engine().micError = new MicError("denied");
    await session.toggleCallMute();
    expect(session.getSnapshot()).toMatchObject({ callActive: true, callMuted: true, micOpen: false });
    expect(session.getSnapshot().notice?.level).toBe("warning");
  });
});
