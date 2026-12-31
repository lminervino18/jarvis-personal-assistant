import { isLidUser, jidNormalizedUser, normalizeMessageContent, toNumber, type WAMessage, type WAMessageKey, type proto } from "baileys";
import type { NewWaMessage, WaMediaInfo } from "./message-store.js";

const IGNORED_SUFFIXES = ["@broadcast", "@newsletter"];
const MEDIA_FIELDS = ["imageMessage", "videoMessage", "audioMessage", "documentMessage", "stickerMessage", "ptvMessage"] as const;

export interface MessageContent {
  kind: "text" | "media";
  text: string;
}

export function isIgnoredJid(jid: string | null | undefined): boolean {
  return !jid || IGNORED_SUFFIXES.some((suffix) => jid.endsWith(suffix));
}

/** The phone-number form of the chat id when WhatsApp gives both, so one chat never splits in two. */
export function chatJidOf(key: WAMessageKey): string | undefined {
  const jid = key.remoteJid && isLidUser(key.remoteJid) && key.remoteJidAlt ? key.remoteJidAlt : key.remoteJid;
  return jid ? jidNormalizedUser(jid) : undefined;
}

export function describeContent(message: proto.IMessage | null | undefined): MessageContent | undefined {
  const content = normalizeMessageContent(message);
  if (!content) return undefined;
  const text = content.conversation ?? content.extendedTextMessage?.text ?? undefined;
  if (text) return { kind: "text", text };
  for (const field of MEDIA_FIELDS) {
    const media = content[field];
    if (media) return { kind: "media", text: (media as { caption?: string | null }).caption ?? "" };
  }
  return undefined;
}

const MEDIA_KIND: Record<(typeof MEDIA_FIELDS)[number], WaMediaInfo["kind"]> = {
  imageMessage: "image",
  videoMessage: "video",
  ptvMessage: "video",
  audioMessage: "audio",
  documentMessage: "document",
  stickerMessage: "sticker",
};

interface MediaFields {
  mimetype?: string | null;
  fileName?: string | null;
  fileLength?: number | Long | null;
  seconds?: number | null;
  ptt?: boolean | null;
  mediaKey?: Uint8Array | null;
  directPath?: string | null;
  url?: string | null;
}

type Long = Parameters<typeof toNumber>[0];

/** The file of a media message: what it is and where to fetch it later; undefined without a decryption key. */
export function mediaOf(message: proto.IMessage | null | undefined): WaMediaInfo | undefined {
  const content = normalizeMessageContent(message);
  if (!content) return undefined;
  for (const field of MEDIA_FIELDS) {
    const media = content[field] as MediaFields | null | undefined;
    if (!media?.mediaKey?.length || (!media.directPath && !media.url)) continue;
    const size = media.fileLength === null || media.fileLength === undefined ? null : toNumber(media.fileLength);
    return {
      kind: MEDIA_KIND[field],
      mimetype: media.mimetype ?? null,
      fileName: media.fileName ?? null,
      size: size !== null && Number.isFinite(size) ? size : null,
      seconds: media.seconds ?? null,
      voiceNote: media.ptt === true,
      locator: { mediaKey: Buffer.from(media.mediaKey).toString("base64"), directPath: media.directPath ?? null, url: media.url ?? null },
    };
  }
  return undefined;
}

const MEDIA_LABEL: Record<(typeof MEDIA_FIELDS)[number], string> = {
  imageMessage: "foto",
  videoMessage: "video",
  ptvMessage: "video",
  audioMessage: "audio",
  documentMessage: "documento",
  stickerMessage: "sticker",
};

const QUOTED_CHARS = 500;

/** The message this one answers, when the sender quoted one: its id and a short text to show if it is not stored. */
export function quoteOf(message: proto.IMessage | null | undefined): { id: string; text: string } | undefined {
  const content = normalizeMessageContent(message);
  if (!content) return undefined;
  for (const value of Object.values(content)) {
    const info = (value as { contextInfo?: proto.IContextInfo | null } | null | undefined)?.contextInfo;
    if (!info?.stanzaId) continue;
    const quoted = describeContent(info.quotedMessage);
    const field = MEDIA_FIELDS.find((name) => normalizeMessageContent(info.quotedMessage)?.[name]);
    const label = field ? `[${MEDIA_LABEL[field]}]` : "";
    return { id: info.stanzaId, text: [label, quoted?.text ?? ""].filter(Boolean).join(" ").slice(0, QUOTED_CHARS) };
  }
  return undefined;
}

function senderOf(key: WAMessageKey, chatJid: string): string | null {
  if (key.fromMe) return null;
  const participant = key.participantAlt ?? key.participant;
  return participant ? jidNormalizedUser(participant) : chatJid;
}

/** Maps a Baileys message to a stored row, or undefined for statuses, reactions, protocol messages and the like. */
export function toNewMessage(message: WAMessage): NewWaMessage | undefined {
  const chatJid = chatJidOf(message.key);
  const id = message.key.id;
  const content = describeContent(message.message);
  const seconds = toNumber(message.messageTimestamp);
  if (!id || !chatJid || isIgnoredJid(chatJid) || !content || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const media = content.kind === "media" ? mediaOf(message.message) : undefined;
  const quote = quoteOf(message.message);
  return {
    ...(quote ? { quotedId: quote.id, quotedText: quote.text } : {}),
    ...(media ? { media } : {}),
    id,
    chatJid,
    senderJid: senderOf(message.key, chatJid),
    senderName: message.key.fromMe ? null : (message.pushName ?? null),
    fromMe: message.key.fromMe === true,
    tsUtc: new Date(seconds * 1000).toISOString(),
    text: content.text,
    kind: content.kind,
    source: "baileys",
  };
}
