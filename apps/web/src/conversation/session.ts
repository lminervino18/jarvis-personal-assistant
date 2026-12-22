import {
  MAX_TEXT_CHARS,
  STT_INPUT_FORMAT,
  type AssistantState,
  type AudioFormat,
  type Card,
  type ClientMessage,
  type PhoneActionKind,
  type PhoneDevice,
  type ReplyMode,
  type ServerAssistantState,
  type ServerMessage,
  type TaskCardAction,
  type ViewportReport,
} from "@jarvis/contracts";
import type { AttachmentCard } from "../attachments/upload.js";
import type { ActivityRegistration, NativeDevice } from "../native/app.js";
import { ActivityStore } from "../activity/activity-store.js";
import { MicError, type AudioEngine } from "../audio/engine.js";
import { concatBytes, levelFromDbfs, pcm16ToBytes, rmsDbfs } from "../audio/pcm.js";
import type { PcmPlayerOptions } from "../audio/playback.js";
import { speakable, type SystemVoice } from "../audio/system-voice.js";
import { VoiceLoop, type DetectorFactory } from "../audio/voice-loop.js";
import { ProtocolClient, defaultSocketUrl, type CloseInfo, type ConnectionStatus, type TransportFactory } from "../protocol/client.js";
import { deriveState, isBusy } from "./assistant-state.js";
import { newlyWorking, openBuildChat, updateBuildChat, type BuildChat } from "./build-sessions.js";
import { integrationResultCard, type IntegrationResult } from "./integration-result.js";
import { emptyThread, reduceThread, type ThreadEvent, type ThreadState } from "./thread.js";

export type Capabilities = Extract<ServerMessage, { type: "ready" }>["capabilities"];
export type PlayerReport = Extract<ClientMessage, { type: "player.state" }>["state"];
type PlayerCommand = Extract<ServerMessage, { type: "player.command" }>;

export interface Notice {
  id: number;
  level: "info" | "warning" | "error";
  text: string;
}

export interface SessionSnapshot {
  connection: ConnectionStatus;
  state: AssistantState;
  busy: boolean;
  thread: ThreadState;
  capabilities: Capabilities | null;
  ownerName: string | null;
  micOpen: boolean;
  /** Replies to typed and dictated messages are spoken. A call always speaks. */
  speakerOn: boolean;
  callActive: boolean;
  /** Development only: the call speaks with the device's own voice because JARVIS's is out. */
  testVoice: boolean;
  callMuted: boolean;
  dictation: "idle" | "recording" | "transcribing";
  /** What the server has understood so far of the dictation in progress. */
  dictationPartial: string;
  /** The latest dictated text; `id` changes with every new transcript, `send` asks the composer to send it right away. */
  dictated: { id: number; text: string; send: boolean } | null;
  audioBlocked: boolean;
  notice: Notice | null;
  /** The owner is being heard in a call: «Listo» can end the turn by hand. */
  capturing: boolean;
  /** Shown in the call when noise keeps the turn open («tocá Listo»). */
  callHint: string | null;
  needsLogin: boolean;
  /** The Construir conversation and the agent's progress; null until Construir is opened. */
  buildChat: BuildChat | null;
}

export type { BuildChat } from "./build-sessions.js";
export { mergeBuildMessages } from "./build-sessions.js";

export interface Levels {
  input: number;
  output: number;
}

export interface PlayerHandle {
  play(): void;
  pause(): void;
}

export type PushResult = { ok: true } | { ok: false; message: string };

export interface SessionDeps {
  url?: string;
  transport?: TransportFactory;
  createEngine(options: PcmPlayerOptions): AudioEngine;
  isSessionValid?(): Promise<boolean>;
  subscribePush?(publicKey: string): Promise<PushResult & { subscription?: Extract<ClientMessage, { type: "push.subscribe" }>["subscription"] }>;
  /** This device's subscription when notifications are already on, so the server keeps only the live one. */
  currentPushSubscription?(): Promise<Extract<ClientMessage, { type: "push.subscribe" }>["subscription"] | undefined>;
  /** Inside the iPhone app notifications go through APNs: turning them on answers the app's registration. */
  registerDevice?(): Promise<PushResult & { device?: NativeDevice }>;
  /** The app's registration when notifications are already allowed, sent on every connection so a new token is kept. */
  currentDevice?(): Promise<NativeDevice | undefined>;
  /** Offers notifications in the chat the first time something that finishes later starts on a device without them. */
  pushOffer?: { status(): Promise<string>; asked(): boolean; markAsked(): void };
  /** The iPhone app's Live Activity for Construir, started when a session starts real work (never for a question). */
  buildActivity?(request: string): void;
  newId?(): string;
  now?(): number;
  /** Loads the Silero speech detector; without it the volume fallback is used. */
  loadDetectors?(): Promise<DetectorFactory>;
  /** The iPhone app's own call, which goes on with the screen locked; without it the call runs here. */
  nativeCall?: NativeCall;
  /** The iPhone app's own transcription of a dictation, so the audio never leaves the phone; without it the server transcribes. */
  phoneDictation?: PhoneDictation;
  /** What the iPhone app does when JARVIS asks: alarms, reminders with a place, the current location. */
  phone?: PhoneHandler;
  /** The device's own voice, for calls only while the server allows a test voice (development). */
  systemVoice?: SystemVoice;
}

export type PhoneAction = Extract<ServerMessage, { type: "phone.action" }>;
export type PhoneAnswer = Omit<Extract<ClientMessage, { type: "phone.result" }>, "type" | "id">;

/** A dictation transcribed by the iPhone; `transcribe` gives null when the phone could not, and the server takes over. */
export interface PhoneDictation {
  available(): Promise<boolean>;
  transcribe(pcm: Uint8Array): Promise<string | null>;
}

/** The iPhone app's side of the phone actions, or a browser that reads where it is. */
export interface PhoneHandler {
  /** Who runs them; the iPhone app when absent. */
  device?: PhoneDevice;
  /** The kinds this version of the app runs; none outside the app. */
  kinds(): Promise<PhoneActionKind[]>;
  run(action: Omit<PhoneAction, "type" | "seq">): Promise<PhoneAnswer>;
}

/** A call run by the iPhone app: its microphone, voice and socket live there, and the screen only shows it. */
export interface NativeCall {
  /** False when this version of the app cannot run the call. */
  supported(): Promise<boolean>;
  /** Joins the conversation in a call; `opener` is said for the owner once it is up, or in the call already running. */
  start(conversationId: string, opener?: string): Promise<void>;
  end(): void;
  setMuted(muted: boolean): void;
  finishUtterance(): void;
  stopReply(): void;
}

/** What the app reports of its call. */
export interface NativeCallState {
  active: boolean;
  state: AssistantState;
  muted: boolean;
  capturing: boolean;
  hint: string | null;
  /** Why it ended, when it did by itself: the session expired, the iPhone's audio failed or JARVIS's voice is out (its reason in `hint`). */
  ended?: "signedOut" | "unavailable" | "voiceUnavailable";
}

const APP_CALL_ENDED: Record<NonNullable<NativeCallState["ended"]>, string> = {
  signedOut: "La sesión venció y se cortó la llamada. Entrá de nuevo para seguir.",
  unavailable: "Se cortó el audio del iPhone y terminé la llamada.",
  voiceUnavailable: "Corté la llamada porque la voz de JARVIS no está disponible. El chat por escrito sigue funcionando.",
};

type VoiceStatus = Pick<Extract<ServerMessage, { type: "voice.status" }>, "available" | "reason">;

/** How long a call waits for the server to say whether the voice can speak; without an answer it goes ahead. */
const VOICE_CHECK_MS = 5000;
const VOICE_NOT_CONFIGURED = "la voz no está configurada en el servidor";
const callRefused = (reason = "la voz de JARVIS no está disponible") => `No puedo empezar la llamada: ${reason}. El chat por escrito sigue funcionando.`;
const callLost = (reason = "no dijo por qué") => `Corté la llamada porque la voz de JARVIS dejó de estar disponible: ${reason}. El chat por escrito sigue funcionando.`;

interface TurnTiming {
  inputEndedAt: number;
  voice: boolean;
  firstTextMs?: number;
  /** When the reply itself is first heard; an acknowledgment before it does not count. */
  firstAudioMs?: number;
  /** The server said the next audio is the reply itself (`audio.reply`). */
  replyNext?: boolean;
  ended: boolean;
}

const MAX_VIEWPORT_REPORTS = 6;
const FINISHES_LATER: ReadonlySet<Card["kind"]> = new Set(["reminder", "task", "video", "studio", "app", "edit"]);
const REMINDER_OFFER = "¿Te aviso en el teléfono cuando sea la hora? Así te llega aunque no tengas JARVIS abierto.";
const WORK_OFFER = "¿Te aviso cuando termine? Así no hace falta que tengas JARVIS abierto.";
const MAX_DICTATION_RETRIES = 2;
const DICTATION_LIMIT_MS = (12 * 60 - 3) * 1000;
const DICTATION_RETRY_MS = 1500;
const PHONE_DICTATION_GRACE_MS = 15_000;
const PHONE_BYTES_PER_SECOND = 32_000;
/** How long the audio may take to wake up, and the microphone to open (a permission prompt can take a while). */
const AUDIO_WAKE_MS = 4000;
const MIC_OPEN_MS = 20_000;
const MAX_CAPTURE_REPORTS = 3;
const INITIAL_LISTEN_MS = 12_000;
const CALL_LISTEN_MS = 5 * 60_000;
const SPEAKER_KEY = "jarvis.speaker";
const PLAYBACK_LEAD_SECONDS = 0.12;
const HISTORY_PAGE = 40;
const SESSION_EXPIRED_CLOSE_CODE = 4001;
const tooLong = (text: string) =>
  `El mensaje es muy largo: tiene ${text.length.toLocaleString("es-AR")} caracteres y el máximo es ${MAX_TEXT_CHARS.toLocaleString("es-AR")}. No se envió.`;

const OUTPUT_FORMATS: AudioFormat[] = [24000, 16000, 22050, 48000].map((sampleRate) => ({
  encoding: "pcm_s16le",
  sampleRate: sampleRate as AudioFormat["sampleRate"],
  channels: 1,
}));

const threadEventTypes = new Set<ServerMessage["type"]>(["history", "assistant.delta", "assistant.done", "card", "transcript", "error", "turn.end"]);

/** Owns one conversation with the server: protocol, thread, microphone, playback and the derived UI state. */
export class Session {
  /** What the tools of each turn are doing; it notifies on its own so the thread does not re-render with it. */
  readonly activity = new ActivityStore();
  private readonly client: ProtocolClient;
  private readonly voice: VoiceLoop;
  private readonly listeners = new Set<() => void>();
  private readonly timings = new Map<string, TurnTiming>();
  private readonly players = new Map<string, PlayerHandle>();
  private readonly pendingCommands = new Map<string, PlayerCommand>();
  private readonly pendingCards: Card[] = [];
  private engine: AudioEngine | null = null;
  private thread: ThreadState = emptyThread();
  private capabilities: Capabilities | null = null;
  private ownerName: string | null = null;
  private serverState: ServerAssistantState = "idle";
  private activeTurn: string | null = null;
  private captureTurn: string | null = null;
  private micOpen = false;
  private micStarting = false;
  private speakerOn = readSpeakerPreference();
  private callActive = false;
  private callStarting = false;
  private callVoice: "jarvis" | "test" = "jarvis";
  private voiceWaiters: ((status: VoiceStatus | null) => void)[] = [];
  private testSpeaking = false;
  private testVoiceTurn = 0;
  private callRequested = false;
  private callOpener: string | undefined;
  private readonly pendingLiveActivities = new Map<string, ActivityRegistration>();
  private callMuted = false;
  private appCall: NativeCallState | null = null;
  private appCallEnding = false;
  private readonly appLevels: Levels = { input: 0, output: 0 };
  private dictationWanted = false;
  private dictation: SessionSnapshot["dictation"] = "idle";
  private dictationTurn: string | null = null;
  private dictationOnPhone = false;
  private dictationRun = 0;
  private readonly dictationTurns = new Set<string>();
  private dictated: SessionSnapshot["dictated"] = null;
  private dictationSend = false;
  /** The whole recording, kept until its transcript arrives so a failure or a dropped connection never loses it. */
  private dictationPcm: Uint8Array[] = [];
  private dictationUnsent = false;
  private dictationResendOnReady = false;
  private pushSynced = false;
  private dictationRetries = 0;
  private dictationPartial = "";
  private wakeLock: WakeLockSentinel | null = null;
  private dictationLimitTimer: ReturnType<typeof setTimeout> | undefined;
  private dictationRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private audioWanted = false;
  private needsLogin = false;
  private notice: Notice | null = null;
  private callHint: string | null = null;
  private buildChat: BuildChat | null = null;
  private readonly buildWorking = new Set<string>();
  private viewportReports = 0;
  private captureReports = 0;
  private bargeCandidate: string | null = null;
  private pausedAt: number | null = null;
  private detector: "silero" | "energy" = "energy";
  private detectorsLoading = false;
  private noticeCount = 0;
  private inputLevel = 0;
  private readonly levels: Levels = { input: 0, output: 0 };
  private status: ConnectionStatus = "closed";
  private snapshot: SessionSnapshot;

  constructor(private readonly deps: SessionDeps) {
    this.client = new ProtocolClient({
      url: deps.url ?? defaultSocketUrl(location),
      transport: deps.transport,
      client: { kind: "web", version: "0.1.0" },
      audio: { input: [STT_INPUT_FORMAT], output: OUTPUT_FORMATS.slice(0, 4) },
      shouldReconnect: (info) => this.shouldReconnect(info),
      onStatus: (status) => this.onStatus(status),
      onMessage: (message) => this.onMessage(message),
      onAudio: (turnId, pcm) => this.playAudio(turnId, pcm),
    });
    this.voice = new VoiceLoop({
      onStart: () => this.beginUtterance(),
      onFrame: (pcm) => this.sendFrame(pcm),
      onHint: () => this.captureTurn && this.client.send({ type: "audio.pause", turnId: this.captureTurn, tentative: true }),
      onPause: () => this.notifyPause(),
      onResume: () => this.captureTurn && this.client.send({ type: "audio.resume", turnId: this.captureTurn }),
      onConfirmed: () => this.confirmBargeIn(),
      onEnd: () => this.endUtterance(),
      onLevel: (level) => void (this.inputLevel = level),
      onTimeout: () => (this.callActive ? this.voice.startWindow(CALL_LISTEN_MS) : this.closeMicrophone()),
    });
    this.snapshot = this.buildSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getSnapshot = (): SessionSnapshot => this.snapshot;

  getLevels = (): Levels => {
    if (this.appCall) return this.appLevels;
    this.levels.input = this.micOpen || this.dictation === "recording" ? this.inputLevel : 0;
    this.levels.output = this.engine?.outputLevel() ?? 0;
    return this.levels;
  };

  start(): void {
    this.needsLogin = false;
    this.client.start();
  }

  stop(): void {
    this.closeMicrophone();
    this.engine?.player.stop();
    this.client.stop();
  }

  /** The tab is visible again or the network came back. */
  wake(): void {
    this.client.retryNow();
    void this.engine?.resume().catch(() => undefined);
    this.recoverCallMicrophone();
  }

  /** Back in a call after iOS cut the microphone (screen locked, another app, a phone call): opens it again. */
  private recoverCallMicrophone(): void {
    if (!this.callActive || this.appCall || this.callMuted || this.micStarting) return;
    if (this.micOpen && this.engine?.microphoneLive?.() !== false) return;
    if (this.captureTurn) this.interruptAssistant("superseded", this.captureTurn);
    this.captureTurn = null;
    this.closeMicrophone();
    void this.openMicrophone(CALL_LISTEN_MS);
  }

  /** Sends a typed message, optionally with attachments already uploaded with `POST /api/attachments`. */
  say(text: string): void {
    this.sendText(text);
  }

  sendText(text: string, attachments: readonly Extract<Card, { kind: "attachment" }>[] = []): boolean {
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return false;
    if (trimmed.length > MAX_TEXT_CHARS) return this.refuse(tooLong(trimmed));
    const conversationId = this.client.conversationId;
    if (!conversationId) return this.refuse("No hay conexión: el mensaje no se envió.");
    this.interruptAssistant("superseded");
    const turnId = this.newId();
    const replyMode = this.replyMode();
    const ids = attachments.map((card) => card.attachmentId);
    if (!this.client.send({ type: "user.text", conversationId, turnId, text: trimmed, replyMode, ...(ids.length ? { attachments: ids } : {}) })) {
      return this.refuse("No hay conexión: el mensaje no se envió.");
    }
    this.thread = reduceThread(this.thread, { type: "local.user", turnId, text: trimmed, cards: [...attachments] }, this.isoNow());
    this.markTurnSent(turnId, "thinking", replyMode === "voice");
    this.emit();
    return true;
  }

  stopAll(): void {
    const capturing = this.captureTurn;
    const turnId = capturing ?? this.activeTurn ?? this.engine?.player.turnId ?? null;
    this.stopTestVoice();
    this.voice.cancel();
    this.captureTurn = null;
    this.interruptAssistant("user_stop", turnId);
    this.closeMicrophone();
    this.emit();
  }

  async toggleMicrophone(): Promise<void> {
    if (this.micOpen) {
      this.stopAll();
      return;
    }
    await this.openMicrophone(INITIAL_LISTEN_MS);
  }

  /**
   * Hands-free conversation: the microphone stays open and every reply is spoken until the call ends.
   * `opener` is sent as the owner's first turn, so JARVIS speaks first. The server says first whether
   * JARVIS's voice can speak; when it cannot, the call does not start and the notice says why. Only a
   * development server lets the call go on with the device's own voice, shown as a test voice.
   */
  async startCall(opener?: string): Promise<void> {
    if (this.callActive || this.callStarting) return;
    this.callStarting = true;
    if (!this.deps.nativeCall) void this.ensureEngine().resume().catch(() => undefined);
    try {
      const voice = await this.checkVoice();
      if (voice && !voice.available && !this.canTestVoice()) return this.setNotice("warning", callRefused(voice.reason));
      this.callVoice = voice && !voice.available ? "test" : "jarvis";
      if (this.callVoice === "jarvis" && this.deps.nativeCall && (await this.startAppCall(this.deps.nativeCall, opener))) return;
      await this.startWebCall(opener);
    } finally {
      this.callStarting = false;
    }
  }

  private canTestVoice(): boolean {
    return this.capabilities?.testVoice === true && this.deps.systemVoice !== undefined;
  }

  /** Asks the server whether JARVIS's voice can speak now; null when it did not answer in time. */
  private checkVoice(): Promise<VoiceStatus | null> {
    if (!this.capabilities?.tts) return Promise.resolve({ available: false, reason: VOICE_NOT_CONFIGURED });
    if (!this.client.send({ type: "voice.check" })) return Promise.resolve(null);
    return new Promise((resolve) => {
      const answer = (status: VoiceStatus | null) => {
        clearTimeout(timer);
        this.voiceWaiters = this.voiceWaiters.filter((waiter) => waiter !== answer);
        resolve(status);
      };
      const timer = setTimeout(() => answer(null), VOICE_CHECK_MS);
      this.voiceWaiters.push(answer);
    });
  }

  /** The answer to a check, or the voice lost in the middle of a reply: a call in JARVIS's voice ends and says why. */
  private onVoiceStatus(status: VoiceStatus): void {
    const waiting = [...this.voiceWaiters];
    if (waiting.length > 0) return waiting.forEach((answer) => answer(status));
    if (status.available || !this.callActive || this.appCall || this.callVoice === "test") return;
    this.endCall();
    this.setNotice("warning", callLost(status.reason));
  }

  private async startWebCall(opener?: string): Promise<void> {
    this.engine?.stopClip?.();
    this.callActive = true;
    this.callMuted = false;
    this.emit();
    if (!this.micOpen) await this.openMicrophone(CALL_LISTEN_MS);
    if (!this.micOpen) this.callActive = false;
    this.client.send({ type: "call.state", active: this.callActive });
    if (this.callActive) this.holdScreen();
    if (this.callActive && opener) this.sendText(opener);
    this.emit();
  }

  /** Starts a call as soon as the connection allows: the app can be asked for one before it connects. With a call running, `opener` is said in it. */
  requestCall(opener?: string): void {
    if (this.callActive) {
      if (opener) this.sayInCall(opener);
      return;
    }
    this.callOpener = opener;
    if (this.status === "ready") this.startRequestedCall();
    else this.callRequested = true;
  }

  private startRequestedCall(): void {
    this.callRequested = false;
    const opener = this.callOpener;
    this.callOpener = undefined;
    if (this.capabilities?.stt) void this.startCall(opener);
    else this.setNotice("warning", "Las llamadas no están disponibles ahora.");
  }

  private sayInCall(opener: string): void {
    const conversationId = this.client.conversationId;
    if (!this.appCall) this.sendText(opener);
    else if (conversationId) void this.deps.nativeCall?.start(conversationId, opener).catch(() => undefined);
  }

  /** Inside the iPhone app the call runs natively; answers false when this version of the app cannot. */
  private async startAppCall(native: NativeCall, opener?: string): Promise<boolean> {
    const conversationId = this.client.conversationId;
    if (!conversationId || !(await native.supported().catch(() => false))) return false;
    if (this.callActive) return true;
    this.engine?.stopClip?.();
    this.closeMicrophone();
    this.appCallEnding = false;
    this.appCallChanged({ active: true, state: "connecting", muted: false, capturing: false, hint: null });
    try {
      await native.start(conversationId, opener);
    } catch (error) {
      this.leaveAppCall();
      const message = (error as { message?: unknown } | null)?.message;
      this.setNotice("warning", typeof message === "string" && message ? message : "No pude empezar la llamada.");
    }
    return true;
  }

  /** What the app's call reports: the call screen shows it as if the call ran here. */
  appCallChanged(state: NativeCallState): void {
    if (!state.active) {
      this.appCallEnding = false;
      if (!this.appCall) return;
      this.leaveAppCall();
      if (state.ended) this.setNotice("warning", state.ended === "voiceUnavailable" && state.hint ? state.hint : APP_CALL_ENDED[state.ended]);
      return;
    }
    if (this.appCallEnding) return;
    this.appCall = state;
    this.callActive = true;
    this.callMuted = state.muted;
    this.callHint = state.hint;
    this.emit();
  }

  /** The app's microphone and reply levels, for the core. */
  appCallLevels(input: number, output: number): void {
    this.appLevels.input = input;
    this.appLevels.output = output;
  }

  private leaveAppCall(): void {
    this.appCall = null;
    this.callActive = false;
    this.callMuted = false;
    this.callHint = null;
    this.appCallLevels(0, 0);
    this.emit();
  }

  endCall(): void {
    if (!this.callActive) return;
    if (this.appCall) {
      this.appCallEnding = true;
      this.deps.nativeCall?.end();
      this.leaveAppCall();
      return;
    }
    this.callActive = false;
    this.callVoice = "jarvis";
    this.callMuted = false;
    this.client.send({ type: "call.state", active: false });
    if (this.dictation !== "recording") this.letScreenSleep();
    this.stopAll();
  }

  /**
   * Plays the welcome through the session's own output, so the core speaks with it. Answers false
   * when the browser still holds the sound; called again from the owner's touch, it plays.
   */
  async playWelcome(data: ArrayBuffer): Promise<boolean> {
    const engine = this.ensureEngine();
    if (!engine.playClip) return true;
    await engine.resume().catch(() => undefined);
    if (!engine.running) return false;
    await engine.playClip(data, () => this.emit()).catch(() => undefined);
    this.emit();
    return true;
  }

  async toggleCallMute(): Promise<void> {
    if (!this.callActive) return;
    if (this.appCall) {
      this.callMuted = !this.callMuted;
      this.deps.nativeCall?.setMuted(this.callMuted);
      this.emit();
      return;
    }
    if (this.callMuted) {
      this.callMuted = false;
      await this.openMicrophone(CALL_LISTEN_MS);
      if (!this.micOpen) this.callMuted = true;
      this.emit();
      return;
    }
    this.callMuted = true;
    if (this.captureTurn) this.interruptAssistant("user_stop", this.captureTurn);
    this.captureTurn = null;
    this.closeMicrophone();
  }

  toggleSpeaker(): void {
    this.speakerOn = !this.speakerOn;
    writeSpeakerPreference(this.speakerOn);
    if (!this.speakerOn && !this.callActive) this.silencePlayback();
    this.emit();
  }

  /** Dictation: records until stopped and writes the transcript into the composer instead of sending a turn. */
  async startDictation(): Promise<void> {
    if (!this.canRecord()) return;
    this.dictationWanted = true;
    this.resetDictationAudio();
    this.micStarting = true;
    this.dictationOnPhone = await this.phoneCanDictate();
    this.micStarting = false;
    if (!this.dictationWanted) return this.emit();
    const turnId = await this.openRecorder(() => this.dictationWanted);
    if (!turnId) {
      this.resetDictationAudio();
      return;
    }
    this.dictationTurn = turnId;
    if (!this.dictationOnPhone) this.dictationTurns.add(turnId);
    this.dictation = "recording";
    this.keepScreenOn();
    this.emit();
  }

  /** Leaves text in the composer for the owner to finish, as a dictation would; the «Idea» widget starts a note this way. */
  suggest(text: string): void {
    this.dictated = { id: (this.dictated?.id ?? 0) + 1, text, send: false };
    this.emit();
  }

  /**
   * Stops dictating; the transcript arrives later in the snapshot's `dictated`. With `send` the
   * composer sends it as soon as it arrives instead of leaving it for editing.
   */
  stopDictation(send = false): void {
    this.dictationWanted = false;
    if (this.dictation !== "recording" || !this.dictationTurn) return;
    this.dictationSend = send;
    this.releaseScreen();
    this.closeRecorderMicrophone();
    this.dictation = "transcribing";
    if (this.dictationOnPhone) void this.transcribeOnPhone();
    else if (this.dictationUnsent || !this.client.send({ type: "audio.end", turnId: this.dictationTurn })) this.resendDictation();
    this.emit();
  }

  private dictationConnectionLost(): void {
    if (this.dictation !== "idle" && this.dictationPcm.length > 0) {
      this.dictationUnsent = true;
      if (this.dictation === "transcribing") this.dictationResendOnReady = true;
      return;
    }
    if (this.dictation === "recording") this.engine?.stopMicrophone();
    this.dictation = "idle";
    this.dictationTurn = null;
  }

  private async phoneCanDictate(): Promise<boolean> {
    return (await this.deps.phoneDictation?.available().catch(() => false)) ?? false;
  }

  private async transcribeOnPhone(): Promise<void> {
    const run = ++this.dictationRun;
    const phone = this.deps.phoneDictation;
    const pcm = concatBytes(this.dictationPcm);
    const limit = PHONE_DICTATION_GRACE_MS + (pcm.length / PHONE_BYTES_PER_SECOND) * 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), limit)));
    const text = phone ? await Promise.race([phone.transcribe(pcm).catch(() => null), timeout]) : null;
    clearTimeout(timer);
    if (run !== this.dictationRun || this.dictation !== "transcribing") return;
    if (!text && pcm.length > 0) {
      this.dictationOnPhone = false;
      this.resendDictation();
      this.emit();
      return;
    }
    this.resetDictationAudio();
    this.dictation = "idle";
    this.dictationTurn = null;
    this.dictationOnPhone = false;
    if (text) this.dictated = { id: (this.dictated?.id ?? 0) + 1, text, send: this.dictationSend };
    else this.setNotice("info", "No te escuché. Probá de nuevo.");
    this.emit();
  }

  private screenWanted(): boolean {
    return this.dictation === "recording" || this.callActive;
  }

  private readonly reacquireScreen = (): void => {
    if (document.visibilityState === "visible" && this.screenWanted()) {
      this.wakeLock = null;
      this.holdScreen();
    }
  };

  private keepScreenOn(): void {
    this.dictationLimitTimer ??= setTimeout(() => {
      this.setNotice("info", "Llegaste al máximo de 12 minutos: transcribo lo que grabaste.");
      this.stopDictation(this.dictationSend);
    }, DICTATION_LIMIT_MS);
    this.holdScreen();
  }

  /** Keeps the screen on while dictating or in a call: if it locks, iOS sends the app away and cuts the microphone. */
  private holdScreen(): void {
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.reacquireScreen);
    if (this.wakeLock || typeof navigator === "undefined" || !navigator.wakeLock) return;
    navigator.wakeLock
      .request("screen")
      .then((lock) => {
        if (this.screenWanted()) this.wakeLock = lock;
        else void lock.release();
      })
      .catch(() => undefined);
  }

  private releaseScreen(): void {
    clearTimeout(this.dictationLimitTimer);
    this.dictationLimitTimer = undefined;
    if (!this.callActive) this.letScreenSleep();
  }

  private letScreenSleep(): void {
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.reacquireScreen);
    void this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
  }

  private resetDictationAudio(): void {
    this.releaseScreen();
    clearTimeout(this.dictationRetryTimer);
    this.dictationPcm = [];
    this.dictationUnsent = false;
    this.dictationResendOnReady = false;
    this.dictationRetries = 0;
    this.dictationPartial = "";
  }

  private giveUpDictation(): void {
    const partial = this.dictationPartial;
    this.resetDictationAudio();
    this.dictation = "idle";
    this.dictationTurn = null;
    if (partial) {
      this.dictated = { id: (this.dictated?.id ?? 0) + 1, text: partial, send: false };
      this.setNotice("warning", "Quedó incompleto: transcribí solo hasta donde llegué. Revisalo.");
    } else {
      this.setNotice("warning", "No pude transcribir el audio ahora. Lo guardé y te mando el texto apenas se pueda.");
    }
    this.emit();
  }

  private recordDictationFrame(pcm: Int16Array): void {
    this.inputLevel = levelFromDbfs(rmsDbfs(pcm));
    const bytes = pcm16ToBytes(pcm);
    this.dictationPcm.push(bytes);
    if (this.dictationOnPhone || !this.dictationTurn || this.dictationUnsent) return;
    if (!this.client.sendAudio(this.dictationTurn, bytes)) this.dictationUnsent = true;
  }

  private resendDictation(): void {
    clearTimeout(this.dictationRetryTimer);
    const conversationId = this.client.conversationId;
    if (this.dictationRetries >= MAX_DICTATION_RETRIES) return this.giveUpDictation();
    const turnId = this.newId();
    const begin = { type: "audio.begin", conversationId: conversationId ?? "", turnId, format: STT_INPUT_FORMAT, replyMode: this.replyMode(), purpose: "dictation" } as const;
    if (this.status !== "ready" || !conversationId || !this.client.send(begin)) {
      this.dictationResendOnReady = true;
      this.setNotice("info", "Sin conexión: transcribo tu audio apenas vuelva.");
      return;
    }
    this.dictationResendOnReady = false;
    this.dictationUnsent = false;
    this.dictationRetries += 1;
    this.dictationPartial = "";
    this.dictationTurn = turnId;
    this.dictationTurns.add(turnId);
    for (const chunk of this.dictationPcm) this.client.sendAudio(turnId, chunk);
    this.client.send({ type: "audio.end", turnId });
    this.dictation = "transcribing";
  }

  private canRecord(): boolean {
    if (this.micOpen || this.dictation !== "idle" || this.micStarting) return false;
    if (!this.capabilities?.stt) {
      this.setNotice("warning", "La voz todavía no está disponible en el servidor. Escribime.");
      return false;
    }
    if (!this.client.conversationId || this.status !== "ready") return this.refuse("No hay conexión: no puedo escucharte.");
    return true;
  }

  /** Opens the microphone and starts a dictation capture; returns its turn id, or null if it was abandoned or failed. */
  private async openRecorder(wanted: () => boolean): Promise<string | null> {
    const conversationId = this.client.conversationId;
    if (!conversationId) return null;
    this.micStarting = true;
    try {
      const engine = await this.captureWith((pcm) => this.recordDictationFrame(pcm.slice()));
      this.reportCapture();
      if (!wanted()) {
        engine.stopMicrophone();
        return null;
      }
      const turnId = this.newId();
      const begin = { type: "audio.begin", conversationId, turnId, format: STT_INPUT_FORMAT, replyMode: this.replyMode(), purpose: "dictation" } as const;
      if (!this.dictationOnPhone && !this.client.send(begin)) {
        engine.stopMicrophone();
        this.refuse("No hay conexión: no puedo escucharte.");
        return null;
      }
      this.captureTurn = turnId;
      this.dictationTurn = turnId;
      for (const chunk of this.dictationPcm) this.client.sendAudio(turnId, chunk);
      return turnId;
    } catch (error) {
      this.setNotice("warning", micMessage(error));
      return null;
    } finally {
      this.micStarting = false;
      this.emit();
    }
  }

  /** Throws the dictation away, including a transcript still on its way. */
  cancelDictation(): void {
    this.dictationWanted = false;
    if (this.dictation === "recording" && this.dictationTurn) {
      if (!this.dictationOnPhone) this.client.send({ type: "turn.cancel", turnId: this.dictationTurn, reason: "user_stop" });
      this.closeRecorderMicrophone();
    }
    this.dictationRun += 1;
    this.resetDictationAudio();
    this.dictation = "idle";
    this.dictationTurn = null;
    this.dictationOnPhone = false;
    this.emit();
  }

  private closeRecorderMicrophone(): void {
    this.engine?.stopMicrophone();
    this.inputLevel = 0;
    this.captureTurn = null;
  }

  private onDictationMessage(message: ServerMessage & { turnId: string }): void {
    if (message.type === "transcript" && !message.final) {
      if (message.turnId === this.dictationTurn && message.text) {
        this.dictationPartial = message.text;
        this.emit();
      }
      return;
    }
    this.dictationTurns.delete(message.turnId);
    if (message.turnId !== this.dictationTurn) return;
    if (message.type === "error" && message.code === "stt_failed" && this.dictation === "transcribing" && this.dictationPcm.length > 0) {
      if (this.dictationRetries >= MAX_DICTATION_RETRIES) return this.giveUpDictation();
      this.dictationRetryTimer = setTimeout(() => this.resendDictation(), DICTATION_RETRY_MS);
      return;
    }
    this.resetDictationAudio();
    if (this.dictation === "recording") this.closeRecorderMicrophone();
    this.dictation = "idle";
    this.dictationTurn = null;
    if (message.type === "transcript" && message.text) this.dictated = { id: (this.dictated?.id ?? 0) + 1, text: message.text, send: this.dictationSend };
    else if (message.type === "transcript") this.setNotice("info", "No te escuché. Probá de nuevo.");
    else if (message.type === "error") this.setNotice("warning", message.message);
    this.emit();
  }

  async enableAudio(): Promise<void> {
    await this.ensureEngine().resume().catch(() => undefined);
    this.emit();
  }

  taskAction(taskId: string, action: TaskCardAction, approvalId?: string): void {
    if (!this.client.send({ type: "task.action", taskId, action, ...(approvalId ? { approvalId } : {}) })) {
      this.refuse("No hay conexión: la acción sobre la tarea no se envió.");
    }
  }

  issueInvoice(draftId: string, hash: string): boolean {
    if (this.client.send({ type: "invoice.issue", draftId, hash })) return true;
    this.refuse("No hay conexión: la factura no se emitió.");
    return false;
  }

  /** Sends layout measurements for diagnosis, a few times per page load at most. */
  private reportCapture(): void {
    const report = this.engine?.captureReport?.();
    if (!report || this.captureReports >= MAX_CAPTURE_REPORTS) return;
    if (this.client.send({ type: "client.audio", ...report, detector: this.detector })) this.captureReports += 1;
  }

  /** Loads Silero once; until it is ready (or if it cannot run) the volume detector keeps working. */
  private loadDetectors(): void {
    const load = this.deps.loadDetectors;
    if (!load || this.detector === "silero" || this.detectorsLoading) return;
    this.detectorsLoading = true;
    load()
      .then((detectors) => {
        this.voice.useDetectors(detectors);
        this.detector = "silero";
        this.reportCapture();
      })
      .catch(() => {
        this.detectorsLoading = false;
      });
  }

  reportViewport(report: ViewportReport): void {
    if (this.viewportReports >= MAX_VIEWPORT_REPORTS) return;
    if (this.client.send({ type: "client.viewport", ...report })) this.viewportReports += 1;
  }

  /** The owner is about to talk or type: lets the server warm the model meanwhile. */
  warm(): void {
    this.client.send({ type: "warm" });
  }

  /** Asks for a Construir session, or the latest one; the answer arrives as `build.chat`. */
  refreshBuild(sessionId = this.buildChat?.sessionId): void {
    this.client.send({ type: "build.list", sessions: true, ...(sessionId ? { sessionId } : {}) });
  }

  /**
   * What the owner writes to a Construir session, the one on screen unless `answer` names the session
   * whose question it answers. Returns false when it could not be sent.
   */
  requestBuild(text: string, attachments: AttachmentCard[] = [], answer?: { sessionId: string; to: number }): boolean {
    const trimmed = text.trim() || (attachments.length > 0 ? "Mirá los archivos que te mando." : "");
    if (!trimmed) return false;
    if (trimmed.length > MAX_TEXT_CHARS) return this.refuse(tooLong(trimmed));
    const attachmentIds = attachments.map((item) => item.attachmentId);
    const sessionId = answer?.sessionId ?? this.buildChat?.sessionId;
    const message = { type: "build.request" as const, text: trimmed, ...(attachmentIds.length > 0 ? { attachmentIds } : {}), ...(sessionId ? { sessionId } : {}), ...(answer ? { answerTo: answer.to } : {}) };
    if (!this.client.send(message)) return this.refuse("No hay conexión: el pedido no se envió.");
    return true;
  }

  /** Creates (always on JARVIS), renames, ends or retries a Construir session. */
  manageBuildSession(action: "create" | "rename" | "end" | "retry", input: { sessionId?: string; name?: string } = {}): boolean {
    return this.client.send({ type: "build.session", action, ...input });
  }

  /** Tells the server which session is on screen, so its notifications stay quiet; `null` once Construir is hidden. */
  viewBuild(sessionId: string | null): void {
    this.client.send({ type: "build.view", sessionId });
  }

  /** Hands the server the token of a Live Activity the iPhone app started; sent once the connection is back if it is down. */
  registerActivity(activity: ActivityRegistration): void {
    if (this.client.send({ type: "activity.register", ...activity })) this.pendingLiveActivities.delete(activity.activityId);
    else this.pendingLiveActivities.set(activity.activityId, activity);
  }

  /** Interrupts the turn the Construir session on screen is running. */
  stopBuild(): void {
    const sessionId = this.buildChat?.sessionId;
    this.client.send({ type: "build.stop", ...(sessionId ? { sessionId } : {}) });
  }

  private announceBuildWork(): void {
    for (const started of newlyWorking(this.buildWorking, this.buildChat?.sessions ?? [])) this.deps.buildActivity?.(started.name);
  }

  loadOlder(): void {
    const conversationId = this.client.conversationId;
    const oldest = this.thread.messages.find((message) => !message.local);
    if (!conversationId || !oldest || !this.thread.hasMore || this.thread.loadingOlder) return;
    if (!this.client.send({ type: "history.fetch", conversationId, beforeMessageId: oldest.id, limit: HISTORY_PAGE })) return;
    this.thread = reduceThread(this.thread, { type: "local.older" }, this.isoNow());
    this.emit();
  }

  private async syncPush(): Promise<void> {
    if (this.pushSynced) return;
    if (this.deps.currentDevice) {
      const device = await this.deps.currentDevice();
      if (device && this.client.send({ type: "device.register", platform: "ios", ...device })) this.pushSynced = true;
      return;
    }
    if (!this.capabilities?.pushPublicKey) return;
    const subscription = await this.deps.currentPushSubscription?.();
    if (subscription && this.client.send({ type: "push.subscribe", subscription })) this.pushSynced = true;
  }

  async enablePush(): Promise<PushResult> {
    if (this.deps.registerDevice) {
      const result = await this.deps.registerDevice();
      if (!result.ok || !result.device) return result.ok ? { ok: false, message: "No se pudo activar." } : result;
      this.client.send({ type: "device.register", platform: "ios", ...result.device });
      return { ok: true };
    }
    const key = this.capabilities?.pushPublicKey;
    if (!key || !this.deps.subscribePush) return { ok: false, message: "Las notificaciones no están configuradas en el servidor." };
    const result = await this.deps.subscribePush(key);
    if (!result.ok || !result.subscription) return { ok: false, message: result.ok ? "No se pudo activar." : result.message };
    this.client.send({ type: "push.subscribe", subscription: result.subscription });
    return { ok: true };
  }

  private async offerPush(card: Card): Promise<void> {
    const offer = this.deps.pushOffer;
    if (!offer || !FINISHES_LATER.has(card.kind) || offer.asked()) return;
    if ((await offer.status()) !== "off" || offer.asked()) return;
    offer.markAsked();
    this.pendingCards.push({ kind: "push_permission", reason: card.kind === "reminder" ? REMINDER_OFFER : WORK_OFFER });
    this.flushLocalCards();
    this.emit();
  }

  /** Shows the outcome of a connection flow in the thread once the conversation has loaded. */
  showIntegrationResult(result: IntegrationResult): void {
    this.pendingCards.push(integrationResultCard(result));
    this.flushLocalCards();
    this.emit();
  }

  dismissNotice(): void {
    if (!this.notice) return;
    this.notice = null;
    this.emit();
  }

  registerPlayer(requestId: string, handle: PlayerHandle): () => void {
    this.players.set(requestId, handle);
    const pending = this.pendingCommands.get(requestId);
    if (pending) {
      this.pendingCommands.delete(requestId);
      this.runCommand(pending);
    }
    return () => void (this.players.get(requestId) === handle && this.players.delete(requestId));
  }

  reportPlayer(requestId: string, videoId: string, state: PlayerReport): void {
    this.client.send({ type: "player.state", requestId, videoId, state });
  }

  private newId(): string {
    return this.deps.newId?.() ?? crypto.randomUUID();
  }

  private nowMs(): number {
    return this.deps.now?.() ?? performance.now();
  }

  private isoNow(): string {
    return new Date().toISOString();
  }

  private refuse(text: string): false {
    this.setNotice("warning", text);
    return false;
  }

  private setNotice(level: Notice["level"], text: string): void {
    this.notice = { id: ++this.noticeCount, level, text };
    this.emit();
  }

  /**
   * Wakes the audio and opens the microphone, without ever waiting forever: on a phone the audio can
   * stay frozen after a call or a reply, and a stuck wait would leave the microphone dead until the page is reloaded.
   */
  private async captureWith(onFrame: (pcm: Int16Array) => void, gesture = true): Promise<AudioEngine> {
    const engine = this.ensureEngine();
    try {
      await within(engine.resume(), AUDIO_WAKE_MS, () => undefined);
    } catch (error) {
      if (gesture && this.engine === engine) {
        this.engine = null;
        engine.dispose?.();
      }
      throw error;
    }
    try {
      await within(engine.startMicrophone(onFrame), MIC_OPEN_MS, () => undefined);
    } catch (error) {
      engine.abandonMicrophone?.();
      throw error;
    }
    return engine;
  }

  private ensureEngine(): AudioEngine {
    if (this.engine) return this.engine;
    const engine = this.deps.createEngine({
      leadSeconds: PLAYBACK_LEAD_SECONDS,
      onFirstAudio: () => this.emit(),
      onDrained: () => this.onDrained(),
    });
    engine.onRunningChange(() => this.emit());
    this.engine = engine;
    return engine;
  }

  private async shouldReconnect(info: CloseInfo): Promise<boolean> {
    if (info.wasReady && info.code !== SESSION_EXPIRED_CLOSE_CODE) return true;
    const valid = (await this.deps.isSessionValid?.()) ?? true;
    if (valid) return true;
    this.needsLogin = true;
    this.emit();
    return false;
  }

  private onStatus(status: ConnectionStatus): void {
    this.status = status;
    if (status !== "ready") {
      this.activity.connectionLost();
      if (!this.dictationOnPhone) this.dictationConnectionLost();
      this.voice.cancel();
      this.captureTurn = null;
      this.engine?.player.stop();
      this.voice.setPlaying(false);
      this.serverState = "idle";
      this.activeTurn = null;
    }
    this.emit();
  }

  private flushLocalCards(): void {
    if (!this.thread.conversationId || this.thread.awaitingInitial) return;
    for (const card of this.pendingCards.splice(0)) this.thread = reduceThread(this.thread, { type: "local.card", card }, this.isoNow());
  }

  private onMessage(message: ServerMessage): void {
    if (message.type === "activity") {
      this.activity.apply(message);
      return;
    }
    if ("turnId" in message && message.turnId && this.dictationTurns.has(message.turnId)) {
      this.onDictationMessage(message as ServerMessage & { turnId: string });
      return;
    }
    if (threadEventTypes.has(message.type)) this.thread = reduceThread(this.thread, message as ThreadEvent, this.isoNow());
    if (message.type === "history") this.flushLocalCards();
    switch (message.type) {
      case "ready":
        this.activity.reconnected();
        this.capabilities = message.capabilities;
        this.ownerName = message.owner.displayName;
        this.thread = reduceThread(this.thread, message, this.isoNow());
        if (this.callActive && !this.appCall) this.client.send({ type: "call.state", active: true });
        this.rearm();
        if (this.dictationResendOnReady) this.resendDictation();
        void this.syncPush();
        if (this.callRequested) this.startRequestedCall();
        for (const activity of [...this.pendingLiveActivities.values()]) this.registerActivity(activity);
        void this.announcePhone();
        break;
      case "state":
        if (message.state === "transcribing" && message.turnId) this.onUtteranceClosed(message.turnId);
        this.serverState = message.state;
        if (message.turnId) this.activeTurn = message.turnId;
        if (message.state === "thinking" && message.turnId) this.activity.begin(message.turnId);
        if (message.state === "idle") this.activeTurn = null;
        if (message.state === "idle") this.rearm();
        break;
      case "card":
        void this.offerPush(message.card);
        break;
      case "assistant.delta":
        this.activity.replying(message.turnId);
        this.recordFirstText(message.turnId);
        break;
      case "turn.end":
        this.activity.end(message.turnId, message.status);
        if (message.turnId === this.captureTurn) this.onUtteranceClosed(message.turnId);
        if (message.turnId === this.bargeCandidate) this.dropBargeCandidate();
        this.onTurnEnd(message.turnId, message.status);
        break;
      case "transcript":
        if (!message.final) break;
        if (message.turnId === this.captureTurn) this.onUtteranceClosed(message.turnId);
        if (message.turnId === this.bargeCandidate && message.text.trim()) this.confirmBargeIn();
        break;
      case "audio.begin":
        this.onSpeechBegin(message.turnId, message.format.sampleRate);
        break;
      case "audio.reply": {
        const timing = this.timings.get(message.turnId);
        if (timing && this.client.audioGate.accepts(message.turnId)) timing.replyNext = true;
        break;
      }
      case "audio.end":
        this.engine?.player.end(message.turnId);
        this.reportMetrics(message.turnId, true);
        break;
      case "player.command":
        this.runCommand(message);
        break;
      case "phone.action":
        void this.runPhoneAction(message);
        break;
      case "conversation.end":
        if (this.appCall) break;
        if (this.callActive) this.client.send({ type: "call.state", active: false });
        this.callActive = false;
        this.callVoice = "jarvis";
        this.callMuted = false;
        if (this.dictation !== "recording") this.letScreenSleep();
        this.closeMicrophone();
        break;
      case "voice.status":
        this.onVoiceStatus(message);
        break;
      case "assistant.done":
        if (!message.interrupted && this.callActive && this.callVoice === "test" && !this.appCall) this.speakTestVoice(message.text);
        break;
      case "notice":
        if ((message.code === "noisy_turn" || message.code === "voice_failed") && this.callActive) {
          this.callHint = message.message;
          this.emit();
          break;
        }
        this.setNotice(message.level === "warning" ? "warning" : "info", message.message);
        break;
      case "build.chat":
        this.buildChat = openBuildChat(message, this.buildChat);
        this.announceBuildWork();
        break;
      case "build.update":
        this.buildChat = updateBuildChat(this.buildChat, message);
        this.announceBuildWork();
        break;
      case "error":
        if (!message.turnId) this.setNotice("error", message.message);
        break;
      default:
        break;
    }
    this.emit();
  }

  /** A reply's audio starts: always at full volume, whatever was lowered for an earlier one. */
  private onSpeechBegin(turnId: string, sampleRate: number): void {
    if (!this.client.audioGate.accepts(turnId)) return;
    const engine = this.ensureEngine();
    if (engine.player.turnId !== turnId) {
      this.bargeCandidate = null;
      engine.duck?.(false);
    }
    engine.player.begin(turnId, sampleRate);
    this.voice.setPlaying(true);
    this.audioWanted = true;
  }

  /** Plays a reply's audio and times when the reply itself, after any acknowledgment, will be heard. */
  private playAudio(turnId: string, pcm: Uint8Array): void {
    const startsAt = this.engine?.player.enqueue(turnId, pcm);
    const timing = this.timings.get(turnId);
    if (!timing?.replyNext || startsAt === undefined || !this.engine) return;
    timing.replyNext = false;
    timing.firstAudioMs = Math.max(0, Math.round(this.nowMs() - timing.inputEndedAt + (startsAt - this.engine.currentTime) * 1000));
    this.reportMetrics(turnId);
  }

  private onDrained(): void {
    if (this.bargeCandidate) this.engine?.duck?.(false);
    this.voice.setPlaying(false);
    this.audioWanted = false;
    this.rearm();
    this.emit();
  }

  private onTurnEnd(turnId: string, status: "completed" | "cancelled" | "failed"): void {
    if (this.activeTurn === turnId) this.activeTurn = null;
    const timing = this.timings.get(turnId);
    if (!timing) return;
    timing.ended = true;
    if (status === "completed") this.reportMetrics(turnId);
    else this.timings.delete(turnId);
  }

  private markTurnSent(turnId: string, state: ServerAssistantState, voice: boolean, inputEndedAt = this.nowMs()): void {
    this.activeTurn = turnId;
    this.serverState = state;
    this.timings.set(turnId, { inputEndedAt, voice, ended: false });
  }

  private recordFirstText(turnId: string): void {
    const timing = this.timings.get(turnId);
    if (timing && timing.firstTextMs === undefined) timing.firstTextMs = Math.round(this.nowMs() - timing.inputEndedAt);
  }

  private reportMetrics(turnId: string, force = false): void {
    const timing = this.timings.get(turnId);
    if (!timing?.ended) return;
    if (timing.voice && timing.firstAudioMs === undefined && !force) return;
    this.timings.delete(turnId);
    if (timing.firstAudioMs === undefined && timing.firstTextMs === undefined) return;
    this.client.send({
      type: "client.metrics",
      turnId,
      ...(timing.firstAudioMs === undefined ? {} : { firstAudioMs: timing.firstAudioMs }),
      ...(timing.firstTextMs === undefined ? {} : { firstTextMs: timing.firstTextMs }),
    });
  }

  private async announcePhone(): Promise<void> {
    const kinds = await this.deps.phone?.kinds().catch(() => []);
    const device = this.deps.phone?.device;
    if (kinds?.length) this.client.send({ type: "phone.ready", kinds, ...(device ? { device } : {}) });
  }

  private async runPhoneAction({ id, kind, payload }: PhoneAction): Promise<void> {
    if (!this.deps.phone) return;
    const answer = await this.deps.phone.run({ id, kind, payload }).catch(() => ({ ok: false, error: "La app no pudo hacerlo." }));
    this.client.send({ type: "phone.result", id, ...answer });
  }

  private runCommand(command: PlayerCommand): void {
    if (command.action === "open") return;
    const handle = this.players.get(command.requestId);
    if (!handle) {
      this.pendingCommands.set(command.requestId, command);
      return;
    }
    if (command.action === "play") handle.play();
    else handle.pause();
  }

  private interruptAssistant(reason: "user_stop" | "barge_in" | "superseded", target = this.activeTurn): void {
    const speaking = this.engine?.player.turnId ?? null;
    const heardMs = speaking !== null && speaking === target ? this.engine?.player.heardMs : undefined;
    this.engine?.player.stop();
    this.voice.setPlaying(false);
    this.audioWanted = false;
    if (speaking) this.client.audioGate.cancel(speaking);
    if (target) {
      this.client.audioGate.cancel(target);
      this.client.send({ type: "turn.cancel", turnId: target, reason, ...(heardMs !== undefined ? { heardMs } : {}) });
    }
    this.activeTurn = null;
    this.serverState = "idle";
  }

  /**
   * Speech started. Over a playing reply it is only a candidate: the reply is lowered, not stopped,
   * until the speech lasts (onConfirmed) or the server hears real words; a backchannel restores it.
   */
  private beginUtterance(): boolean {
    const conversationId = this.client.conversationId;
    if (!conversationId || this.status !== "ready") return false;
    this.stopTestVoice();
    this.callHint = null;
    const overReply = this.engine?.player.active === true;
    const turnId = this.newId();
    const replyMode = this.speaksReplies() ? "voice" : "text";
    const begin = { type: "audio.begin", conversationId, turnId, format: STT_INPUT_FORMAT, replyMode, ...(overReply ? { duringPlayback: true } : {}) } as const;
    if (!this.client.send(begin)) return false;
    this.captureTurn = turnId;
    this.pausedAt = null;
    if (overReply) {
      this.bargeCandidate = turnId;
      this.engine?.duck?.(true);
    }
    this.emit();
    return true;
  }

  private notifyPause(): void {
    if (!this.captureTurn) return;
    this.pausedAt = this.nowMs();
    this.client.send({ type: "audio.pause", turnId: this.captureTurn });
  }

  /** The candidate turned out to be the owner talking: stop the reply for good. */
  private confirmBargeIn(): void {
    if (!this.bargeCandidate) return;
    this.bargeCandidate = null;
    this.interruptAssistant("barge_in");
    this.engine?.duck?.(false);
    this.emit();
  }

  /** The candidate was a backchannel or noise: the reply goes on at full volume, from where it was. */
  private dropBargeCandidate(): void {
    this.bargeCandidate = null;
    this.engine?.duck?.(false);
  }

  /** The server closed the utterance at a pause: stop streaming it and wait for the reply. */
  private onUtteranceClosed(turnId: string): void {
    if (this.captureTurn !== turnId) return;
    this.voice.cancel();
    this.captureTurn = null;
    if (this.bargeCandidate === turnId) return;
    this.markTurnSent(turnId, "transcribing", this.speaksReplies(), this.pausedAt ?? undefined);
  }

  /** Whether a spoken turn gets its reply in JARVIS's voice: not with the test voice, which speaks the written reply here. */
  private speaksReplies(): boolean {
    return this.capabilities?.tts === true && !(this.callActive && this.callVoice === "test");
  }

  private speakTestVoice(text: string): void {
    const voice = this.deps.systemVoice;
    const words = speakable(text);
    if (!voice || !words) return;
    const turn = ++this.testVoiceTurn;
    this.testSpeaking = true;
    this.voice.setPlaying(true);
    voice.speak(words, () => {
      if (turn !== this.testVoiceTurn) return;
      this.testSpeaking = false;
      this.voice.setPlaying(false);
      this.rearm();
      this.emit();
    });
  }

  private stopTestVoice(): void {
    if (!this.testSpeaking) return;
    this.testVoiceTurn += 1;
    this.testSpeaking = false;
    this.deps.systemVoice?.cancel();
    this.voice.setPlaying(false);
  }

  private sendFrame(pcm: Int16Array): void {
    if (!this.captureTurn) return;
    if (this.client.sendAudio(this.captureTurn, pcm16ToBytes(pcm))) return;
    this.voice.cancel();
    this.captureTurn = null;
    this.emit();
  }

  /** The owner tapped «Listo»: their turn ends now, without waiting for silence. */
  finishUtterance(): void {
    if (this.appCall) return this.deps.nativeCall?.finishUtterance();
    this.endUtterance("manual");
  }

  /** Stops the reply that is playing and goes back to listening, without hanging up. */
  stopReply(): void {
    if (this.appCall) return this.deps.nativeCall?.stopReply();
    if (!this.engine?.player.active && this.serverState !== "speaking") return;
    this.interruptAssistant("user_stop");
    this.rearm();
    this.emit();
  }

  private endUtterance(reason: "manual" | "silence" | "limit" = "silence"): void {
    const turnId = this.captureTurn;
    this.captureTurn = null;
    this.callHint = null;
    if (!turnId) return;
    this.client.send({ type: "audio.end", turnId, reason });
    this.markTurnSent(turnId, "transcribing", this.speaksReplies());
    this.emit();
  }

  private rearm(): void {
    const idle = this.serverState === "idle" && !this.engine?.player.active && !this.captureTurn && !this.testSpeaking;
    if (!this.micOpen || !idle) return;
    if (this.callActive) {
      this.voice.startWindow(CALL_LISTEN_MS);
      return;
    }
    const followUp = this.capabilities?.followUpWindowMs ?? 0;
    if (followUp > 0) this.voice.startWindow(followUp);
    else this.closeMicrophone();
  }

  private replyMode(): ReplyMode {
    if (this.appCall) return "text";
    return this.speaksReplies() && (this.callActive || this.speakerOn) ? "voice" : "text";
  }

  private async openMicrophone(windowMs: number): Promise<void> {
    if (!this.capabilities?.stt) {
      this.setNotice("warning", "La voz todavía no está disponible en el servidor. Escribime.");
      return;
    }
    this.warm();
    if (this.micStarting) return;
    this.micStarting = true;
    try {
      await this.captureWith((pcm) => this.voice.push(pcm), false);
      this.reportCapture();
      this.loadDetectors();
      this.micOpen = true;
      this.voice.startWindow(windowMs);
    } catch (error) {
      this.setNotice("warning", micMessage(error));
    } finally {
      this.micStarting = false;
      this.emit();
    }
  }

  private silencePlayback(): void {
    const speaking = this.engine?.player.turnId ?? null;
    this.engine?.player.stop();
    if (speaking) this.client.audioGate.cancel(speaking);
    this.voice.setPlaying(false);
    this.audioWanted = false;
  }

  private closeMicrophone(): void {
    if (!this.micOpen) return;
    this.voice.clearWindow();
    this.voice.cancel();
    this.engine?.stopMicrophone();
    this.micOpen = false;
    this.inputLevel = 0;
    this.emit();
  }

  private buildSnapshot(): SessionSnapshot {
    const capturing = this.appCall ? this.appCall.capturing : this.captureTurn !== null;
    const state =
      this.appCall?.state ??
      deriveState({
        connection: this.status,
        server: this.serverState,
        capturing,
        micOpen: this.micOpen,
        playing: this.engine?.player.active === true || this.engine?.clipPlaying === true || this.testSpeaking,
      });
    return {
      connection: this.status,
      state,
      busy: isBusy(state, capturing),
      thread: this.thread,
      capabilities: this.capabilities,
      ownerName: this.ownerName,
      micOpen: this.micOpen,
      speakerOn: this.speakerOn,
      callActive: this.callActive,
      testVoice: this.callActive && this.callVoice === "test",
      callMuted: this.callMuted,
      dictation: this.dictation,
      dictationPartial: this.dictationPartial,
      dictated: this.dictated,
      audioBlocked: this.audioWanted && this.engine !== null && !this.engine.running,
      notice: this.notice,
      capturing,
      callHint: this.callHint,
      needsLogin: this.needsLogin,
      buildChat: this.buildChat,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }
}

function readSpeakerPreference(): boolean {
  try {
    return localStorage.getItem(SPEAKER_KEY) !== "off";
  } catch {
    return true;
  }
}

function writeSpeakerPreference(on: boolean): void {
  try {
    localStorage.setItem(SPEAKER_KEY, on ? "on" : "off");
  } catch {
    return;
  }
}

/** Rejects after `ms` instead of waiting forever; whatever arrives late goes to `onLate`, so nothing stays open behind the owner's back. */
export function within<T>(work: Promise<T>, ms: number, onLate: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let over = false;
    const timer = setTimeout(() => {
      over = true;
      reject(new MicError("unavailable"));
    }, ms);
    work.then(
      (value) => {
        if (over) return onLate(value);
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (over) return;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function micMessage(error: unknown): string {
  if (error instanceof MicError && error.reason === "denied") {
    return "No tengo permiso para usar el micrófono. Habilitalo en los ajustes del navegador o escribime.";
  }
  return "No pude abrir el micrófono. Probá de nuevo o escribime.";
}
