import { expect, it } from "vitest";
import type { ModelRuntime } from "@jarvis/contracts";
import { openMigratedDatabase } from "../db/database.js";
import { allTools } from "../tools/index.js";
import { ConversationStore } from "./conversation-store.js";
import { ConversationHub } from "./hub.js";
import { ConversationOrchestrator } from "./orchestrator.js";
import { PendingTurnStore } from "./pending-turn-store.js";
import { PendingTurnRecovery } from "./pending-turn-recovery.js";
import { TurnToolRegistry } from "./turn-tool-registry.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 };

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
    await orchestrator.startTurn({ conversationId: conversation.id, turnId, text: "@jarvis respondeme", inputMode: "text", replyMode: "text", inputEndedAt: performance.now(), skipConfirmations: true, delivery: { kind: "whatsapp", chatJid: "123@s.whatsapp.net" } });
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
    pending.enqueue({ id: turnId, conversationId: conversation.id, text: "Recordame esto", inputMode: "voice", replyMode: "voice", attachments: [], skipConfirmations: false, delivery: { kind: "whatsapp", chatJid: "123@s.whatsapp.net" } }, 60_000, "quota_exceeded", now());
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
