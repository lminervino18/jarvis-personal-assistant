import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { TaskStore } from "../tasks/task-store.js";
import { BuildChatService } from "./build-chat-service.js";
import { BuildChatStore } from "./build-chat-store.js";
import { registerSecretRoutes, type SecretDeps } from "./secret-routes.js";
import { secretMetaFromInput } from "./secret-slots.js";

async function server(over: Partial<SecretDeps> = {}, owner = true) {
  const app = Fastify();
  const deps: SecretDeps = {
    pending: (_session, message) => (message === 5 ? { slot: "azure-token", meta: { organization: "lminervino18", project: "segui", buildPipeline: 2, signPipeline: 1 } } : undefined),
    apply: {
      "azure-token": vi.fn(async () => "ok" as const),
      "vercel-token": vi.fn(async () => "ok" as const),
      "vultr-key": vi.fn(async () => "ok" as const),
      "cloudflare-token": vi.fn(async () => "ok" as const),
    },
    answer: vi.fn(),
    ...over,
  };
  registerSecretRoutes(app, { requireOwner: () => owner } as never, deps);
  await app.ready();
  return { app, deps };
}

const body = { sessionId: "s1", messageId: 5, value: "tok-1234567890" };

describe("secret routes", () => {
  it("applies the value to its slot with any non-secret metadata and tells the session without the value", async () => {
    const { app, deps } = await server();
    const response = await app.inject({ method: "POST", url: "/api/build/secret", payload: body });
    expect(response.statusCode).toBe(200);
    expect(deps.apply["azure-token"]).toHaveBeenCalledWith("tok-1234567890", {
      organization: "lminervino18",
      project: "segui",
      buildPipeline: 2,
      signPipeline: 1,
    });
    const [, , text] = vi.mocked(deps.answer).mock.calls[0]!;
    expect(text).toContain("azure-token");
    expect(text).not.toContain("tok-1234567890");
  });

  it("refuses strangers, requests nobody made and values the provider rejects", async () => {
    expect((await (await server({}, false)).app.inject({ method: "POST", url: "/api/build/secret", payload: body })).statusCode).toBe(401);
    expect((await (await server()).app.inject({ method: "POST", url: "/api/build/secret", payload: { ...body, messageId: 9 } })).statusCode).toBe(409);
    const rejected = await server({
      apply: {
        "azure-token": async () => "invalid",
        "vercel-token": async () => "ok",
        "vultr-key": async () => "ok",
        "cloudflare-token": async () => "ok",
      },
    });
    expect((await rejected.app.inject({ method: "POST", url: "/api/build/secret", payload: body })).statusCode).toBe(400);
    expect(rejected.deps.answer).not.toHaveBeenCalled();
  });

  it("persists the pending slot and metadata in BuildChatStore, closes once answered, and never exposes the secret in messages", async () => {
    const db = openMigratedDatabase(":memory:", workMigrations);
    const chats = new BuildChatStore(db);
    const now = new Date("2026-12-21T18:00:00Z");
    const service = new BuildChatService(chats, new TaskStore(db), () => now);
    const sessionId = (await service.session({ action: "create" })).sessionId!;
    const meta = secretMetaFromInput({
      destino: "azure-token",
      motivo: "Pegá el token de Azure",
      organizacion: "lminervino18",
      proyecto: "segui",
      buildPipeline: 2,
      signPipeline: 1,
    });
    const messageId = chats.session(sessionId).post("assistant", "Pegá el token de Azure", now, { secret: "azure-token", ...(meta ? { secretMeta: meta } : {}) });

    expect(service.view(sessionId).messages).toEqual([
      expect.objectContaining({ id: messageId, role: "assistant", text: "Pegá el token de Azure", secret: "azure-token" }),
    ]);
    expect(service.view(sessionId).messages[0]?.options).toBeUndefined();
    expect(chats.session(sessionId).postNotice("Otro aviso", now)).toBe(false);

    const saved: { value?: string; meta?: unknown } = {};
    const { app } = await server({
      pending: (sid, mid) => service.secretRequest(sid, mid),
      apply: {
        "azure-token": async (value, slotMeta) => {
          saved.value = value;
          saved.meta = slotMeta;
          return "ok";
        },
        "vercel-token": async () => "ok",
        "vultr-key": async () => "ok",
        "cloudflare-token": async () => "ok",
      },
      answer: (sid, mid, text) => void service.request(text, undefined, sid, mid),
    });

    const first = await app.inject({ method: "POST", url: "/api/build/secret", payload: { sessionId, messageId, value: "pat-super-secret-value-999" } });
    expect(first.statusCode).toBe(200);
    expect(saved).toEqual({
      value: "pat-super-secret-value-999",
      meta: { organization: "lminervino18", project: "segui", buildPipeline: 2, signPipeline: 1 },
    });
    expect(JSON.stringify(service.view(sessionId))).not.toContain("pat-super-secret-value-999");

    const replay = await app.inject({ method: "POST", url: "/api/build/secret", payload: { sessionId, messageId, value: "pat-super-secret-value-999" } });
    expect(replay.statusCode).toBe(409);
  });
});
