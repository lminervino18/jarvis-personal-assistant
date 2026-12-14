import { deliveryOf } from "../integrations/whatsapp/watcher.js";
import type { ConversationStore } from "./conversation-store.js";
import type { ConversationHub } from "./hub.js";
import type { ConversationOrchestrator } from "./orchestrator.js";
import type { PendingTurnStore } from "./pending-turn-store.js";

export interface PendingTurnRecoveryDeps {
  pending: PendingTurnStore;
  store: ConversationStore;
  hub: ConversationHub;
  orchestrator: ConversationOrchestrator;
  sendWhatsApp(id: string, jid: string, text: string): void;
  log: { warn(data: object, message?: string): void; error(data: object, message?: string): void };
  now?: () => Date;
}

/** Retries provider-exhausted turns without changing their idempotency key or losing delivery. */
export class PendingTurnRecovery {
  private running = false;
  constructor(private readonly deps: PendingTurnRecoveryDeps) {}

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const { pending, store, hub, orchestrator } = this.deps;
    try {
      for (const expired of pending.reconcile(this.deps.now?.())) {
        const notice = "No pude retomar tu pedido antes de que venciera. Lo conservé para revisión, pero no ejecutaré instrucciones que podrían estar desactualizadas.";
        if (expired.delivery) {
          try { this.deps.sendWhatsApp(`ai-expired-${expired.id}`, expired.delivery.chatJid, notice); }
          catch (error) {
            // One broken delivery channel must not hide the expiry from web/voice
            // or prevent unrelated queued turns from being recovered.
            this.deps.log.error({ turnId: expired.id, err: error instanceof Error ? error.message : "unknown" }, "pending AI expiry WhatsApp delivery failed");
          }
        }
        const item = store.appendMessage({ conversationId: expired.conversationId, turnId: null, role: "system", content: notice });
        hub.emit(expired.conversationId, { type: "history", conversationId: expired.conversationId, items: [item], hasMore: false });
        if (expired.inputMode === "voice") hub.announce(expired.conversationId, notice);
      }
      for (let count = 0; count < 2; count++) {
        const request = pending.claimDue(this.deps.now?.());
        if (!request) return;
        const statusBefore = store.getTurn(request.id)?.status;
        if (orchestrator.activeTurn(request.conversationId) && statusBefore !== "completed") { pending.defer(request.id, 30_000, this.deps.now?.()); continue; }
        try {
          if (statusBefore !== "completed") await orchestrator.startTurn({ conversationId: request.conversationId, turnId: request.id, text: request.text, inputMode: request.inputMode, replyMode: "text", inputEndedAt: performance.now(), attachments: request.attachments, skipConfirmations: request.skipConfirmations, retryPending: true, ...(request.delivery ? { delivery: request.delivery } : {}) });
          const status = store.getTurn(request.id)?.status;
          if (status === "completed") {
            const answer = store.turnMessages(request.id).filter((item) => item.role === "assistant" && !item.interrupted).at(-1)?.text.trim();
            const delivered = answer ? deliveryOf(answer).text : "";
            if (request.delivery && delivered) this.deps.sendWhatsApp(`ai-recovery-${request.id}`, request.delivery.chatJid, delivered);
            if (request.inputMode === "voice" && answer) hub.announce(request.conversationId, answer);
            pending.finish(request.id);
          } else if (pending.status(request.id) === "running") pending.block(request.id, `retry ended ${status ?? "without status"}`);
        } catch (error) {
          // The model finished, but a channel delivery can fail independently.
          // Re-enqueue the already completed answer under the same stable outbox id;
          // never rerun the model or its tools merely to deliver it.
          if (store.getTurn(request.id)?.status === "completed") pending.defer(request.id, 30_000, this.deps.now?.());
          else pending.block(request.id, "retry crashed; manual reconciliation needed");
          this.deps.log.error({ turnId: request.id, err: error instanceof Error ? error.message : "unknown" }, "pending AI turn recovery failed");
        }
      }
    } finally { this.running = false; }
  }
}
