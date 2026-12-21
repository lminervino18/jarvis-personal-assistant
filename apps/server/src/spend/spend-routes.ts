import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { SERVICES, groqCostUsd, type SpendService, type SpendStore } from "./spend-store.js";

const PLAN_CACHE_MS = 5 * 60_000;

/** What ElevenLabs says about its own subscription; undefined when it cannot be read. */
export interface ElevenLabsPlan {
  tier?: string;
  status?: string;
  charactersUsed?: number;
  characterLimit?: number;
  resetsAt?: string;
  nextInvoiceUsd?: number;
  nextPaymentAt?: string;
}

const Subscription = z.object({
  tier: z.string().optional(),
  status: z.string().optional(),
  character_count: z.number().optional(),
  character_limit: z.number().optional(),
  next_character_count_reset_unix: z.number().optional(),
  next_invoice: z.object({ amount_due_cents: z.number().optional(), next_payment_attempt_unix: z.number().optional() }).nullish(),
});

/** Reads the subscription with the server's own key; the key never leaves this call. */
export async function readElevenLabsPlan(apiKey: string, request: typeof fetch = fetch): Promise<ElevenLabsPlan | undefined> {
  try {
    const response = await request("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": apiKey }, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return undefined;
    const plan = Subscription.safeParse(await response.json());
    if (!plan.success) return undefined;
    const { data } = plan;
    const cents = data.next_invoice?.amount_due_cents;
    const attempt = data.next_invoice?.next_payment_attempt_unix;
    return {
      ...(data.tier ? { tier: data.tier } : {}),
      ...(data.status ? { status: data.status } : {}),
      ...(data.character_count !== undefined ? { charactersUsed: data.character_count } : {}),
      ...(data.character_limit !== undefined ? { characterLimit: data.character_limit } : {}),
      ...(data.next_character_count_reset_unix ? { resetsAt: new Date(data.next_character_count_reset_unix * 1000).toISOString() } : {}),
      ...(cents !== undefined ? { nextInvoiceUsd: cents / 100 } : {}),
      ...(attempt ? { nextPaymentAt: new Date(attempt * 1000).toISOString() } : {}),
    };
  } catch {
    return undefined;
  }
}

export interface SpendItem {
  service: SpendService;
  name: string;
  /** What the month costs, when known. */
  amountUsd?: number;
  /** Whether the amount is measured (Groq's audio) or typed by the owner. */
  measured: boolean;
  paidAt?: string;
  detail: string[];
  /** Something is wrong on the provider's side, such as a payment it could not collect. */
  warning?: string;
}

export interface SpendView {
  month: string;
  items: SpendItem[];
  totalUsd: number;
  paidUsd: number;
  missingUsd: number;
  /** Services whose amount is not known yet, so the total leaves them out. */
  withoutAmount: SpendService[];
}

export interface SpendDeps {
  store: SpendStore;
  monthKey: () => string;
  elevenLabsPlan?: () => Promise<ElevenLabsPlan | undefined>;
  groqModel?: string;
}

const NAMES: Record<SpendService, string> = { server: "Servidor", elevenlabs: "ElevenLabs (voz)", groq: "Groq (transcripción)" };
const PAST_DUE = new Set(["past_due", "unpaid", "incomplete", "canceled"]);

function minutes(seconds: number): string {
  return `${Math.round(seconds / 60)} min`;
}

async function build(deps: SpendDeps, plan: ElevenLabsPlan | undefined): Promise<SpendView> {
  const key = deps.monthKey();
  const month = deps.store.month(key);
  const groqUsd = groqCostUsd(month.groqSeconds, deps.groqModel);
  const items: SpendItem[] = SERVICES.map((service): SpendItem => {
    const paidAt = month.paid[service];
    const base = { service, name: NAMES[service], ...(paidAt ? { paidAt } : {}) };
    if (service === "groq") {
      return { ...base, measured: true, amountUsd: Math.round(groqUsd * 100) / 100, detail: [`${minutes(month.groqSeconds)} de audio este mes · ${month.groqRequests} pedidos`] };
    }
    const typed = deps.store.amount(service);
    if (service === "server") return { ...base, measured: false, ...(typed !== undefined ? { amountUsd: typed } : {}), detail: [] };
    const amountUsd = typed ?? plan?.nextInvoiceUsd;
    const detail = [
      plan?.tier ? `Plan ${plan.tier}` : "",
      plan?.charactersUsed !== undefined && plan.characterLimit ? `${plan.charactersUsed.toLocaleString("es-AR")} de ${plan.characterLimit.toLocaleString("es-AR")} caracteres` : "",
    ].filter(Boolean);
    const warning = plan?.status && PAST_DUE.has(plan.status) ? `ElevenLabs dice que la suscripción está «${plan.status}»: revisá el pago.` : undefined;
    return { ...base, measured: false, ...(amountUsd !== undefined ? { amountUsd } : {}), detail, ...(warning ? { warning } : {}) };
  });
  const sum = (list: SpendItem[]) => Math.round(list.reduce((total, item) => total + (item.amountUsd ?? 0), 0) * 100) / 100;
  return {
    month: key,
    items,
    totalUsd: sum(items),
    paidUsd: sum(items.filter((item) => item.paidAt)),
    missingUsd: sum(items.filter((item) => !item.paidAt)),
    withoutAmount: items.filter((item) => item.amountUsd === undefined).map((item) => item.service),
  };
}

const Paid = z.object({ paid: z.boolean() });
const Amount = z.object({ amountUsd: z.number().nonnegative().max(100_000).nullable() });
const Service = z.object({ service: z.enum(SERVICES) });

/** Configuración's «Gastos»: only the server, ElevenLabs and Groq count, with the month paid or still to pay. */
export function registerSpendRoutes(app: FastifyInstance, helpers: RouteHelpers, deps: SpendDeps, now: () => number = Date.now): void {
  let cached: { at: number; plan: ElevenLabsPlan | undefined } | undefined;
  const plan = async () => {
    if (!deps.elevenLabsPlan) return undefined;
    if (!cached || now() - cached.at > PLAN_CACHE_MS) cached = { at: now(), plan: await deps.elevenLabsPlan() };
    return cached.plan;
  };

  app.get("/api/spend", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return build(deps, await plan());
  });

  app.post("/api/spend/:service/paid", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const service = Service.safeParse(request.params);
    const body = Paid.safeParse(request.body);
    if (!service.success || !body.success) return reply.code(400).send({ error: "invalid" });
    deps.store.setPaid(service.data.service, body.data.paid);
    return build(deps, await plan());
  });

  app.post("/api/spend/:service/amount", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const service = Service.safeParse(request.params);
    const body = Amount.safeParse(request.body);
    if (!service.success || !body.success || service.data.service === "groq") return reply.code(400).send({ error: "invalid" });
    deps.store.setAmount(service.data.service, body.data.amountUsd);
    return build(deps, await plan());
  });
}
