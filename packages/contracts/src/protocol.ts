import { z } from "zod";
import { ActivityEvent } from "./activity.js";
import { AudioFormat } from "./audio.js";
import { Card } from "./cards.js";
import { ReplyMode, ServerAssistantState } from "./states.js";
import { TaskCardAction } from "./tasks.js";

export const PROTOCOL_VERSION = 1;

const Id = z.uuid();

export const ClientKind = z.enum(["web", "device", "simulator"]);
export type ClientKind = z.infer<typeof ClientKind>;

export const HelloMessage = z.object({
  type: z.literal("hello"),
  protocol: z.literal(PROTOCOL_VERSION),
  client: z.object({ kind: ClientKind, version: z.string().max(40) }),
  audio: z.object({
    input: z.array(AudioFormat).max(4),
    output: z.array(AudioFormat).max(4),
  }),
  conversationId: Id.optional(),
  /** Devices that cannot show a thread send false to skip the history page. */
  history: z.boolean().optional(),
});

/** The longest text the owner can send in one message, a pasted prompt included. */
export const MAX_TEXT_CHARS = 20_000;

export const UserTextMessage = z
  .object({
    type: z.literal("user.text"),
    conversationId: Id,
    turnId: Id,
    text: z.string().trim().max(MAX_TEXT_CHARS),
    replyMode: ReplyMode,
    /** Files the owner uploaded with `POST /api/attachments` for this message. */
    attachments: z.array(Id).max(4).optional(),
  })
  .refine((message) => message.text.length > 0 || (message.attachments?.length ?? 0) > 0, "empty message");

export const AudioBeginMessage = z.object({
  type: z.literal("audio.begin"),
  conversationId: Id,
  turnId: Id,
  format: AudioFormat,
  replyMode: ReplyMode,
  /** `dictation` only transcribes: the server answers with the final transcript and starts no turn. */
  purpose: z.enum(["turn", "dictation"]).optional(),
  /** Speech heard while the assistant's reply was playing: a barge-in candidate the server may discard as backchannel. */
  duringPlayback: z.boolean().optional(),
  /**
   * The phone transcribes this utterance itself and sends `audio.transcript` at every pause and at the
   * end. The audio still comes, for the voice check and for the server to transcribe if the text is late.
   */
  transcriber: z.literal("device").optional(),
});

/**
 * What the phone heard up to a pause, or the whole utterance when `final`, for a capture it transcribes.
 * `audioMs` is how much of the utterance's audio the text covers, so a late text never answers a later pause.
 */
export const AudioTranscriptMessage = z.object({
  type: z.literal("audio.transcript"),
  turnId: Id,
  text: z.string().max(4000),
  audioMs: z.number().int().min(0).max(3_600_000),
  final: z.boolean().optional(),
});

/**
 * The owner went quiet inside an utterance; the server decides with the words whether the turn ended.
 * A tentative pause comes earlier and only lets the server start transcribing in advance.
 */
export const AudioPauseMessage = z.object({ type: z.literal("audio.pause"), turnId: Id, tentative: z.boolean().optional() });

/** The owner kept talking after a pause, so the same turn continues. */
export const AudioResumeMessage = z.object({ type: z.literal("audio.resume"), turnId: Id });

export const AudioEndMessage = z.object({
  type: z.literal("audio.end"),
  turnId: Id,
  /** «manual» when the owner tapped «Listo»; otherwise the phone's own limits ended it. */
  reason: z.enum(["manual", "silence", "limit"]).optional(),
});

export const TurnCancelMessage = z.object({
  type: z.literal("turn.cancel"),
  turnId: Id,
  reason: z.enum(["user_stop", "barge_in", "superseded"]),
  /** How much of the reply's audio the owner heard before stopping it. */
  heardMs: z.number().int().min(0).max(3_600_000).optional(),
});

export const PlayerStateMessage = z.object({
  type: z.literal("player.state"),
  requestId: z.string().max(64),
  videoId: z.string().max(16),
  state: z.enum(["ready", "playing", "paused", "ended", "blocked", "error"]),
});

export const ClientMetricsMessage = z.object({
  type: z.literal("client.metrics"),
  turnId: Id,
  /** Milliseconds from the end of user input (audio.end or user.text sent) to the reply's first audible audio, not an acknowledgment. */
  firstAudioMs: z.number().nonnegative().max(600_000).optional(),
  /** Milliseconds from the end of user input to first rendered assistant text. */
  firstTextMs: z.number().nonnegative().max(600_000).optional(),
});

export const ConversationNewMessage = z.object({ type: z.literal("conversation.new") });

export const HistoryFetchMessage = z.object({
  type: z.literal("history.fetch"),
  conversationId: Id,
  beforeMessageId: z.string().optional(),
  limit: z.number().int().min(1).max(100),
});

export const PushSubscribeMessage = z.object({
  type: z.literal("push.subscribe"),
  subscription: z.object({
    endpoint: z.url().max(1000),
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  }),
});

/** The native iPhone app's APNs token, sent once the owner allows notifications. */
export const DeviceRegisterMessage = z.object({
  type: z.literal("device.register"),
  platform: z.literal("ios"),
  token: z.string().regex(/^[0-9a-f]{64,200}$/),
  environment: z.enum(["sandbox", "production"]),
  appVersion: z.string().max(40).optional(),
});

/**
 * A Live Activity the iPhone app started, with the token Apple gave it for updates; sent again when
 * the token changes. `build` is Construir's; `work` follows one long process, named by `ref`.
 */
export const ActivityRegisterMessage = z.object({
  type: z.literal("activity.register"),
  activityId: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
  kind: z.enum(["build", "work"]),
  ref: z.string().regex(/^(task|video|edit|app):[A-Za-z0-9-]{1,64}$/).optional(),
  token: z.string().regex(/^[0-9a-f]{64,200}$/),
  environment: z.enum(["sandbox", "production"]),
});

/** What JARVIS can ask the iPhone app to do: alarms and timers, Apple reminders tied to a place, one reading of where the owner is, and reading Mercado Libre Argentina listings and products. */
export const PhoneActionKind = z.enum(["alarm", "timer", "alarm_cancel", "place_reminder", "location", "market_read"]);
export type PhoneActionKind = z.infer<typeof PhoneActionKind>;

const PhoneValues = z.record(z.string().max(40), z.union([z.string().max(500), z.number(), z.boolean()]));

/** Who runs phone actions: the iPhone app, or a browser that can only read where it is. */
export const PhoneDevice = z.enum(["iphone", "browser"]);
export type PhoneDevice = z.infer<typeof PhoneDevice>;

/** Sent by the iPhone app once connected, or a browser that reads its location: the phone actions it can run. Without `device` it is the iPhone app. */
export const PhoneReadyMessage = z.object({
  type: z.literal("phone.ready"),
  kinds: z.array(PhoneActionKind).max(10),
  device: PhoneDevice.optional(),
});

/** The iPhone app's answer to a `phone.action`. */
export const PhoneResultMessage = z.object({
  type: z.literal("phone.result"),
  id: Id,
  ok: z.boolean(),
  result: PhoneValues.optional(),
  error: z.string().max(300).optional(),
});

/** An owner decision on a task card. It never goes through the model. */
export const TaskActionMessage = z.object({
  type: z.literal("task.action"),
  taskId: Id,
  action: TaskCardAction,
  approvalId: Id.optional(),
});

/** The owner's tap on «Emitir factura»: issues that draft only if its data still has this hash. It never goes through the model. */
export const InvoiceIssueMessage = z.object({
  type: z.literal("invoice.issue"),
  draftId: z.uuid(),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
});

/** A Construir session: one Claude Code conversation with its own copy of a project. */
export const BuildSessionId = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);

/**
 * Opens or refreshes Construir: the server answers with `build.chat`. With `sessions`, the client
 * understands sessions and gets `sessionId` (the one asked for, or the latest); without it, the
 * answer has the shape older clients know.
 */
export const BuildListMessage = z.object({ type: z.literal("build.list"), sessions: z.boolean().optional(), sessionId: BuildSessionId.optional() });

/**
 * What the owner writes to a Construir session; without `sessionId` it goes to the latest one.
 * `answerTo` is the question it answers: an answer to a question the owner already answered is dropped.
 */
export const BuildRequestMessage = z.object({
  type: z.literal("build.request"),
  text: z.string().trim().min(1).max(MAX_TEXT_CHARS),
  attachmentIds: z.array(z.uuid()).max(10).optional(),
  sessionId: BuildSessionId.optional(),
  answerTo: z.number().int().positive().optional(),
});

/** Interrupts the turn a session is running; without `sessionId`, every session that is working. */
export const BuildStopMessage = z.object({ type: z.literal("build.stop"), sessionId: BuildSessionId.optional() });

/**
 * Manages Construir sessions: `create` (optional `name`; a new session works on JARVIS, and `repo`
 * only stays for clients from before 2026-12-19), `rename` (`sessionId`, `name`), `end` (stops it and
 * archives its copy) and `retry` (after an error). Closing a tab never reaches the server.
 */
export const BuildSessionMessage = z.object({
  type: z.literal("build.session"),
  action: z.enum(["create", "rename", "end", "retry"]),
  sessionId: BuildSessionId.optional(),
  name: z.string().trim().min(1).max(60).optional(),
  project: z.string().regex(/^[a-z0-9-]{1,64}$/).optional(),
  repo: z.string().regex(/^[A-Za-z0-9][\w.-]*\/(?!\.{1,2}$)[\w.-]+$/).max(200).optional(),
});

/** Asks for the owner's GitHub repositories a new Construir session can work on; the server answers `build.repos`. */
export const BuildReposMessage = z.object({ type: z.literal("build.repos") });

/** Which session the owner is looking at, so its notifications stay quiet; `null` once Construir is hidden. */
export const BuildViewMessage = z.object({ type: z.literal("build.view"), sessionId: BuildSessionId.nullable() });

/** What one tool call of the agent did: its name, a short summary of what it touched, and how it ended. */
export const BuildToolEvent = z.object({
  name: z.string().max(80),
  status: z.enum(["running", "ok", "error"]),
  /** The path, command or search, cut short. */
  input: z.string().max(400).optional(),
  /** The end of what a command printed, or the error, cut short. */
  output: z.string().max(6000).optional(),
  files: z.array(z.string().max(300)).max(60).optional(),
});
export type BuildToolEvent = z.infer<typeof BuildToolEvent>;

/** One line of the Construir conversation; `tool` lines are the agent's activity. */
export const BuildChatMessage = z.object({
  id: z.number().int(),
  role: z.enum(["owner", "assistant", "tool"]),
  text: z.string().max(60_000),
  at: z.string(),
  files: z.array(z.string().max(200)).max(10).optional(),
  /** Answers the agent offers when it asks something; the owner may also write their own. */
  options: z.array(z.string().max(120)).max(4).optional(),
  /** The owner may pick several of the `options`. */
  multiple: z.boolean().optional(),
  /** The agent asks for a secret to be pasted into a field that goes straight to the server; the value never travels in the conversation. */
  secret: z.string().max(40).optional(),
  tool: BuildToolEvent.optional(),
});
export type BuildChatMessage = z.infer<typeof BuildChatMessage>;

/**
 * Where a session is: `thinking` answers or reads, `working` changes code (real work), `queued` waits
 * for a free slot, `asking` waits for the owner's answer, `waiting` for a plan or provider, `error`
 * needs the owner's retry. Clients that do not send `sessions` only get idle, working, waiting and offline.
 */
export const BuildSessionStatus = z.enum(["idle", "queued", "thinking", "working", "asking", "waiting", "error", "offline"]);
export type BuildSessionStatus = z.infer<typeof BuildSessionStatus>;

/** Where the Construir agent is: its steps (the progress bar), what it is doing and how a publication goes. */
export const BuildChatState = z.object({
  status: BuildSessionStatus,
  activity: z.string().max(200).optional(),
  steps: z.array(z.object({ text: z.string().max(200), status: z.enum(["pending", "in_progress", "completed"]) })).max(60),
  resumeAt: z.string().optional(),
  publication: z
    .object({ status: z.enum(["queued", "running", "published", "failed"]), step: z.string().max(40).optional(), title: z.string().max(100) })
    .optional(),
  /** Why a session stopped with an error, in the owner's words. */
  error: z.string().max(300).optional(),
  /** The current request changed code, so it is real work and not a question. */
  work: z.boolean().optional(),
});
export type BuildChatState = z.infer<typeof BuildChatState>;

/** A session as its tab shows it. */
export const BuildSessionSummary = z.object({
  id: BuildSessionId,
  name: z.string().max(60),
  project: z.string().max(64),
  status: BuildSessionStatus,
  activity: z.string().max(200).optional(),
  /** The project as the owner knows it: JARVIS, or the GitHub repository as `owner/name`. */
  projectName: z.string().max(160).optional(),
  work: z.boolean(),
  publishing: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BuildSessionSummary = z.infer<typeof BuildSessionSummary>;

/** A project a session can work on. */
export const BuildProject = z.object({ id: z.string().max(64), name: z.string().max(160) });
export type BuildProject = z.infer<typeof BuildProject>;

/** One of the owner's GitHub repositories, as `owner/name`. */
export const BuildRepo = z.object({ repo: z.string().max(200), private: z.boolean() });
export type BuildRepo = z.infer<typeof BuildRepo>;

const Pixels = z.number().int().min(0).max(10_000);

/** Layout measurements from the device, logged to diagnose how the app fills the screen. No personal data. */
export const ClientViewportMessage = z.object({
  type: z.literal("client.viewport"),
  standalone: z.boolean(),
  inner: Pixels,
  client: Pixels,
  visual: Pixels,
  screen: Pixels,
  app: Pixels,
  safeTop: Pixels,
  safeBottom: Pixels,
});
export type ViewportReport = Omit<z.infer<typeof ClientViewportMessage>, "type">;

const AudioProcessing = z.object({
  echoCancellation: z.boolean().optional(),
  noiseSuppression: z.boolean().optional(),
  autoGainControl: z.boolean().optional(),
});

/** Microphone processing the browser supports and what it actually applied, so requested is not mistaken for effective. */
export const ClientAudioMessage = z.object({
  type: z.literal("client.audio"),
  supported: AudioProcessing,
  applied: AudioProcessing.extend({ sampleRate: z.number().optional(), channelCount: z.number().optional() }),
  contextSampleRate: z.number(),
  /** Which speech detector the client runs: Silero, or the volume fallback. */
  detector: z.enum(["silero", "energy"]).optional(),
});

export type CaptureReport = Omit<z.infer<typeof ClientAudioMessage>, "type">;

/** Whether this client is in a voice call, so the server can say background news aloud. */
export const CallStateMessage = z.object({ type: z.literal("call.state"), active: z.boolean() });

/** Asks whether JARVIS's voice can speak now, before a call opens; the answer is `voice.status`. */
export const VoiceCheckMessage = z.object({ type: z.literal("voice.check") });

/** The owner is about to talk or type: the server can warm the model's prompt cache meanwhile. */
export const WarmMessage = z.object({ type: z.literal("warm") });

export const PingMessage = z.object({ type: z.literal("ping"), t: z.number() });

export const ClientMessage = z.discriminatedUnion("type", [
  HelloMessage,
  UserTextMessage,
  AudioBeginMessage,
  AudioPauseMessage,
  AudioResumeMessage,
  AudioEndMessage,
  AudioTranscriptMessage,
  TurnCancelMessage,
  PlayerStateMessage,
  ClientMetricsMessage,
  ConversationNewMessage,
  HistoryFetchMessage,
  PushSubscribeMessage,
  DeviceRegisterMessage,
  ActivityRegisterMessage,
  PhoneReadyMessage,
  PhoneResultMessage,
  TaskActionMessage,
  InvoiceIssueMessage,
  BuildListMessage,
  BuildRequestMessage,
  BuildStopMessage,
  BuildSessionMessage,
  BuildReposMessage,
  BuildViewMessage,
  ClientViewportMessage,
  ClientAudioMessage,
  WarmMessage,
  CallStateMessage,
  VoiceCheckMessage,
  PingMessage,
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export const HistoryItem = z.object({
  id: z.string(),
  turnId: z.string().nullable(),
  role: z.enum(["user", "assistant", "system"]),
  text: z.string(),
  at: z.iso.datetime({ offset: true }),
  interrupted: z.boolean(),
  cards: z.array(Card),
});
export type HistoryItem = z.infer<typeof HistoryItem>;

export const ErrorCode = z.enum([
  "unauthorized",
  "bad_request",
  "rate_limited",
  "busy",
  "quota_exceeded",
  "claude_auth_failed",
  "claude_unavailable",
  "stt_failed",
  "tts_failed",
  "tool_failed",
  "internal",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

const ServerBase = z.object({ seq: z.number().int().nonnegative() });

export const ServerMessage = z.discriminatedUnion("type", [
  ServerBase.extend({
    type: z.literal("ready"),
    protocol: z.literal(PROTOCOL_VERSION),
    conversationId: Id,
    owner: z.object({ displayName: z.string() }),
    capabilities: z.object({
      stt: z.boolean(),
      tts: z.boolean(),
      ttsProvider: z.string().nullable(),
      outputFormat: AudioFormat.nullable(),
      followUpWindowMs: z.number().int().nonnegative(),
      pushPublicKey: z.string().nullable(),
      /** Development only: with JARVIS's voice out, a call may speak with the device's own voice, shown as «voz de prueba». */
      testVoice: z.boolean().optional(),
    }),
  }),
  ServerBase.extend({
    type: z.literal("history"),
    conversationId: Id,
    items: z.array(HistoryItem),
    hasMore: z.boolean(),
  }),
  ServerBase.extend({
    type: z.literal("state"),
    state: ServerAssistantState,
    turnId: Id.optional(),
    tool: z.string().optional(),
  }),
  ServerBase.extend({ type: z.literal("transcript"), turnId: Id, text: z.string(), final: z.boolean() }),
  ServerBase.extend({ type: z.literal("assistant.delta"), turnId: Id, text: z.string() }),
  ServerBase.extend({
    type: z.literal("assistant.done"),
    turnId: Id,
    messageId: z.string(),
    text: z.string(),
    interrupted: z.boolean(),
  }),
  ServerBase.extend({
    type: z.literal("tool"),
    turnId: Id,
    toolUseId: z.string(),
    name: z.string(),
    phase: z.enum(["start", "end"]),
    ok: z.boolean().optional(),
  }),
  ServerBase.extend({ type: z.literal("activity"), ...ActivityEvent.shape }),
  ServerBase.extend({ type: z.literal("card"), turnId: Id.optional(), card: Card }),
  ServerBase.extend({ type: z.literal("audio.begin"), turnId: Id, format: AudioFormat, processed: z.boolean() }),
  /** The turn's next audio is the reply itself; what played before it was an acknowledgment. */
  ServerBase.extend({ type: z.literal("audio.reply"), turnId: Id }),
  /**
   * Whether JARVIS's voice can speak, with the reason in words for the owner when it cannot: the answer
   * to `voice.check`, and sent unasked when the voice is lost in the middle of a reply. A call never
   * goes on in another voice.
   */
  ServerBase.extend({ type: z.literal("voice.status"), available: z.boolean(), reason: z.string().max(300).optional() }),
  ServerBase.extend({
    type: z.literal("audio.end"),
    turnId: Id,
    reason: z.enum(["complete", "cancelled", "error"]),
  }),
  ServerBase.extend({
    type: z.literal("player.command"),
    requestId: z.string(),
    action: z.enum(["open", "play", "pause"]),
    videoId: z.string().optional(),
  }),
  ServerBase.extend({
    type: z.literal("turn.end"),
    turnId: Id,
    status: z.enum(["completed", "cancelled", "failed"]),
    errorCode: ErrorCode.optional(),
  }),
  ServerBase.extend({
    type: z.literal("conversation.end"),
    conversationId: Id,
    reason: z.enum(["farewell", "timeout"]),
  }),
  ServerBase.extend({
    type: z.literal("error"),
    code: ErrorCode,
    message: z.string(),
    turnId: Id.optional(),
    retryable: z.boolean(),
  }),
  ServerBase.extend({
    type: z.literal("notice"),
    level: z.enum(["info", "warning"]),
    code: z.string(),
    message: z.string(),
  }),
  /** One Construir session in full, with the list of sessions and projects when the client asked with `sessions`. */
  ServerBase.extend({
    type: z.literal("build.chat"),
    sessionId: BuildSessionId.optional(),
    sessions: z.array(BuildSessionSummary).max(40).optional(),
    projects: z.array(BuildProject).max(30).optional(),
    messages: z.array(BuildChatMessage).max(600),
    state: BuildChatState,
  }),
  /** What changed in Construir since the last `build.chat` or `build.update`: messages are replaced by id. */
  ServerBase.extend({
    type: z.literal("build.update"),
    sessionId: BuildSessionId.optional(),
    sessions: z.array(BuildSessionSummary).max(40).optional(),
    messages: z.array(BuildChatMessage).max(600),
    state: BuildChatState,
  }),
  /** The owner's GitHub repositories for a new Construir session, most recently pushed first, or why there are none. */
  ServerBase.extend({
    type: z.literal("build.repos"),
    repos: z.array(BuildRepo).max(300),
    error: z.string().max(300).optional(),
  }),
  ServerBase.extend({ type: z.literal("pong"), t: z.number() }),
  ServerBase.extend({ type: z.literal("phone.action"), id: Id, kind: PhoneActionKind, payload: PhoneValues }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A server message before the connection assigns its sequence number. */
export type OutgoingServerMessage = DistributiveOmit<ServerMessage, "seq">;
