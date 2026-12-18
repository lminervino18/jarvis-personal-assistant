import { expect, it } from "vitest";
import type { ModelRuntime } from "@jarvis/contracts";
import { migrate, migrations, openDatabase, openMigratedDatabase } from "../db/database.js";
import { allTools } from "../tools/index.js";
import { ConversationStore } from "./conversation-store.js";
import { ConversationHub } from "./hub.js";
import { ConversationOrchestrator } from "./orchestrator.js";
import { PendingTurnStore } from "./pending-turn-store.js";
import { PendingTurnRecovery } from "./pending-turn-recovery.js";
import { TurnToolRegistry } from "./turn-tool-registry.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 };

it("verifies legacy retries even when a prior retry cleared the turn flag", () => {
  const db = openDatabase(":memory:");
  try {
    migrate(db, migrations.filter(({ version }) => version < 46));
    const store = new ConversationStore(db);
    const conversationId = store.create().id;
    const id = crypto.randomUUID();
    store.startTurn({ id, conversationId, inputMode: "text", replyMode: "text" });
    expect(store.wasTainted(id)).toBe(false);
    db.prepare(`INSERT INTO pending_ai_turns
      (id, conversation_id, text, input_mode, reply_mode, created_at, next_attempt_at, expires_at, status, attempts)
      VALUES (?, ?, 'descarga https://example.test/video', 'text', 'text', '2026', '2026', '2030', 'queued', 1)`).run(id, conversationId);
    migrate(db);
    expect(new PendingTurnStore(db).claimDue(new Date("2027-01-01"))).toMatchObject({ id, thirdParty: true, attachments: [] });
  } finally { db.close(); }
});

it("checks the same shared link against only the owner's note after a quota retry", async () => {
  const db = openMigratedDatabase(":memory:");
  try {
    let time = Date.now();
    const now = () => new Date(time);
    const store = new ConversationStore(db);
    const hub = new ConversationHub();
    const pending = new PendingTurnStore(db);
    const registry = new TurnToolRegistry();
    const turnId = crypto.randomUUID();
    const url = "https://youtu.be/aqz-KE-bpKQ";
    const authenticatedText = "Te comparto esto.\ndescarga";
    const prompts: string[] = [];
    let calls = 0;
    const runtime: ModelRuntime = {
      name: "fixture",
      async complete(input) { prompts.push(input.prompt); return "DENEGAR"; },
      async *runTurn() {
        if (++calls === 1) { yield { type: "error", code: "quota_exceeded", message: "quota" }; return; }
        const security = registry.require(turnId).security;
        if (security.tainted) await security.authorizeWrite?.("transfer_from_link", { resolved: { url } });
        yield { type: "result", sessionId: "recovered", text: "listo", durationMs: 1, numTurns: 1, usage };
      },
    };
    const orchestrator = new ConversationOrchestrator({ store, hub, runtime, toolRegistry: registry, pendingTurns: pending,
      services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [] },
      tools: allTools, builtinTools: [], ownerName: "Lorenzo", sessionMaxTurns: 40, now, log: silent });
    await orchestrator.startTurn({ conversationId: store.create().id, turnId, text: authenticatedText + "\n" + url,
      authenticatedText, thirdParty: true, phoneShareText: url, inputMode: "text", replyMode: "text", inputEndedAt: performance.now() });
    expect(db.prepare("SELECT attachments_json FROM pending_ai_turns WHERE id = ?").get(turnId)).toEqual({ attachments_json: "[]" });
    time += 61_000;
    await new PendingTurnRecovery({ pending, store, hub, orchestrator, sendWhatsApp: () => {}, log: silent, now }).runOnce();
    expect(prompts.map((prompt) => JSON.parse(prompt))).toContainEqual(expect.objectContaining({ current: authenticatedText, phoneShareMatch: true }));
  } finally { db.close(); }
});

it("recovers a WhatsApp request and enqueues exactly one outbound answer", async () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const clock = { time: Date.now() };
    const now = () => new Date(clock.time);
    const store = new ConversationStore(db);
    const hub = new ConversationHub();
    const pending = new PendingTurnStore(db);
    const conversation = store.create();
    const turnId = crypto.randomUUID();
    let calls = 0;
    const runtime: ModelRuntime = { name: "fixture", async *runTurn() {
      if (++calls === 1) { yield { type: "error", code: "quota_exceeded", message: "quota" }; return; }
      yield { type: "text_delta", text: "[texto] Respuesta recuperada" };
      yield { type: "result", sessionId: "new-session", text: "[texto] Respuesta recuperada", durationMs: 1, numTurns: 1, usage };
    } };
    const orchestrator = new ConversationOrchestrator({ store, hub, runtime, toolRegistry: new TurnToolRegistry(), pendingTurns: pending, services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [] }, tools: allTools, builtinTools: [], ownerName: "Lorenzo", sessionMaxTurns: 40, now, log: silent });
    await orchestrator.startTurn({ conversationId: conversation.id, turnId, text: "@jarvis respondeme", inputMode: "text", replyMode: "text", inputEndedAt: performance.now(), delivery: { kind: "whatsapp", chatJid: "123@s.whatsapp.net" } });
    expect(pending.status(turnId)).toBe("queued");
    const sent: { id: string; jid: string; text: string }[] = [];
    const recovery = new PendingTurnRecovery({ pending, store, hub, orchestrator, sendWhatsApp: (id, jid, text) => sent.push({ id, jid, text }), log: silent, now });
    clock.time += 61_000;
    await recovery.runOnce();
    expect(calls).toBe(2);
    expect(sent).toEqual([{ id: `ai-recovery-${turnId}`, jid: "123@s.whatsapp.net", text: "Respuesta recuperada" }]);
    expect(pending.status(turnId)).toBeUndefined();
    await recovery.runOnce();
    expect(sent).toHaveLength(1);
  } finally { db.close(); }
});

it("announces a recovered voice request without reusing a dead audio stream", async () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const clock = { time: Date.now() };
    const now = () => new Date(clock.time);
    const store = new ConversationStore(db);
    const hub = new ConversationHub();
    const pending = new PendingTurnStore(db);
    const conversation = store.create();
    const announcements: string[] = [];
    hub.subscribe(conversation.id, { send: () => {}, announce: (text) => announcements.push(text) });
    let calls = 0;
    const runtime: ModelRuntime = { name: "fixture", async *runTurn() {
      if (++calls === 1) { yield { type: "error", code: "quota_exceeded", message: "quota" }; return; }
      yield { type: "text_delta", text: "Te escuché; ya está resuelto." };
      yield { type: "result", sessionId: "voice-recovered", text: "Te escuché; ya está resuelto.", durationMs: 1, numTurns: 1, usage };
    } };
    const orchestrator = new ConversationOrchestrator({ store, hub, runtime, toolRegistry: new TurnToolRegistry(), pendingTurns: pending, services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [] }, tools: allTools, builtinTools: [], ownerName: "Lorenzo", sessionMaxTurns: 40, now, log: silent });
    const turnId = crypto.randomUUID();
    await orchestrator.startTurn({ conversationId: conversation.id, turnId, text: "¿me escuchás?", inputMode: "voice", replyMode: "voice", inputEndedAt: performance.now() });
    const recovery = new PendingTurnRecovery({ pending, store, hub, orchestrator, sendWhatsApp: () => {}, log: silent, now });
    clock.time += 61_000;
    await recovery.runOnce();
    expect(announcements).toEqual(["Te escuché; ya está resuelto."]);
    expect(pending.status(turnId)).toBeUndefined();
  } finally { db.close(); }
});

it("retries only WhatsApp delivery after the model already completed", async () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const clock = { time: Date.now() };
    const now = () => new Date(clock.time);
    const store = new ConversationStore(db);
    const hub = new ConversationHub();
    const pending = new PendingTurnStore(db);
    const conversation = store.create();
    const turnId = crypto.randomUUID();
    let calls = 0;
    const runtime: ModelRuntime = { name: "fixture", async *runTurn() {
      if (++calls === 1) { yield { type: "error", code: "quota_exceeded", message: "quota" }; return; }
      yield { type: "text_delta", text: "Listo" };
      yield { type: "result", sessionId: "recovered", text: "Listo", durationMs: 1, numTurns: 1, usage };
    } };
    const orchestrator = new ConversationOrchestrator({ store, hub, runtime, toolRegistry: new TurnToolRegistry(), pendingTurns: pending, services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [] }, tools: allTools, builtinTools: [], ownerName: "Lorenzo", sessionMaxTurns: 40, now, log: silent });
    await orchestrator.startTurn({ conversationId: conversation.id, turnId, text: "Respondé", inputMode: "text", replyMode: "text", inputEndedAt: performance.now(), delivery: { kind: "whatsapp", chatJid: "123@s.whatsapp.net" } });
    let deliveries = 0;
    const recovery = new PendingTurnRecovery({ pending, store, hub, orchestrator, sendWhatsApp: () => { if (++deliveries === 1) throw new Error("outbox temporarily unavailable"); }, log: silent, now });
    clock.time += 61_000;
    await recovery.runOnce();
    expect(store.getTurn(turnId)?.status).toBe("completed");
    expect(pending.status(turnId)).toBe("queued");
    clock.time += 31_000;
    await recovery.runOnce();
    expect(calls).toBe(2);
    expect(deliveries).toBe(2);
    expect(pending.status(turnId)).toBeUndefined();
  } finally { db.close(); }
});

it("still announces an expired request when WhatsApp delivery fails", async () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const clock = { time: Date.now() };
    const now = () => new Date(clock.time);
    const store = new ConversationStore(db);
    const hub = new ConversationHub();
    const pending = new PendingTurnStore(db);
    const conversation = store.create();
    const announced: string[] = [];
    hub.subscribe(conversation.id, { send: () => {}, announce: (text) => announced.push(text) });
    const turnId = crypto.randomUUID();
    pending.enqueue({ id: turnId, conversationId: conversation.id, text: "Recordame esto", inputMode: "voice", replyMode: "voice", attachments: [], delivery: { kind: "whatsapp", chatJid: "123@s.whatsapp.net" } }, 60_000, "quota_exceeded", now());
    const orchestrator = { activeTurn: () => undefined } as unknown as ConversationOrchestrator;
    const errors: object[] = [];
    const recovery = new PendingTurnRecovery({ pending, store, hub, orchestrator, sendWhatsApp: () => { throw new Error("outbox down"); }, log: { ...silent, error: (data) => errors.push(data) }, now });
    clock.time += 7 * 60 * 60_000;
    await recovery.runOnce();
    expect(pending.status(turnId)).toBe("blocked");
    expect(announced).toHaveLength(1);
    expect(store.history(conversation.id, 10).items.some((item) => item.role === "system" && item.text.includes("venciera"))).toBe(true);
    expect(errors).toHaveLength(1);
  } finally { db.close(); }
});

function restartedServer(answer = "En Tokio son las 3 de la mañana.") {
  const db = openMigratedDatabase(":memory:");
  const clock = { time: Date.now() };
  const now = () => new Date(clock.time);
  const store = new ConversationStore(db);
  const hub = new ConversationHub();
  const pending = new PendingTurnStore(db);
  const prompts: string[] = [];
  const runtime: ModelRuntime = { name: "fixture", async *runTurn(input) {
    prompts.push(input.text);
    yield { type: "text_delta", text: answer };
    yield { type: "result", sessionId: "after-restart", text: answer, durationMs: 1, numTurns: 1, usage };
  } };
  const orchestrator = new ConversationOrchestrator({ store, hub, runtime, toolRegistry: new TurnToolRegistry(), pendingTurns: pending, services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [] }, tools: allTools, builtinTools: [], ownerName: "Lorenzo", sessionMaxTurns: 40, now, log: silent });
  const recovery = new PendingTurnRecovery({ pending, store, hub, orchestrator, sendWhatsApp: () => {}, log: silent, now });
  const cutTurn = (conversationId: string, text: string, startedAt: Date) => {
    const id = crypto.randomUUID();
    store.startTurn({ id, conversationId, inputMode: "text", replyMode: "text" });
    db.prepare("UPDATE turns SET started_at = ? WHERE id = ?").run(startedAt.toISOString(), id);
    store.appendMessage({ conversationId, turnId: id, role: "user", content: text, ownerAuthenticated: true });
    return id;
  };
  const systemNotes = (conversationId: string) => (db.prepare("SELECT content FROM messages WHERE conversation_id = ? AND role = 'system'").pluck().all(conversationId) as string[]);
  return { db, clock, now, store, pending, prompts, recovery, cutTurn, systemNotes };
}

it("does not replay a shared note without the original link after a restart", async () => {
  const { db, clock, now, store, pending, prompts, recovery, systemNotes } = restartedServer();
  try {
    const conversationId = store.create().id;
    const id = crypto.randomUUID();
    store.startTurn({ id, conversationId, inputMode: "text", replyMode: "text", thirdParty: true });
    store.appendMessage({ conversationId, turnId: id, role: "user", content: "Te comparto esto.\ndescarga", ownerAuthenticated: true });
    clock.time += 30_000;
    recovery.resumeInterrupted(now());
    expect(store.wasTainted(id)).toBe(true);
    expect(store.getTurn(id)?.status).toBe("failed");
    expect(pending.status(id)).toBeUndefined();
    expect(systemNotes(conversationId)).toHaveLength(1);
    clock.time += 11_000;
    await recovery.runOnce();
    expect(prompts).toEqual([]);
  } finally { db.close(); }
});

it("answers again the owner's last message a restart cut, without writing it twice", async () => {
  const { db, clock, now, store, pending, prompts, recovery, cutTurn, systemNotes } = restartedServer();
  try {
    const conversation = store.create();
    const turnId = cutTurn(conversation.id, "¿Qué hora es en Tokio?", new Date(clock.time - 60_000));
    recovery.resumeInterrupted(now());
    expect(pending.status(turnId)).toBe("queued");
    clock.time += 11_000;
    await recovery.runOnce();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("¿Qué hora es en Tokio?");
    expect(store.getTurn(turnId)?.status).toBe("completed");
    expect(store.turnMessages(turnId).map((item) => item.role)).toEqual(["user", "assistant"]);
    expect(pending.status(turnId)).toBeUndefined();
    expect(systemNotes(conversation.id)).toEqual([]);
  } finally { db.close(); }
});

it("closes a cut turn that left an action half done and asks the owner to check it", async () => {
  const { db, clock, now, store, pending, prompts, recovery, cutTurn, systemNotes } = restartedServer();
  try {
    const conversation = store.create();
    const turnId = cutTurn(conversation.id, "Poneme una alarma a las 7", new Date(clock.time - 5_000));
    db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(`${turnId}:alarm`, "phone_alarm_set", turnId, JSON.stringify({ inProgress: true }), now().toISOString());
    recovery.resumeInterrupted(now());
    clock.time += 60_000;
    await recovery.runOnce();
    expect(prompts).toEqual([]);
    expect(pending.status(turnId)).toBeUndefined();
    expect(db.prepare("SELECT status, error_code, ended_at IS NOT NULL AS ended FROM turns WHERE id = ?").get(turnId)).toEqual({ status: "failed", error_code: "interrupted", ended: 1 });
    expect(systemNotes(conversation.id)).toEqual([expect.stringContaining("fijate si quedó hecho")]);
  } finally { db.close(); }
});

it("closes old and superseded cut turns instead of answering them late", async () => {
  const { db, clock, now, store, pending, prompts, recovery, cutTurn, systemNotes } = restartedServer();
  try {
    const old = store.create();
    const oldTurn = cutTurn(old.id, "¿Llueve mañana?", new Date(clock.time - 20 * 60_000));
    const busy = store.create();
    const superseded = cutTurn(busy.id, "Contame un chiste", new Date(clock.time - 90_000));
    const answered = cutTurn(busy.id, "Mejor no, decime la hora", new Date(clock.time - 60_000));
    store.finishTurn(answered, { status: "completed", tainted: false, usedTools: false }, {});
    recovery.resumeInterrupted(now());
    clock.time += 60_000;
    await recovery.runOnce();
    expect(prompts).toEqual([]);
    for (const id of [oldTurn, superseded]) {
      expect(store.getTurn(id)?.status).toBe("failed");
      expect(pending.status(id)).toBeUndefined();
    }
    expect(systemNotes(old.id)).toEqual([expect.stringContaining("mandámelo de nuevo")]);
    expect(systemNotes(busy.id)).toEqual([]);
  } finally { db.close(); }
});
