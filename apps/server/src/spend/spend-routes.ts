import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { ALL_SERVICES, groqCostUsd, monthKey, type AnyService, type SpendStore } from "./spend-store.js";
import { WATCHED_INFO, type WatchedReaders, type WatchedReading } from "./watched.js";
import { readVultr, type VultrBill, type SpendSecret, type VultrReading } from "./vultr.js";
import { readCloudflare, validAccountId, type CloudflareReading } from "./cloudflare.js";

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

/** paid: settled this month; unpaid: still to pay; later: it charges by itself at the end of the month. */
export type SpendStatus = "paid" | "unpaid" | "later" | "free";

export interface SpendItem {
  service: AnyService;
  /** Free or not paid by the owner today, shown to keep it in mind. */
  watched?: boolean;
  what?: string;
  payUrl?: string;
  name: string;
  /** What the month costs, when known. */
  amountUsd?: number;
  status: SpendStatus;
  paidAt?: string;
  /** Whether the amount and the payment come from the provider itself or were typed by the owner. */
  source: "provider" | "manual";
  detail: string[];
  /** Something is wrong on the provider's side, such as a payment it could not collect. */
  warning?: string;
  /** The provider can be linked with a key the owner pastes. */
  link?: { provider: "vultr" | "cloudflare"; linked: boolean };
}

export interface SpendView {
  month: string;
  items: SpendItem[];
  totalUsd: number;
  paidUsd: number;
  missingUsd: number;
  /** Services whose amount is not known yet, so the total leaves them out. */
  withoutAmount: AnyService[];
}

export interface SpendDeps {
  store: SpendStore;
  timezone: string;
  now?: () => Date;
  elevenLabsPlan?: () => Promise<ElevenLabsPlan | undefined>;
  vultrKey?: SpendSecret;
  cloudflareKey?: SpendSecret;
  cloudflare?: (credentials: { accountId: string; token: string }) => Promise<CloudflareReading>;
  vultr?: (key: string) => Promise<VultrReading>;
  groqModel?: string;
  watchers?: WatchedReaders;
}

const NAMES: Record<"server" | "elevenlabs" | "groq", string> = { server: "Servidor", elevenlabs: "Voz (ElevenLabs)", groq: "Transcripción (Groq)" };
const PAST_DUE = new Set(["past_due", "unpaid", "incomplete", "canceled"]);
const round = (value: number) => Math.round(value * 100) / 100;

function minutes(seconds: number): string {
  return `${Math.round(seconds / 60)} min`;
}

function dayMonth(iso: string, timezone: string): string {
  return new Date(iso).toLocaleDateString("es-AR", { day: "numeric", month: "numeric", timeZone: timezone });
}

interface Readings {
  plan: ElevenLabsPlan | undefined;
  vultr: VultrReading | undefined;
  watched: Partial<Record<AnyService, WatchedReading>>;
}

function serverItem(deps: SpendDeps, key: string, readings: Readings): SpendItem {
  const manualPaid = deps.store.month(key).paid.server;
  const typed = deps.store.amount("server");
  const link = deps.vultrKey ? { provider: "vultr" as const, linked: Boolean(deps.vultrKey.get()) } : undefined;
  const reading = readings.vultr;
  if (reading && "bill" in reading) {
    const bill: VultrBill = reading.bill;
    const amountUsd = typed ?? bill.monthlyUsd;
    const paidAt = bill.lastPaymentAt && monthKey(new Date(bill.lastPaymentAt), deps.timezone) === key ? bill.lastPaymentAt : manualPaid;
    return { service: "server", name: NAMES.server, ...(amountUsd !== undefined ? { amountUsd } : {}), status: paidAt ? "paid" : "unpaid", ...(paidAt ? { paidAt } : {}), source: typed === undefined && bill.monthlyUsd !== undefined ? "provider" : "manual", detail: [...(typed === undefined && bill.monthlyUsd !== undefined ? ["Suma de los planes de tus servidores"] : []), ...(bill.lastPaymentAt ? [`Último pago el ${dayMonth(bill.lastPaymentAt, deps.timezone)}`] : [])], ...(link ? { link } : {}) };
  }
  const warning = reading ? (reading.trouble === "key" ? "Vultr rechazó la clave. Revisá que tenga permitido el acceso desde cualquier IP, o conectala de nuevo." : "No pude consultar Vultr ahora.") : undefined;
  return { service: "server", name: NAMES.server, ...(typed !== undefined ? { amountUsd: typed } : {}), status: manualPaid ? "paid" : "unpaid", ...(manualPaid ? { paidAt: manualPaid } : {}), source: "manual", detail: [], ...(warning ? { warning } : {}), ...(link ? { link } : {}) };
}

function voiceItem(deps: SpendDeps, key: string, plan: ElevenLabsPlan | undefined): SpendItem {
  const manualPaid = deps.store.month(key).paid.elevenlabs;
  const typed = deps.store.amount("elevenlabs");
  if (!plan) {
    return { service: "elevenlabs", name: NAMES.elevenlabs, ...(typed !== undefined ? { amountUsd: typed } : {}), status: manualPaid ? "paid" : "unpaid", ...(manualPaid ? { paidAt: manualPaid } : {}), source: "manual", detail: [], warning: "No pude leer tu plan de ElevenLabs. Cargá el monto a mano." };
  }
  const detail = [
    plan.tier ? `Plan ${plan.tier}` : "",
    plan.charactersUsed !== undefined && plan.characterLimit ? `${plan.charactersUsed.toLocaleString("es-AR")} de ${plan.characterLimit.toLocaleString("es-AR")} caracteres usados` : "",
    plan.nextPaymentAt ? `Se renueva el ${dayMonth(plan.nextPaymentAt, deps.timezone)}` : plan.resetsAt ? `Se renueva el ${dayMonth(plan.resetsAt, deps.timezone)}` : "",
  ].filter(Boolean);
  const free = plan.tier === "free";
  const behind = plan.status !== undefined && PAST_DUE.has(plan.status);
  const amountUsd = typed ?? (free ? 0 : plan.nextInvoiceUsd);
  const settled = !behind && (plan.status === "active" || free || Boolean(manualPaid));
  return {
    service: "elevenlabs",
    name: NAMES.elevenlabs,
    ...(amountUsd !== undefined ? { amountUsd } : {}),
    status: settled ? "paid" : "unpaid",
    ...(manualPaid ? { paidAt: manualPaid } : {}),
    source: typed === undefined && (plan.nextInvoiceUsd !== undefined || free) ? "provider" : "manual",
    detail,
    ...(behind ? { warning: `ElevenLabs no pudo cobrar la suscripción (${plan.status}). Revisá el pago.` } : {}),
  };
}

function groqItem(deps: SpendDeps, key: string): SpendItem {
  const month = deps.store.month(key);
  return {
    service: "groq",
    name: NAMES.groq,
    amountUsd: round(groqCostUsd(month.groqSeconds, deps.groqModel)),
    status: month.paid.groq ? "paid" : "later",
    ...(month.paid.groq ? { paidAt: month.paid.groq } : {}),
    source: "provider",
    detail: [`${minutes(month.groqSeconds)} de audio este mes`, "Se cobra solo a fin de mes"],
  };
}

function watchedItems(deps: SpendDeps, key: string, readings: Readings): SpendItem[] {
  const paid = deps.store.month(key).paid;
  return WATCHED_INFO.map((info): SpendItem => {
    const typed = deps.store.amount(info.id);
    const reading = readings.watched[info.id];
    const costs = typed !== undefined && typed > 0;
    const surprise = reading?.costing === true && typed === undefined;
    const paidAt = paid[info.id];
    const amountUsd = typed ?? reading?.estimatedUsd ?? 0;
    const charges = amountUsd > 0 && typed === undefined && reading?.estimatedUsd !== undefined;
    const link = info.id === "backups" && deps.cloudflareKey ? { provider: "cloudflare" as const, linked: Boolean(deps.cloudflareKey.get()) } : undefined;
    return {
      service: info.id,
      name: info.name,
      watched: true,
      what: info.what,
      ...(info.payUrl ? { payUrl: info.payUrl } : {}),
      amountUsd,
      status: charges ? "later" : costs || surprise ? (paidAt ? "paid" : "unpaid") : "free",
      ...(paidAt ? { paidAt } : {}),
      source: typed === undefined && reading?.estimatedUsd !== undefined ? "provider" : "manual",
      detail: reading?.detail ?? [],
      ...(reading?.warning ? { warning: reading.warning } : surprise ? { warning: `Tu plan de ${info.name} es de pago. Cargá cuánto pagás para sumarlo.` } : {}),
      ...(link ? { link } : {}),
    };
  });
}

function build(deps: SpendDeps, readings: Readings): SpendView {
  const key = monthKey((deps.now ?? (() => new Date()))(), deps.timezone);
  const items = [serverItem(deps, key, readings), voiceItem(deps, key, readings.plan), groqItem(deps, key), ...watchedItems(deps, key, readings)];
  const sum = (list: SpendItem[]) => round(list.reduce((total, item) => total + (item.amountUsd ?? 0), 0));
  return {
    month: key,
    items,
    totalUsd: sum(items),
    paidUsd: sum(items.filter((item) => item.status === "paid")),
    missingUsd: sum(items.filter((item) => item.status === "unpaid")),
    withoutAmount: items.filter((item) => item.amountUsd === undefined && !item.watched).map((item) => item.service),
  };
}

const Paid = z.object({ paid: z.boolean() });
const Amount = z.object({ amountUsd: z.number().nonnegative().max(100_000).nullable() });
const Service = z.object({ service: z.enum(ALL_SERVICES) });
const CloudflareBody = z.object({ accountId: z.string().trim().length(32), token: z.string().trim().min(20).max(300).regex(/^\S+$/) });
const VultrBody = z.object({ key: z.string().trim().min(20).max(200).regex(/^\S+$/) });

/** Configuración's «Gastos»: only the server, ElevenLabs and Groq count, read from each provider where it allows it. */
export function registerSpendRoutes(app: FastifyInstance, helpers: RouteHelpers, deps: SpendDeps, now: () => number = Date.now): void {
  const readVultrBill = deps.vultr ?? readVultr;
  let plan: { at: number; value: ElevenLabsPlan | undefined } | undefined;
  let vultr: { at: number; value: VultrReading | undefined } | undefined;
  let watched: { at: number; value: Partial<Record<AnyService, WatchedReading>> } | undefined;
  const readings = async (): Promise<Readings> => {
    const stale = (at: number | undefined) => at === undefined || now() - at > PLAN_CACHE_MS;
    const key = deps.vultrKey?.get();
    if (!key) vultr = undefined;
    await Promise.all([
      deps.elevenLabsPlan && stale(plan?.at) ? deps.elevenLabsPlan().then((value) => void (plan = { at: now(), value })) : undefined,
      key && stale(vultr?.at) ? readVultrBill(key).then((value) => void (vultr = { at: now(), value })) : undefined,
      deps.watchers && stale(watched?.at)
        ? Promise.all(Object.entries(deps.watchers).map(async ([id, read]) => [id, await read().catch(() => undefined)] as const)).then((entries) => {
            watched = { at: now(), value: Object.fromEntries(entries.filter((entry): entry is [string, WatchedReading] => entry[1] !== undefined)) };
          })
        : undefined,
    ]);
    return { plan: plan?.value, vultr: vultr?.value, watched: watched?.value ?? {} };
  };
  const view = async () => build(deps, await readings());

  app.get("/api/spend", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return view();
  });

  app.post("/api/spend/vultr/key", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const body = VultrBody.safeParse(request.body);
    if (!deps.vultrKey) return reply.code(503).send({ error: "not_configured" });
    if (!body.success) return reply.code(400).send({ error: "invalid" });
    const reading = await readVultrBill(body.data.key);
    if ("trouble" in reading) return reply.code(reading.trouble === "key" ? 400 : 502).send({ error: reading.trouble === "key" ? "invalid_key" : "unavailable" });
    deps.vultrKey.set(body.data.key);
    vultr = { at: now(), value: reading };
    return view();
  });

  app.post("/api/spend/cloudflare/key", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    if (!deps.cloudflareKey) return reply.code(503).send({ error: "not_configured" });
    const body = CloudflareBody.safeParse(request.body);
    if (!body.success || !validAccountId(body.data.accountId)) return reply.code(400).send({ error: "invalid" });
    const credentials = { accountId: body.data.accountId.toLowerCase(), token: body.data.token };
    const reading = await (deps.cloudflare ?? readCloudflare)(credentials);
    if ("trouble" in reading) return reply.code(reading.trouble === "unavailable" ? 502 : 400).send({ error: reading.trouble === "key" ? "invalid_key" : reading.trouble === "bucket" ? "no_bucket" : "unavailable" });
    deps.cloudflareKey.set(JSON.stringify(credentials));
    watched = undefined;
    return view();
  });

  app.post("/api/spend/cloudflare/disconnect", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    deps.cloudflareKey?.clear();
    watched = undefined;
    return view();
  });

  app.post("/api/spend/vultr/disconnect", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    deps.vultrKey?.clear();
    vultr = undefined;
    return view();
  });

  app.post("/api/spend/:service/paid", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const service = Service.safeParse(request.params);
    const body = Paid.safeParse(request.body);
    if (!service.success || !body.success) return reply.code(400).send({ error: "invalid" });
    deps.store.setPaid(service.data.service, body.data.paid);
    return view();
  });

  app.post("/api/spend/:service/amount", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const service = Service.safeParse(request.params);
    const body = Amount.safeParse(request.body);
    if (!service.success || !body.success || service.data.service === "groq") return reply.code(400).send({ error: "invalid" });
    deps.store.setAmount(service.data.service, body.data.amountUsd);
    return view();
  });
}
