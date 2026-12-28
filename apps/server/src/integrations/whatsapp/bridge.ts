import type { AuthenticationState, BaileysEventMap } from "baileys";
import type { Logger } from "pino";
import { WhatsAppEventHandlers } from "./event-handlers.js";
import type { LinkMode, WaSyncStatus, WhatsAppStore } from "./message-store.js";
import type { DbAuthState } from "./auth-state.js";
import { toWhatsAppText } from "./format.js";
import { OWN_CHAT, type WhatsAppOutbox } from "./outbox.js";
import type { PairingStore } from "./pairing-store.js";
import { CloseCode, UNLINKED, type CloseDecision, type ReconnectPolicy } from "./reconnect-policy.js";

/** Attachments named like this (WebP) go out as stickers; any other WebP is a photo. */
export const STICKER_SUFFIX = ".sticker.webp";

/** What the bridge sends: plain text, or a file as a photo, video, audio or document (with a caption where WhatsApp allows one). */
export type OutgoingContent =
  | { text: string }
  | { sticker: Buffer }
  | { image: Buffer; caption: string; mimetype: string }
  | { video: Buffer; caption: string; mimetype: string }
  | { audio: Buffer; mimetype: string; ptt: boolean }
  | { document: Buffer; mimetype: string; fileName: string; caption: string };

/** A message as Baileys needs it to show it quoted above a reply. */
export interface QuotedWaMessage {
  key: { remoteJid: string; id: string; fromMe: boolean; participant?: string };
  message: { conversation: string };
}

/** The owner's own chat id from the paired device id ("5491100000000:12@s.whatsapp.net" → "5491100000000@s.whatsapp.net"). */
export function ownChat(deviceId: string | undefined): string | undefined {
  const user = deviceId?.split("@")[0]?.split(":")[0];
  return user ? `${user}@s.whatsapp.net` : undefined;
}

const HEARTBEAT_MS = 60_000;
const STABLE_MS = 120_000;
const QR_VALID_MS = 60_000;
/** WhatsApp keeps a pairing code valid for a few minutes. */
const CODE_VALID_MS = 3 * 60_000;
const OUTBOX_POLL_MS = 3_000;
const WAKE_POLL_MS = 5_000;
const SLOW_RETRY_FROM_MS = 10 * 60_000;
const NEEDS_PAIRING = "Hay que vincular WhatsApp: tocá «Vincular» en Configuración.";
/** The detail Configuración reads to show «Conectando…» while the code is being asked for. */
export const CONNECTING = "Conectando…";
const WAITING_CODE = "Esperando el código.";
const NO_NUMBER = UNLINKED + "no tengo guardado tu número. Pedime el QR por el chat para vincular.";
const CODE_FAILED = UNLINKED + "WhatsApp no dio el código. Tocá «Vincular» para probar de nuevo.";

/** The slice of a Baileys socket the bridge uses: events, plus sending a text the owner confirmed. */
export interface BridgeSocket {
  ev: { on<E extends keyof BaileysEventMap>(event: E, listener: (data: BaileysEventMap[E]) => void): void };
  end(error: Error | undefined): void;
  /** Removes this linked device from the account. */
  logout?(): Promise<void>;
  sendMessage(jid: string, content: OutgoingContent, options?: { quoted?: QuotedWaMessage }): Promise<{ key?: { id?: string | null } } | undefined>;
  /** Asks WhatsApp for a code to link this device by phone number instead of a QR. */
  requestPairingCode?(phoneNumber: string): Promise<string>;
}

export interface BridgeOptions {
  store: WhatsAppStore;
  auth: Pick<DbAuthState, "state" | "saveCreds" | "clear">;
  pairing: Pick<PairingStore, "publish" | "publishCode" | "rememberNumber" | "number" | "rememberRelink" | "lastRelink" | "clear" | "publishAccount" | "forgetAccount">;
  /** Tells the owner the pairing code, outside Configuración (a push notification). */
  notifyCode?(code: string, now: Date): void;
  /** Messages the owner confirmed. Without it the bridge never sends anything. */
  outbox?: Pick<WhatsAppOutbox, "claimNext" | "markSent" | "markFailed" | "abandonInterrupted">;
  /** Reads chat attachments for outgoing photos and documents. */
  files?: { read(id: string): { attachment: { name: string; mediaType: string }; data: Buffer } | undefined };
  connect(auth: AuthenticationState): BridgeSocket;
  /** Looks up the WhatsApp Web version WhatsApp accepts now, after it rejected the one in use. */
  refreshVersion?: () => Promise<void>;
  policy: ReconnectPolicy;
  log: Pick<Logger, "info" | "warn" | "error">;
  now?: () => Date;
  /** The owner's time zone, to know when silence is strange. */
  timezone?: string;
}

/** Silence in the owner's waking hours that is not normal for this account. */
const STALL_MS = 90 * 60_000;
/** How long after a fresh connection the silence has to go on before linking again. */
const STALL_CONFIRM_MS = 45 * 60_000;
/** Linking again is done by itself at most this often. */
const RELINK_EVERY_MS = 12 * 3_600_000;
const LOGOUT_WAIT_MS = 5_000;
const RELINK_EXPIRED = "Se desvinculó WhatsApp solo porque dejó de recibir mensajes y el código no se cargó a tiempo. Tocá «Vincular» en Configuración.";
const UNLINKED_BY_OWNER = UNLINKED + "lo desconectaste desde Configuración. Tocá «Vincular» para volver a conectarlo.";
const WAKING_HOURS = [10, 22] as const;

export type BridgePhase = "idle" | "connecting" | "open" | "waiting" | "stopped";

const statusCodeOf = (error: unknown): number | undefined => (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
const errorName = (error: unknown) => (error instanceof Error ? error.name : "unknown");
/** WhatsApp's short reason for a close («Connection Failure», «Stream Errored (conflict)»), never message contents. */
const closeReason = (error: unknown) => (error instanceof Error ? error.message.slice(0, 80) : undefined);

/**
 * WhatsApp session. It reacts to events and records them, and sends only texts the owner
 * confirmed through the outbox, one at a time. It never sends receipts or presence, and reconnects
 * with capped backoff, then once every half hour. When the session is signed out or invalid, or
 * WhatsApp refuses it, it waits for the owner: opening Configuración asks it to connect again, with
 * a pairing code sent to the owner's saved number when there is no session, or a QR only when the owner asked for one in the chat. It never offers codes or QRs nobody asked for.
 */
export class WhatsAppBridge {
  phase: BridgePhase = "idle";
  private socket?: BridgeSocket;
  private reconnectTimer?: NodeJS.Timeout;
  private heartbeat?: NodeJS.Timeout;
  private stableTimer?: NodeJS.Timeout;
  private outboxTimer?: NodeJS.Timeout;
  private wakeTimer?: NodeJS.Timeout;
  private sending = false;
  private relinked = false;
  private refreshedAt?: number;
  /** How this socket links a new device, and whether the code was already asked for on it. */
  private linking: { mode: LinkMode; asked: boolean } = { mode: "code", asked: false };
  private readonly handlers: WhatsAppEventHandlers;
  private readonly now: () => Date;

  constructor(private readonly options: BridgeOptions) {
    this.now = options.now ?? (() => new Date());
    this.handlers = new WhatsAppEventHandlers(options.store, this.now);
    const abandoned = options.outbox?.abandonInterrupted(this.now()) ?? 0;
    if (abandoned > 0) options.log.warn({ abandoned }, "whatsapp messages interrupted while sending were not retried");
  }

  start(): void {
    if (this.phase !== "idle") return;
    const me = this.options.auth.state.creds.me;
    this.rememberNumber(me?.id);
    if (me) this.open();
    else this.waitForOwner("logged_out", NEEDS_PAIRING);
  }

  stop(): void {
    this.clearTimers();
    this.options.pairing.clear();
    const socket = this.socket;
    this.socket = undefined;
    socket?.end(undefined);
    if (this.phase !== "stopped") this.options.store.setStatus("baileys", "disconnected", this.now(), "Puente detenido.");
    this.phase = "stopped";
  }

  private open(mode: LinkMode = "code"): void {
    clearInterval(this.wakeTimer);
    this.wakeTimer = undefined;
    if (this.options.store.takeWake(this.now()) === "unlink") return void this.unlink();
    this.linking = { mode, asked: false };
    if (mode === "code" && !this.options.auth.state.creds.me) this.options.store.setStatus("baileys", "pairing", this.now(), CONNECTING);
    this.phase = "connecting";
    const socket = this.options.connect(this.options.auth.state);
    this.socket = socket;
    this.listen(socket);
  }

  private listen(socket: BridgeSocket): void {
    const on = <E extends keyof BaileysEventMap>(event: E, handler: (data: BaileysEventMap[E]) => void) =>
      socket.ev.on(event, (data) => {
        if (this.socket !== socket) return;
        try {
          handler(data);
        } catch (error) {
          this.options.log.error({ event, error: errorName(error) }, "whatsapp event handler failed");
        }
      });

    on("creds.update", () => void this.persistCreds());
    on("connection.update", (update) => {
      if (update.qr) {
        if (this.linking.mode === "qr") this.publishQr(update.qr);
        else void this.requestCode(socket);
      }
      if (update.connection === "open") this.handleOpen();
      if (update.connection === "close") this.handleClose(socket, update.lastDisconnect?.error);
    });
    on("messages.upsert", ({ messages }) => void this.handlers.messagesUpsert(messages));
    on("messages.update", (updates) => this.handlers.messagesUpdate(updates));
    on("messages.delete", (event) => this.handlers.messagesDelete(event));
    on("messaging-history.set", (event) => {
      this.handlers.historySet(event);
      this.options.store.refreshSyncState("baileys", this.currentStatus(), this.now());
    });
    on("chats.upsert", (chats) => this.handlers.chatNames(chats));
    on("contacts.upsert", (contacts) => this.handlers.contactNames(contacts));
    on("groups.upsert", (groups) => this.handlers.groupSubjects(groups));
    on("groups.update", (groups) => this.handlers.groupSubjects(groups));
  }

  private async persistCreds(): Promise<void> {
    try {
      await this.options.auth.saveCreds();
    } catch (error) {
      this.options.log.error({ error: errorName(error) }, "whatsapp credentials could not be saved");
    }
  }

  private currentStatus(): WaSyncStatus {
    return this.phase === "open" ? "connected" : "disconnected";
  }

  private publishQr(qr: string): void {
    const now = this.now();
    this.options.pairing.publish(qr, new Date(now.getTime() + QR_VALID_MS), now);
    this.options.store.setStatus("baileys", "pairing", now, "Esperando que escanees el código QR.");
  }

  /** Links by code: asks WhatsApp once per socket for the code, sent to the owner's saved number, and tells the owner. */
  private async requestCode(socket: BridgeSocket): Promise<void> {
    if (this.linking.asked || !socket.requestPairingCode) return;
    this.linking.asked = true;
    const number = this.options.pairing.number();
    if (!number) return this.giveUpLinking(socket, NO_NUMBER);
    try {
      const raw = await socket.requestPairingCode(number);
      if (this.socket !== socket) return;
      const code = raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
      const now = this.now();
      this.options.pairing.publishCode(code, new Date(now.getTime() + CODE_VALID_MS), now);
      this.options.store.setStatus("baileys", "pairing", now, WAITING_CODE);
      this.tellCode(code, now);
    } catch (error) {
      this.options.log.warn({ error: errorName(error) }, "whatsapp pairing code could not be requested");
      if (this.socket === socket) this.giveUpLinking(socket, CODE_FAILED);
    }
  }

  private tellCode(code: string, now: Date): void {
    try {
      this.options.notifyCode?.(code, now);
    } catch (error) {
      this.options.log.warn({ error: errorName(error) }, "whatsapp pairing code could not be notified");
    }
  }

  private giveUpLinking(socket: BridgeSocket, detail: string): void {
    this.socket = undefined;
    socket.end(undefined);
    this.waitForOwner("logged_out", detail);
  }

  private rememberNumber(deviceId: string | undefined): void {
    const number = ownChat(deviceId)?.split("@")[0];
    if (number) this.options.pairing.rememberNumber(number, this.now());
  }

  private handleOpen(): void {
    this.phase = "open";
    this.relinked = false;
    this.options.pairing.clear();
    this.options.store.refreshSyncState("baileys", "connected", this.now());
    this.heartbeat = setInterval(() => {
      this.options.store.setStatus("baileys", "connected", this.now());
      this.checkStall();
    }, HEARTBEAT_MS);
    this.stableTimer = setTimeout(() => this.options.policy.reset(), STABLE_MS);
    if (this.options.outbox) this.outboxTimer = setInterval(() => void this.sendNextConfirmed(), OUTBOX_POLL_MS);
    const me = this.options.auth.state.creds.me;
    const number = me?.id ? ownChat(me.id)?.split("@")[0] : undefined;
    this.rememberNumber(me?.id);
    if (number) this.options.pairing.publishAccount({ number, ...(me?.name ? { name: me.name } : {}) }, this.now());
    this.watchForWake();
    this.options.log.info("whatsapp connection open");
  }

  /** Sends the oldest confirmed message, at most once: it is claimed before the socket call. */
  async sendNextConfirmed(): Promise<void> {
    const { outbox } = this.options;
    const socket = this.socket;
    if (!outbox || !socket || this.phase !== "open" || this.sending) return;
    const message = outbox.claimNext(this.now());
    if (!message) return;
    this.sending = true;
    try {
      const target = message.chatJid === OWN_CHAT ? ownChat(this.options.auth.state.creds.me?.id) : message.chatJid;
      if (!target) throw new Error("own number unknown");
      let sent: Awaited<ReturnType<BridgeSocket["sendMessage"]>>;
      const quoted: QuotedWaMessage | undefined = message.quote
        ? { key: { remoteJid: target, id: message.quote.id, fromMe: message.quote.fromMe, ...(message.quote.participant ? { participant: message.quote.participant } : {}) }, message: { conversation: message.quote.text } }
        : undefined;
      for (const [index, content] of this.contents(message).entries()) sent = await socket.sendMessage(target, content, index === 0 && quoted ? { quoted } : undefined);
      outbox.markSent(message.id, sent?.key?.id ?? undefined, this.now());
      this.options.log.info("whatsapp message sent");
    } catch (error) {
      outbox.markFailed(message.id, errorName(error), this.now());
      this.options.log.warn({ error: errorName(error) }, "whatsapp message could not be sent");
    } finally {
      this.sending = false;
    }
  }

  /** One message, or the text and then the audio, since WhatsApp audios carry no caption. */
  private contents(message: { text: string; attachmentId?: string }): OutgoingContent[] {
    const text = toWhatsAppText(message.text) || message.text.trim();
    if (!message.attachmentId) return [{ text }];
    const file = this.options.files?.read(message.attachmentId);
    if (!file) throw new Error("attachment missing");
    const { mediaType, name } = file.attachment;
    if (mediaType === "image/webp" && name.endsWith(STICKER_SUFFIX)) return [{ sticker: file.data }];
    if (mediaType.startsWith("image/")) return [{ image: file.data, caption: text, mimetype: mediaType }];
    if (mediaType.startsWith("video/")) return [{ video: file.data, caption: text, mimetype: mediaType }];
    if (mediaType.startsWith("audio/")) {
      const audio: OutgoingContent = { audio: file.data, mimetype: mediaType, ptt: mediaType.includes("ogg") || mediaType.includes("opus") };
      return text ? [{ text }, audio] : [audio];
    }
    return [{ document: file.data, mimetype: mediaType, fileName: name, caption: text }];
  }

  private handleClose(socket: BridgeSocket, error: unknown): void {
    this.clearTimers();
    this.options.pairing.clear();
    this.socket = undefined;
    socket.end(undefined);
    const code = statusCodeOf(error);
    const reason = closeReason(error);
    if (code === CloseCode.rejectedVersion) void this.options.refreshVersion?.();
    const decision = this.options.policy.decide(code, Boolean(this.options.auth.state.creds.me));
    if (decision.action === "stop") {
      this.options.log.warn({ code, reason }, "whatsapp connection closed for good");
      this.halt(decision);
    } else this.scheduleReconnect(decision.delayMs, decision.attempt, code, reason);
  }

  private scheduleReconnect(delayMs: number, attempt: number, code?: number, reason?: string): void {
    this.phase = "waiting";
    const detail = delayMs >= SLOW_RETRY_FROM_MS ? `Sin conexión; vuelvo a probar en ${Math.round(delayMs / 60_000)} minutos.` : `Reconectando (intento ${attempt}).`;
    this.options.store.setStatus("baileys", "disconnected", this.now(), detail);
    this.options.log.warn({ attempt, delayMs, code, reason }, "whatsapp connection closed, reconnecting");
    this.reconnectTimer = setTimeout(() => this.open(), delayMs);
    this.watchForWake();
  }

  private halt(decision: Extract<CloseDecision, { action: "stop" }>): void {
    if (decision.clearSession) {
      this.options.auth.clear();
      this.options.pairing.forgetAccount();
    }
    this.options.log.warn({ status: decision.status }, "whatsapp bridge stopped, waiting for the owner to reconnect it");
    this.waitForOwner(decision.status, this.relinked && decision.status === "logged_out" ? RELINK_EXPIRED : decision.detail);
  }

  /** Stays down until the owner asks for a connection from Configuración. */
  private waitForOwner(status: WaSyncStatus, detail: string): void {
    this.options.store.refreshSyncState("baileys", status, this.now(), detail);
    this.phase = "stopped";
    this.watchForWake();
  }

  /**
   * A session can stay connected, with its heartbeat, and stop receiving: WhatsApp answers nothing and
   * delivers nothing. In the owner's waking hours, with an account that is normally busy, long silence
   * gets one fresh connection; if it goes on, the bridge links again by itself, with a code to the
   * saved number that reaches the owner as a notification (WhatsApp wants the phone to approve it).
   */
  private checkStall(): void {
    const silence = this.options.store.inboundSilence(this.now());
    if (!silence || silence.silentMs < STALL_MS || !silence.busy || !this.silenceInOneDay(silence.lastAt)) {
      this.refreshedAt = undefined;
      return;
    }
    const now = this.now().getTime();
    const silentMinutes = Math.round(silence.silentMs / 60_000);
    if (this.refreshedAt === undefined) {
      this.refreshedAt = now;
      this.options.log.warn({ silentMinutes }, "whatsapp receives nothing, connecting again");
      this.reconnectNow();
      return;
    }
    if (now - this.refreshedAt < STALL_CONFIRM_MS || now - this.options.pairing.lastRelink() < RELINK_EVERY_MS) return;
    if (!this.options.pairing.number()) {
      this.options.log.warn({ silentMinutes }, "whatsapp receives nothing and the owner's number is not saved, not linking again");
      this.options.pairing.rememberRelink(this.now());
      return;
    }
    this.options.pairing.rememberRelink(this.now());
    this.options.log.warn({ silentMinutes }, "whatsapp connected but receives nothing, linking again");
    void this.relinkByCode();
  }

  /** Whether the silence began and still is inside the owner's waking hours of one day: a night or a morning start never counts. */
  private silenceInOneDay(lastAt: Date): boolean {
    const zone = (date: Date) => {
      try {
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: this.options.timezone ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(date);
        const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
        return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
      } catch {
        return { day: "", hour: -1 };
      }
    };
    const last = zone(lastAt);
    const now = zone(this.now());
    const waking = (hour: number) => hour >= WAKING_HOURS[0] && hour < WAKING_HOURS[1];
    return last.day === now.day && waking(last.hour) && waking(now.hour);
  }

  private reconnectNow(): void {
    const socket = this.socket;
    this.clearTimers();
    this.options.pairing.clear();
    this.socket = undefined;
    socket?.end(undefined);
    this.scheduleReconnect(2_000, 1);
  }

  /** Removes this device from the account (as far as WhatsApp answers), forgets the session and asks for a code to link a new one. */
  private async relinkByCode(): Promise<void> {
    this.phase = "connecting";
    this.options.store.setStatus("baileys", "pairing", this.now(), CONNECTING);
    await this.leaveAccount();
    if (this.phase !== "connecting" || this.socket) return;
    this.relinked = true;
    this.open("code");
  }

  /** The owner's «Desconectar» in Configuración: leaves the account and waits until the owner links again. */
  private async unlink(): Promise<void> {
    this.phase = "stopped";
    await this.leaveAccount();
    this.relinked = false;
    this.options.log.info("whatsapp unlinked by the owner");
    this.waitForOwner("logged_out", UNLINKED_BY_OWNER);
  }

  /** Asks WhatsApp to remove this device (five seconds at most; the device can stay in the phone's list if it does not answer) and forgets the session. */
  private async leaveAccount(): Promise<void> {
    const socket = this.socket;
    this.clearTimers();
    this.options.pairing.clear();
    this.socket = undefined;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([socket?.logout?.().catch(() => undefined), new Promise((resolve) => (timer = setTimeout(resolve, LOGOUT_WAIT_MS)))]);
    clearTimeout(timer);
    socket?.end(undefined);
    this.refreshedAt = undefined;
    this.options.auth.clear();
    this.options.pairing.forgetAccount();
  }

  /** The owner can ask from Configuración to connect right now while disconnected, and to unlink at any time. */
  private watchForWake(): void {
    this.wakeTimer = setInterval(() => {
      const mode = this.options.store.takeWake(this.now());
      if (!mode) return;
      if (mode === "unlink") return void this.unlink();
      if (this.phase === "open") return;
      this.options.log.info("whatsapp reconnection asked by the owner");
      clearTimeout(this.reconnectTimer);
      this.options.policy.reset();
      this.open(mode);
    }, WAKE_POLL_MS);
  }

  private clearTimers(): void {
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeat);
    clearTimeout(this.stableTimer);
    clearInterval(this.outboxTimer);
    clearInterval(this.wakeTimer);
    this.reconnectTimer = this.heartbeat = this.stableTimer = this.outboxTimer = this.wakeTimer = undefined;
  }
}
