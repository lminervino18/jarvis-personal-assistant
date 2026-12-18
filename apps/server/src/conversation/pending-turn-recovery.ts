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

const RESUME_WINDOW_MS = 15 * 60_000;
const UNCERTAIN_NOTICE = "Un reinicio del servidor cortó tu pedido mientras lo estaba haciendo. No lo repito solo para no hacerlo dos veces: fijate si quedó hecho y, si no, pedímelo de nuevo.";
const STALE_NOTICE = "Un reinicio del servidor cortó tu pedido y no lo retomé solo. Si todavía lo necesitás, mandámelo de nuevo.";

/** Retries provider-exhausted turns without changing their idempotency key or losing delivery. */
export class PendingTurnRecovery {
  private running = false;
  constructor(private readonly deps: PendingTurnRecoveryDeps) {}

  /**
   * Run once at startup, before this process starts any turn. The owner's latest turn in a chat, cut by a
   * restart less than 15 minutes ago, with no third-party context, attachment or action left half done, goes back to the
   * retry queue under its own id. Any other cut turn is closed; the owner is told when it was their last
   * message, so they can check a half-done action or send it again.
   */
  resumeInterrupted(now = new Date()): void {
    const { pending, store, hub } = this.deps;
    for (const turn of store.interruptedTurns(now)) {
      const uncertain = pending.hasUncertainEffect(turn.id);
      const fresh = now.getTime() - Date.parse(turn.startedAt) <= RESUME_WINDOW_MS;
      if (turn.ownerText !== undefined && turn.latest && fresh && !uncertain && !turn.tainted && !turn.attachments && turn.channel !== "whatsapp") {
        pending.enqueue({ id: turn.id, conversationId: turn.conversationId, text: turn.ownerText, inputMode: turn.inputMode, replyMode: turn.replyMode, attachments: [] }, 0, "interrupted by a restart", now);
        this.deps.log.warn({ turnId: turn.id }, "resuming a turn a restart cut");
        continue;
      }
      store.finishTurn(turn.id, { status: "failed", errorCode: "interrupted", tainted: turn.tainted, usedTools: uncertain }, {});
      this.deps.log.warn({ turnId: turn.id, uncertain, fresh, latest: turn.latest }, "closed a turn a restart cut");
      if (turn.ownerText === undefined || !turn.latest) continue;
      const item = store.appendMessage({ conversationId: turn.conversationId, turnId: null, role: "system", content: uncertain ? UNCERTAIN_NOTICE : STALE_NOTICE });
      hub.emit(turn.conversationId, { type: "history", conversationId: turn.conversationId, items: [item], hasMore: false });
    }
  }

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
          if (statusBefore !== "completed") await orchestrator.startTurn({ conversationId: request.conversationId, turnId: request.id, text: request.text, inputMode: request.inputMode, replyMode: "text", inputEndedAt: performance.now(), attachments: request.attachments, retryPending: true,
            thirdParty: request.thirdParty || store.wasTainted(request.id), phoneShareText: request.phoneShareText, ...(request.delivery ? { delivery: request.delivery } : {}) });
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
