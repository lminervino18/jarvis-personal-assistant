import type { Card, HistoryItem } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { emptyThread, reduceThread, threadView, type ThreadEvent, type ThreadState } from "./thread.js";

const CONVERSATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-10-24T15:00:00.000Z";

function server<T extends ThreadEvent["type"]>(type: T, fields: object): Extract<ThreadEvent, { type: T }> {
  return { seq: 1, type, ...fields } as unknown as Extract<ThreadEvent, { type: T }>;
}

function apply(state: ThreadState, ...events: ThreadEvent[]): ThreadState {
  return events.reduce((acc, event) => reduceThread(acc, event, NOW), state);
}

function item(id: string, role: HistoryItem["role"], text: string, at: string, turnId: string | null = null, cards: Card[] = []): HistoryItem {
  return { id, turnId, role, text, at, interrupted: false, cards };
}

const readyEvent = (conversationId = CONVERSATION) =>
  server("ready", { conversationId, protocol: 1, owner: { displayName: "x" }, capabilities: {} });
const historyEvent = (items: HistoryItem[], hasMore = false, conversationId = CONVERSATION) =>
  server("history", { conversationId, items, hasMore });

const youtube = (title: string, autoplay = false): Card => ({
  kind: "youtube",
  requestId: "req-1",
  videoId: "dQw4w9WgXcQ",
  title,
  url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  autoplay,
});


function attached(items: HistoryItem[] = []): ThreadState {
  return apply(emptyThread(), readyEvent(), historyEvent(items));
}

describe("thread history", () => {
  it("loads the first page after ready", () => {
    const state = attached([item("m1", "user", "hola", "2026-10-24T14:00:00.000Z", T1), item("m2", "assistant", "buenas", "2026-10-24T14:00:01.000Z", T1)]);
    expect(state.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(state.awaitingInitial).toBe(false);
  });

  it("ignores history for another conversation", () => {
    const state = apply(attached(), historyEvent([item("x", "user", "?", NOW)], false, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"));
    expect(state.messages).toEqual([]);
  });

  it("resets the thread when the conversation changes", () => {
    const state = apply(attached([item("m1", "user", "hola", NOW, T1)]), readyEvent("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"));
    expect(state.messages).toEqual([]);
    expect(state.conversationId).toBe("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  });

  it("prepends an older page without duplicating known messages", () => {
    const base = attached([item("m3", "user", "tres", "2026-10-24T14:00:03.000Z", T2)]);
    const state = apply(
      base,
      { type: "local.older" },
      historyEvent([item("m1", "user", "uno", "2026-10-24T14:00:01.000Z"), item("m2", "assistant", "dos", "2026-10-24T14:00:02.000Z")], true),
    );
    expect(state.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(state.hasMore).toBe(true);
    expect(state.loadingOlder).toBe(false);
  });

  it("keeps older pages, unsent user messages and a streaming reply across a reconnect", () => {
    let state = attached([item("m2", "user", "dos", "2026-10-24T14:00:02.000Z", T1)]);
    state = apply(
      state,
      { type: "local.older" },
      historyEvent([item("m1", "user", "uno", "2026-10-24T14:00:01.000Z")], false),
      { type: "local.user", turnId: T2, text: "mensaje pendiente" },
      readyEvent(),
      historyEvent([item("m2", "user", "dos", "2026-10-24T14:00:02.000Z", T1)], true),
    );
    expect(state.messages.map((m) => m.id)).toEqual(["m1", "m2", `local:user:${T2}`]);
    expect(state.messages[2]?.unsent).toBe(true);
  });

  it("replaces a local user message by the server's copy of the same turn", () => {
    const state = apply(
      attached(),
      { type: "local.user", turnId: T1, text: "hola" },
      readyEvent(),
      historyEvent([item("m1", "user", "hola", NOW, T1)]),
    );
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({ id: "m1", local: false, unsent: false });
  });
});

describe("live system messages", () => {
  const fired = item("sys1", "system", "Recordatorio: llamar al médico", "2026-10-24T15:30:00.000Z");

  it("merges a single-item history by id without replacing the thread", () => {
    const base = attached([item("m1", "user", "hola", "2026-10-24T14:00:00.000Z", T1), item("m2", "assistant", "buenas", "2026-10-24T14:00:01.000Z", T1)]);
    const state = apply(base, historyEvent([fired]));
    expect(state.messages.map((m) => m.id)).toEqual(["m1", "m2", "sys1"]);
    expect(state.awaitingInitial).toBe(false);
    expect(apply(state, historyEvent([fired])).messages).toHaveLength(3);
  });

  it("does not take a live item for an older page while older messages are loading", () => {
    const base = attached([item("m5", "user", "cinco", "2026-10-24T14:00:05.000Z", T1)]);
    const state = apply(base, { type: "local.older" }, historyEvent([fired]));
    expect(state.messages.map((m) => m.id)).toEqual(["m5", "sys1"]);
    expect(state.loadingOlder).toBe(true);
    const older = apply(state, historyEvent([item("m1", "user", "uno", "2026-10-24T14:00:01.000Z")], true));
    expect(older.messages.map((m) => m.id)).toEqual(["m1", "m5", "sys1"]);
    expect(older.loadingOlder).toBe(false);
  });

  it("keeps the more-history flag untouched by live items", () => {
    const base = apply(emptyThread(), readyEvent(), historyEvent([item("m5", "user", "cinco", "2026-10-24T14:00:05.000Z", T1)], true));
    expect(apply(base, historyEvent([fired])).hasMore).toBe(true);
  });
});

describe("thread turns", () => {
  it("streams assistant text and settles it with the server's message", () => {
    let state = apply(attached(), { type: "local.user", turnId: T1, text: "hola" }, server("assistant.delta", { turnId: T1, text: "Buen" }), server("assistant.delta", { turnId: T1, text: "as" }));
    expect(state.messages.at(-1)).toMatchObject({ role: "assistant", text: "Buenas", streaming: true });
    state = apply(state, server("assistant.done", { turnId: T1, messageId: "m9", text: "Buenas tardes", interrupted: false }), server("turn.end", { turnId: T1, status: "completed" }));
    expect(state.messages.map((m) => m.id)).toEqual([`local:user:${T1}`, "m9"]);
    expect(state.messages.at(-1)).toMatchObject({ text: "Buenas tardes", streaming: false, local: false });
  });

  it("marks interrupted replies and stops streaming on turn end", () => {
    const state = apply(
      attached(),
      server("assistant.delta", { turnId: T1, text: "parcial" }),
      server("assistant.done", { turnId: T1, messageId: "m1", text: "parcial", interrupted: true }),
    );
    expect(state.messages[0]).toMatchObject({ interrupted: true, streaming: false });
    const cancelled = apply(attached(), server("assistant.delta", { turnId: T1, text: "x" }), server("turn.end", { turnId: T1, status: "cancelled" }));
    expect(cancelled.messages[0]?.streaming).toBe(false);
  });

  it("shows a voice transcript until the user message arrives", () => {
    let state = apply(attached(), server("transcript", { turnId: T1, text: "qué hora", final: false }));
    expect(state.transcript).toEqual({ turnId: T1, text: "qué hora", final: false });
    state = apply(state, server("transcript", { turnId: T1, text: "qué hora es", final: true }), historyEvent([item("m1", "user", "qué hora es", NOW, T1)]));
    expect(state.transcript).toBeNull();
    expect(apply(attached(), server("transcript", { turnId: T1, text: " ", final: true })).transcript).toBeNull();
  });

  it("shows turn errors in the thread as system messages", () => {
    const state = apply(attached(), server("error", { code: "stt_failed", message: "No pude transcribir", turnId: T1, retryable: true }));
    expect(state.messages[0]).toMatchObject({ role: "system", text: "No pude transcribir" });
    expect(apply(attached(), server("error", { code: "internal", message: "x", retryable: true })).messages).toHaveLength(0);
  });
});

describe("thread cards", () => {
  it("attaches cards to the turn's reply and replaces updated versions by identity", () => {
    let state = apply(attached(), server("card", { turnId: T1, card: youtube("Inicial") }));
    expect(state.messages[0]?.cards).toHaveLength(1);
    state = apply(state, server("card", { turnId: T1, card: youtube("Actualizado") }));
    expect(state.messages[0]?.cards).toHaveLength(1);
    expect(state.messages[0]?.cards[0]).toMatchObject({ kind: "youtube", title: "Actualizado" });
  });

  it("updates a card that already lives in an earlier message when the status update has no turn", () => {
    const state = apply(attached(), server("card", { turnId: T1, card: youtube("Inicial") }), server("assistant.done", { turnId: T1, messageId: "m1", text: "ok", interrupted: false }), server("card", { card: youtube("Actualizado") }));
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]?.cards[0]).toMatchObject({ title: "Actualizado" });
  });

  it("replaces an invoice preview with its newer state", () => {
    const invoice = (status: "previewed" | "authorized"): Card => ({
      kind: "invoice", draftId: "55555555-5555-4555-8555-555555555555", hash: "b".repeat(64), status, environment: "test", issuerTaxId: "20111111112", pointOfSale: 5,
      client: { name: "Socio Virtual LLC", address: "Miami" }, country: "ESTADOS UNIDOS", concept: "Desarrollo", date: "2026-12-18", paymentDate: "2026-12-18",
      paymentTerms: "Transferencia", language: "es", currency: "USD", exchangeRate: "1050.5", items: [{ description: "Desarrollo", quantity: "1", unitPrice: "10.00", amount: 1000 }], total: 1000, updatedAt: NOW,
    });
    const state = apply(attached(), server("card", { card: invoice("previewed") }), server("card", { card: invoice("authorized") }));
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]?.cards).toEqual([expect.objectContaining({ kind: "invoice", status: "authorized" })]);
  });

  it("creates a system message for a standalone card", () => {
    const state = apply(attached(), server("card", { card: { kind: "push_permission", reason: "Para avisarte" } }));
    expect(state.messages[0]).toMatchObject({ role: "system", text: "" });
    expect(state.messages[0]?.cards).toHaveLength(1);
  });

  it("updates a task card in place, shows it once with its latest state, and ignores updates for tasks not in the chat", () => {
    const task = (status: "ready" | "accepted", taskId = "33333333-3333-4333-8333-333333333333"): Card => ({
      kind: "task", taskId, ref: 3, title: "Transcribir audios", status, phase: null, paused: false, iteration: 1, costUsd: 0.4, budgetUsd: 5, build: true, updatedAt: NOW,
    });
    const first = item("m1", "assistant", "lista para revisar", NOW, T1, [task("ready")]);
    const second = item("m2", "system", "publicando", NOW, null, [task("accepted")]);
    const view = threadView(attached([first, second]).messages);
    expect(view[0]?.cards[0]).toMatchObject({ kind: "task", status: "accepted" });
    expect(view[1]?.cards).toEqual([]);

    const updated = apply(attached([first]), server("card", { card: task("accepted") }), server("card", { card: task("accepted", "44444444-4444-4444-8444-444444444444") }));
    expect(updated.messages).toHaveLength(1);
    expect(updated.messages[0]?.cards[0]).toMatchObject({ status: "accepted" });
  });

  it("shows a video once, at its newest mention, so the «listo» notice carries the card", () => {
    const video = (status: "queued" | "ready"): Card => ({
      kind: "video", videoId: "55555555-5555-4555-8555-555555555555", version: 1, title: "Asado", format: "vertical", status, progress: status === "ready" ? 1 : 0, files: {}, updatedAt: NOW,
    });
    const first = item("m1", "assistant", "lo armo", NOW, T1, [video("queued")]);
    const second = item("m2", "system", "Listo el video", NOW, null, [video("ready")]);
    const view = threadView(attached([first, second]).messages);
    expect(view[0]?.cards).toEqual([]);
    expect(view[1]?.cards).toEqual([video("ready")]);
  });

  it("keeps player cards in the place where they first appeared with the latest version", () => {
    const first = item("m1", "assistant", "mirá", NOW, T1, [youtube("Inicial")]);
    const second = item("m2", "assistant", "listo", NOW, T2, [youtube("Actualizado")]);
    const view = threadView(attached([first, second]).messages);
    expect(view[0]?.cards[0]).toMatchObject({ kind: "youtube", title: "Actualizado" });
    expect(view[1]?.cards).toEqual([]);
  });
});
