import { createHash, createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, type ClientHttp2Session } from "node:http2";
import { z } from "zod";
import type { ApnsEnvironment, StoredApnsDevice } from "./apns-devices.js";
import { FOCUS_BREAKING_CATEGORIES, URGENT_CATEGORIES, type PushDelivery } from "./notification.js";
import { PushSendError } from "./sender.js";

const TOKEN_TTL_MS = 50 * 60 * 1000;
const EXPIRATION_SECONDS = 6 * 60 * 60;
const TIMEOUT_MS = 10_000;
const MAX_COLLAPSE_ID_BYTES = 64;
const REPLY_CATEGORY = "jarvis.reply";
const GONE_REASONS = ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"];

export const APNS_HOSTS: Record<ApnsEnvironment, string> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

export interface ApnsConfig {
  keyId: string;
  teamId: string;
  bundleId: string;
  privateKey: KeyObject;
}

const optionalText = z
  .string()
  .trim()
  .transform((value) => value || undefined)
  .optional();

const ApnsEnv = z.object({
  APNS_KEY_ID: optionalText,
  APNS_TEAM_ID: optionalText,
  APNS_KEY_FILE: optionalText,
  APNS_BUNDLE_ID: z.string().trim().default("com.lminervino18.jarvis"),
});

/** APNs settings from the environment, or undefined when the app's notifications are not configured. Partial settings are an error. */
export function loadApnsConfig(env: NodeJS.ProcessEnv = process.env): ApnsConfig | undefined {
  const { APNS_KEY_ID: keyId, APNS_TEAM_ID: teamId, APNS_KEY_FILE: keyFile, APNS_BUNDLE_ID: bundleId } = ApnsEnv.parse(env);
  if (!keyId && !teamId && !keyFile) return undefined;
  if (!keyId || !teamId || !keyFile) throw new Error("APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY_FILE must be set together");
  return { keyId, teamId, bundleId, privateKey: createPrivateKey(readFileSync(keyFile)) };
}

/** The ES256 provider token Apple expects in the authorization header. */
export function providerToken(config: Pick<ApnsConfig, "keyId" | "teamId" | "privateKey">, now: Date): string {
  const header = base64url({ alg: "ES256", kid: config.keyId });
  const claims = base64url({ iss: config.teamId, iat: Math.floor(now.getTime() / 1000) });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: config.privateKey, dsaEncoding: "ieee-p1363" });
  return `${header}.${claims}.${signature.toString("base64url")}`;
}

/** The body of one alert: urgent categories rank first in the notification list, the server's trouble sounds through Focus modes unless it is quiet, every category gets its own thread, and a quiet one plays no sound. */
export function apnsPayload(notification: PushDelivery): object {
  const urgent = notification.category !== undefined && URGENT_CATEGORIES.has(notification.category);
  const breaksFocus = !notification.silent && notification.category !== undefined && FOCUS_BREAKING_CATEGORIES.has(notification.category);
  return {
    aps: {
      alert: { title: notification.title, body: notification.body },
      category: notification.buttons ?? REPLY_CATEGORY,
      ...(notification.silent ? {} : { sound: "default" }),
      "thread-id": notification.category ?? "general",
      "interruption-level": breaksFocus ? "time-sensitive" : "active",
      "relevance-score": urgent ? 1 : 0.5,
      ...(notification.badge === undefined ? {} : { badge: notification.badge }),
    },
    url: notification.url,
  };
}

/** Replacing an earlier alert with the same tag, as the web does; Apple allows at most 64 bytes. */
export function collapseId(tag: string): string {
  return Buffer.byteLength(tag) <= MAX_COLLAPSE_ID_BYTES ? tag : createHash("sha256").update(tag).digest("hex");
}

/** One change of a Live Activity, pushed to the token Apple gave that activity. */
export interface LiveActivityPush {
  event: "update" | "end";
  contentState: object;
  timestamp: Date;
  /** When an ended activity leaves the Lock Screen. */
  dismissAt?: Date;
}

export interface ApnsTarget {
  token: string;
  environment: ApnsEnvironment;
}

export interface ApnsSender {
  /** Delivers one alert to one device. Throws PushSendError on any failure. */
  send(device: StoredApnsDevice, notification: PushDelivery): Promise<void>;
  /** Updates or ends one Live Activity. Throws PushSendError on any failure. */
  sendLiveActivity(target: ApnsTarget, update: LiveActivityPush): Promise<void>;
  close(): void;
}

export function liveActivityPayload(update: LiveActivityPush): object {
  return {
    aps: {
      timestamp: Math.floor(update.timestamp.getTime() / 1000),
      event: update.event,
      "content-state": update.contentState,
      ...(update.dismissAt ? { "dismissal-date": Math.floor(update.dismissAt.getTime() / 1000) } : {}),
    },
  };
}

interface ApnsReply {
  status: number;
  reason?: string;
}

/** Sends alerts over one HTTP/2 connection per APNs host, reusing the provider token until it is close to expiring. */
export function createApnsSender(config: ApnsConfig, hosts: Record<ApnsEnvironment, string> = APNS_HOSTS, clock: () => Date = () => new Date()): ApnsSender {
  const sessions = new Map<string, ClientHttp2Session>();
  let token: { value: string; issuedAt: number } | undefined;

  const authorization = (refresh: boolean): string => {
    const now = clock();
    if (refresh || !token || now.getTime() - token.issuedAt > TOKEN_TTL_MS) token = { value: providerToken(config, now), issuedAt: now.getTime() };
    return `bearer ${token.value}`;
  };

  const session = (host: string): ClientHttp2Session => {
    const open = sessions.get(host);
    if (open && !open.closed && !open.destroyed) return open;
    const created = connect(host);
    const forget = () => {
      if (sessions.get(host) === created) sessions.delete(host);
    };
    created.on("error", forget);
    created.on("goaway", forget);
    created.on("close", forget);
    sessions.set(host, created);
    return created;
  };

  const post = (target: ApnsTarget, headers: Record<string, string>, body: object, refresh: boolean): Promise<ApnsReply> =>
    request(session(hosts[target.environment]), { ":method": "POST", ":path": `/3/device/${target.token}`, authorization: authorization(refresh), ...headers }, JSON.stringify(body));

  const deliver = async (target: ApnsTarget, headers: Record<string, string>, body: object): Promise<void> => {
    let reply = await post(target, headers, body, false);
    if (reply.status === 403 && reply.reason === "ExpiredProviderToken") reply = await post(target, headers, body, true);
    if (reply.status === 200) return;
    const gone = reply.status === 410 || (reply.reason !== undefined && GONE_REASONS.includes(reply.reason));
    throw new PushSendError(reply.reason ? `apns_${reply.status}_${reply.reason}` : `apns_http_${reply.status}`, reply.status, gone);
  };

  return {
    send(device, notification) {
      const headers = {
        "apns-topic": config.bundleId,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(clock().getTime() / 1000) + EXPIRATION_SECONDS),
        "apns-collapse-id": collapseId(notification.tag),
      };
      return deliver(device, headers, apnsPayload(notification));
    },
    sendLiveActivity(target, update) {
      const headers = { "apns-topic": `${config.bundleId}.push-type.liveactivity`, "apns-push-type": "liveactivity", "apns-priority": "10" };
      return deliver(target, headers, liveActivityPayload(update));
    },
    close() {
      for (const open of sessions.values()) open.close();
      sessions.clear();
    },
  };
}

function request(session: ClientHttp2Session, headers: Record<string, string>, body: string): Promise<ApnsReply> {
  return new Promise((resolve, reject) => {
    const stream = session.request(headers);
    const chunks: Buffer[] = [];
    let status = 0;
    const timer = setTimeout(() => {
      stream.close();
      reject(new PushSendError("apns_timeout"));
    }, TIMEOUT_MS);
    stream.on("response", (responseHeaders) => {
      status = Number(responseHeaders[":status"]);
    });
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      clearTimeout(timer);
      resolve({ status, reason: replyReason(Buffer.concat(chunks)) });
    });
    stream.on("error", () => {
      clearTimeout(timer);
      reject(new PushSendError("apns_network_error"));
    });
    stream.end(body);
  });
}

function replyReason(body: Buffer): string | undefined {
  if (body.length === 0) return undefined;
  try {
    const reason: unknown = JSON.parse(body.toString("utf8")).reason;
    return typeof reason === "string" && /^[A-Za-z]{1,64}$/.test(reason) ? reason : undefined;
  } catch {
    return undefined;
  }
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
