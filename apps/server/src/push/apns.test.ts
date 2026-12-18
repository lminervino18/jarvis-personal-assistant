import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Http2Server, type IncomingHttpHeaders } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { apnsPayload, collapseId, createApnsSender, loadApnsConfig, providerToken, type ApnsConfig, type ApnsSender } from "./apns.js";
import { ApnsDeviceStore } from "./apns-devices.js";
import { PushSendError } from "./sender.js";

const NOW = new Date("2026-12-14T15:00:00.000Z");
const TOKEN = "a".repeat(64);
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const config: ApnsConfig = { keyId: "KEYFIXTURE", teamId: "TEAMFIXTURE", bundleId: "com.example.jarvis", privateKey: keys.privateKey };
const alert = { title: "J.A.R.V.IS", body: "Lista la portada", tag: "image:1", url: "/creaciones", category: "creations" as const };

function decode(part: string): unknown {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

describe("apns config", () => {
  it("is absent when nothing is set and reads the key file when everything is", () => {
    expect(loadApnsConfig({})).toBeUndefined();
    const file = join(mkdtempSync(join(tmpdir(), "apns-")), "key.p8");
    writeFileSync(file, keys.privateKey.export({ type: "pkcs8", format: "pem" }));
    const loaded = loadApnsConfig({ APNS_KEY_ID: "KEYFIXTURE", APNS_TEAM_ID: "TEAMFIXTURE", APNS_KEY_FILE: file });
    expect(loaded).toMatchObject({ keyId: "KEYFIXTURE", teamId: "TEAMFIXTURE", bundleId: "com.lminervino18.jarvis" });
    expect(loaded?.privateKey.asymmetricKeyType).toBe("ec");
  });

  it("rejects partial settings", () => {
    expect(() => loadApnsConfig({ APNS_KEY_ID: "KEYFIXTURE" })).toThrow(/must be set together/);
  });
});

describe("apns provider token", () => {
  it("is an ES256 token for the team, signed with the key", () => {
    const [header, claims, signature] = providerToken(config, NOW).split(".") as [string, string, string];
    expect(decode(header)).toEqual({ alg: "ES256", kid: "KEYFIXTURE" });
    expect(decode(claims)).toEqual({ iss: "TEAMFIXTURE", iat: NOW.getTime() / 1000 });
    const valid = verify("sha256", Buffer.from(`${header}.${claims}`), { key: keys.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
    expect(valid).toBe(true);
  });
});

describe("apns payload", () => {
  it("ranks urgent categories first and threads every category", () => {
    expect(apnsPayload({ ...alert, badge: 2 })).toEqual({
      aps: { alert: { title: "J.A.R.V.IS", body: "Lista la portada" }, category: "jarvis.reply", sound: "default", "thread-id": "creations", "interruption-level": "active", "relevance-score": 0.5, badge: 2 },
      url: "/creaciones",
    });
    expect(apnsPayload({ ...alert, category: "approvals" })).toMatchObject({ aps: { "thread-id": "approvals", "relevance-score": 1 } });
    expect(apnsPayload({ title: "J.A.R.V.IS", body: "Hola", tag: "x", url: "/" })).toMatchObject({ aps: { "thread-id": "general", "relevance-score": 0.5 } });
    expect((apnsPayload({ ...alert, silent: true }) as { aps: object }).aps).not.toHaveProperty("sound");
    expect(apnsPayload({ ...alert, category: "server" })).toMatchObject({ aps: { "interruption-level": "time-sensitive" } });
    expect(apnsPayload({ ...alert, category: "server", silent: true })).toMatchObject({ aps: { "interruption-level": "active" } });
    expect(apnsPayload({ ...alert, category: "approvals" })).toMatchObject({ aps: { "interruption-level": "active" } });
  });

  it("shows the buttons the notification asks for, and «Responder» otherwise", () => {
    expect(apnsPayload({ ...alert, buttons: "jarvis.reminder" })).toMatchObject({ aps: { category: "jarvis.reminder" } });
    expect(apnsPayload(alert)).toMatchObject({ aps: { category: "jarvis.reply" } });
  });

  it("keeps short tags and hashes long ones to Apple's 64 bytes", () => {
    expect(collapseId("lead-alert:0b8e2a4c")).toBe("lead-alert:0b8e2a4c");
    expect(collapseId(`task:${"x".repeat(80)}`)).toMatch(/^[0-9a-f]{64}$/);
  });
});

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

describe("apns sender", () => {
  let server: Http2Server | undefined;
  let sender: ApnsSender | undefined;

  afterEach(async () => {
    sender?.close();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
    sender = undefined;
  });

  async function fakeApple(replies: { status: number; reason?: string }[]): Promise<{ host: string; received: Received[] }> {
    const received: Received[] = [];
    server = createServer();
    server.on("stream", (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        received.push({ headers, body: Buffer.concat(chunks).toString("utf8") });
        const reply = replies[Math.min(received.length, replies.length) - 1] ?? { status: 200 };
        stream.respond({ ":status": reply.status });
        stream.end(reply.reason ? JSON.stringify({ reason: reply.reason }) : undefined);
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    return { host: `http://127.0.0.1:${port}`, received };
  }

  function start(host: string): ApnsSender {
    sender = createApnsSender(config, { sandbox: host, production: host }, () => NOW);
    return sender;
  }

  it("posts the alert to the device's path with the topic, type and collapse id", async () => {
    const apple = await fakeApple([{ status: 200 }]);
    await start(apple.host).send({ id: "d1", token: TOKEN, environment: "sandbox" }, { ...alert, badge: 1 });
    const [request] = apple.received;
    expect(request?.headers).toMatchObject({
      ":method": "POST",
      ":path": `/3/device/${TOKEN}`,
      "apns-topic": "com.example.jarvis",
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-collapse-id": "image:1",
      "apns-expiration": String(NOW.getTime() / 1000 + 6 * 60 * 60),
    });
    expect(request?.headers.authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(JSON.parse(request?.body ?? "")).toEqual(apnsPayload({ ...alert, badge: 1 }));
  });

  it("moves a Live Activity on its own topic and push type, and ends it with a dismissal date", async () => {
    const apple = await fakeApple([{ status: 200 }]);
    const later = new Date(NOW.getTime() + 30 * 60_000);
    await start(apple.host).sendLiveActivity({ token: TOKEN, environment: "sandbox" }, { event: "end", contentState: { status: "idle", done: 3 }, timestamp: NOW, dismissAt: later });
    const [request] = apple.received;
    expect(request?.headers).toMatchObject({ ":path": `/3/device/${TOKEN}`, "apns-topic": "com.example.jarvis.push-type.liveactivity", "apns-push-type": "liveactivity", "apns-priority": "10" });
    expect(request?.headers["apns-collapse-id"]).toBeUndefined();
    expect(JSON.parse(request?.body ?? "")).toEqual({
      aps: { timestamp: NOW.getTime() / 1000, event: "end", "content-state": { status: "idle", done: 3 }, "dismissal-date": later.getTime() / 1000 },
    });
  });

  it("reuses one connection and one token for several alerts", async () => {
    const apple = await fakeApple([{ status: 200 }]);
    const apns = start(apple.host);
    await apns.send({ id: "d1", token: TOKEN, environment: "sandbox" }, alert);
    await apns.send({ id: "d2", token: "b".repeat(64), environment: "production" }, alert);
    expect(apple.received).toHaveLength(2);
    expect(apple.received[0]?.headers.authorization).toBe(apple.received[1]?.headers.authorization);
  });

  it("signs a fresh token once when Apple says the token expired", async () => {
    const apple = await fakeApple([{ status: 403, reason: "ExpiredProviderToken" }, { status: 200 }]);
    await start(apple.host).send({ id: "d1", token: TOKEN, environment: "sandbox" }, alert);
    expect(apple.received).toHaveLength(2);
  });

  it("marks uninstalled apps and bad tokens as gone, and the rest as retryable", async () => {
    const cases = [
      { reply: { status: 410, reason: "Unregistered" }, code: "apns_410_Unregistered", gone: true },
      { reply: { status: 400, reason: "BadDeviceToken" }, code: "apns_400_BadDeviceToken", gone: true },
      { reply: { status: 503, reason: "ServiceUnavailable" }, code: "apns_503_ServiceUnavailable", gone: false },
      { reply: { status: 500 }, code: "apns_http_500", gone: false },
    ];
    for (const { reply, code, gone } of cases) {
      const apple = await fakeApple([reply]);
      const failure = await start(apple.host)
        .send({ id: "d1", token: TOKEN, environment: "sandbox" }, alert)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(PushSendError);
      expect(failure).toMatchObject({ code, isGone: gone });
      sender?.close();
      await new Promise<void>((resolve) => server?.close(() => resolve()));
    }
    server = undefined;
  });

  it("reports an unreachable service without details", async () => {
    const apple = await fakeApple([]);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
    const failure = await start(apple.host)
      .send({ id: "d1", token: TOKEN, environment: "sandbox" }, alert)
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "apns_network_error", isGone: false });
  });
});

describe("apns devices", () => {
  it("stores a token once and refreshes it when the app registers again", () => {
    const store = new ApnsDeviceStore(openMigratedDatabase(":memory:"));
    expect(store.save({ token: TOKEN, environment: "sandbox", appVersion: "1.0 (3)" }, NOW)).toBe(true);
    expect(store.save({ token: TOKEN, environment: "production" }, NOW)).toBe(false);
    expect(store.list()).toEqual([{ id: expect.any(String), token: TOKEN, environment: "production" }]);
  });
});
