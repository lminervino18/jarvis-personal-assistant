import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { TokenCipher } from "../crypto/token-cipher.js";

const API = "https://api.vultr.com/v2";
const CONTEXT = "spend:vultr";

/** What Vultr says about the account: the monthly cost of its servers and the last payment it took. */
export interface VultrBill {
  monthlyUsd?: number;
  lastPaymentAt?: string;
  lastPaymentUsd?: number;
}

export type VultrReading = { bill: VultrBill } | { trouble: "key" | "unavailable" };

const Account = z.object({
  account: z.object({ last_payment_date: z.string().nullish(), last_payment_amount: z.number().nullish() }),
});
const Instances = z.object({ instances: z.array(z.object({ plan: z.string() })) });
const Plans = z.object({ plans: z.array(z.object({ id: z.string(), monthly_cost: z.number() })) });

/** Reads Vultr's billing with the owner's API key. The key only travels in the Authorization header. */
export async function readVultr(key: string, request: typeof fetch = fetch): Promise<VultrReading> {
  const get = async <T>(path: string, schema: z.ZodType<T>): Promise<{ data: T } | { status: number }> => {
    try {
      const response = await request(`${API}${path}`, { headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return { status: response.status };
      const parsed = schema.safeParse(await response.json());
      return parsed.success ? { data: parsed.data } : { status: 0 };
    } catch {
      return { status: 0 };
    }
  };
  const account = await get("/account", Account);
  if ("status" in account) return { trouble: account.status === 401 || account.status === 403 ? "key" : "unavailable" };
  const bill: VultrBill = {};
  const paidAt = account.data.account.last_payment_date;
  if (paidAt && !Number.isNaN(Date.parse(paidAt))) bill.lastPaymentAt = new Date(paidAt).toISOString();
  if (typeof account.data.account.last_payment_amount === "number") bill.lastPaymentUsd = Math.abs(account.data.account.last_payment_amount);
  const [instances, plans] = await Promise.all([get("/instances?per_page=100", Instances), get("/plans?per_page=500", Plans)]);
  if ("data" in instances && "data" in plans && instances.data.instances.length > 0) {
    const costs = new Map(plans.data.plans.map((plan) => [plan.id, plan.monthly_cost]));
    const known = instances.data.instances.flatMap((instance) => (costs.has(instance.plan) ? [costs.get(instance.plan) as number] : []));
    if (known.length === instances.data.instances.length) bill.monthlyUsd = Math.round(known.reduce((sum, cost) => sum + cost, 0) * 100) / 100;
  }
  return { bill };
}

/** A key the owner pasted for a provider, encrypted at rest in a file only the server reads. */
export class SpendSecret {
  constructor(
    private readonly path: string,
    private readonly cipher: TokenCipher,
    private readonly context = CONTEXT,
  ) {}

  get(): string | undefined {
    if (!existsSync(this.path)) return undefined;
    try {
      return this.cipher.decrypt(readFileSync(this.path, "utf8"), this.context);
    } catch {
      return undefined;
    }
  }

  set(key: string): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, this.cipher.encrypt(key, this.context), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }

  clear(): void {
    rmSync(this.path, { force: true });
  }
}
