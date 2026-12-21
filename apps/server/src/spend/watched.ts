import { z } from "zod";
import type { WatchedService } from "./spend-store.js";

/** What a provider says about the plan the owner is on, when it can be asked. */
export interface WatchedReading {
  detail: string[];
  /** The plan is a paid one, although the owner has typed no amount for it. */
  costing?: boolean;
  /** What the provider's own numbers say this costs a month, when they allow working it out. */
  estimatedUsd?: number;
  warning?: string;
}

export interface WatchedInfo {
  id: WatchedService;
  name: string;
  what: string;
  /** The provider's own billing page, when it has one. */
  payUrl?: string;
}

export const WATCHED_INFO: readonly WatchedInfo[] = [
  { id: "github", name: "GitHub", what: "Tu código y las pruebas del iPhone", payUrl: "https://github.com/settings/billing" },
  { id: "vercel", name: "Vercel", what: "Donde se publican tus proyectos", payUrl: "https://vercel.com/account/billing" },
  { id: "cutpro", name: "cut.pro", what: "Videos con inteligencia artificial", payUrl: "https://cut.pro/es/pricing" },
  { id: "openai", name: "OpenAI", what: "Imágenes cuando se acaba tu cupo de ChatGPT", payUrl: "https://platform.openai.com/settings/organization/billing/overview" },
  { id: "cloudflare", name: "Cloudflare", what: "El túnel gratis para bajar videos de YouTube", payUrl: "https://dash.cloudflare.com/" },
  { id: "backups", name: "Copias de seguridad", what: "Una copia cifrada por día en Cloudflare R2", payUrl: "https://dash.cloudflare.com/?to=/:account/billing" },
  { id: "database", name: "Base de datos", what: "Va dentro del servidor, sin costo aparte" },
  { id: "apple", name: "Apple Developer", what: "La cuenta que firma la app del iPhone", payUrl: "https://developer.apple.com/account" },
  { id: "domain", name: "Dominio", what: "La dirección de JARVIS en internet" },
];

export type WatchedReaders = Partial<Record<WatchedService, () => Promise<WatchedReading | undefined>>>;

async function getJson<T>(url: string, headers: Record<string, string>, schema: z.ZodType<T>, request: typeof fetch): Promise<T | undefined> {
  try {
    const response = await request(url, { headers, redirect: "error", signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return undefined;
    const parsed = schema.safeParse(await response.json());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const GitHubUser = z.object({ plan: z.object({ name: z.string() }).optional() });
const VercelUser = z.object({ user: z.object({ billing: z.object({ plan: z.string().optional() }).nullish() }) });
const CutBalance = z.object({ balance: z.coerce.number().optional(), unlimited: z.boolean().optional() });

const PAID_PLANS = new Set(["pro", "team", "enterprise", "premium"]);

/** The GitHub plan of the connected account. */
export function githubPlan(token: string, request: typeof fetch = fetch): Promise<WatchedReading | undefined> {
  return getJson("https://api.github.com/user", { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "jarvis-server" }, GitHubUser, request).then((user) =>
    user?.plan ? { detail: [`Plan ${user.plan.name}`], costing: user.plan.name.toLowerCase() !== "free" } : undefined,
  );
}

/** The Vercel plan of the connected account. */
export function vercelPlan(token: string, request: typeof fetch = fetch): Promise<WatchedReading | undefined> {
  return getJson("https://api.vercel.com/v2/user", { Authorization: `Bearer ${token}` }, VercelUser, request).then((body) => {
    const plan = body?.user.billing?.plan;
    return plan ? { detail: [`Plan ${plan}`], costing: PAID_PLANS.has(plan.toLowerCase()) } : undefined;
  });
}

/** The credits left at cut.pro. */
export function cutproCredits(apiKey: string, request: typeof fetch = fetch): Promise<WatchedReading | undefined> {
  return getJson("https://api.cut.pro/api/v1/balance", { "x-api-key": apiKey }, CutBalance, request).then((body) => {
    if (!body) return undefined;
    if (body.unlimited) return { detail: ["Créditos ilimitados"] };
    return body.balance !== undefined ? { detail: [`${body.balance} créditos`] } : undefined;
  });
}
