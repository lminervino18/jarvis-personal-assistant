import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { isLinkedAccountId, type ClaudeAccount, type ClaudeAccounts, type RestReason } from "./claude-accounts.js";
import type { ClaudeAccountLinker } from "./claude-login.js";
import type { AccountPlanUsage, PlanUsage, PlanUsageAsk } from "./plan-usage.js";

export interface ClaudeAccountView extends ClaudeAccount {
  /** The account that takes the next piece of work. */
  inUse: boolean;
  resting?: { until: string; reason: RestReason };
  usage?: PlanUsage;
}

export interface ClaudeAccountRoutesDeps {
  accounts: ClaudeAccounts;
  usage: AccountPlanUsage;
  /** How to ask an account for its plan usage, when the runtime can. */
  ask?: (account: string) => PlanUsageAsk;
  /** Without it accounts can be ordered and switched, not linked. */
  linker?: ClaudeAccountLinker;
  /** After the owner changes the accounts: a Claude that rested for lack of accounts may work again. */
  changed(): void;
}

const Order = z.object({ accounts: z.array(z.object({ id: z.string().max(20), enabled: z.boolean() })).min(1).max(20) });
const Start = z.object({ email: z.email().max(320).optional() });
const Finish = z.object({ code: z.string().trim().min(10).max(2_000).regex(/^\S+$/) });

/** Configuración's Claude accounts: their order and switches, their plans, and linking or unlinking one. */
export function registerClaudeAccountRoutes(app: FastifyInstance, helpers: RouteHelpers, deps: ClaudeAccountRoutesDeps): void {
  const { accounts, usage } = deps;

  const view = async (force = false): Promise<{ accounts: ClaudeAccountView[] }> => {
    const list = accounts.list();
    if (deps.ask) await Promise.all(list.map((account) => usage.for(account.id).refresh(deps.ask!(account.id), force, undefined, app.log)));
    const inUse = accounts.pick()?.id;
    return {
      accounts: list.map((account) => {
        const plan = usage.for(account.id).read();
        let rest = accounts.resting(account.id);
        if (rest?.reason === "quota" && plan?.allowed === true && !plan.stale) {
          accounts.clear(account.id);
          rest = undefined;
        }
        return { ...account, inUse: account.id === inUse, ...(rest ? { resting: { until: new Date(rest.until).toISOString(), reason: rest.reason } } : {}), ...(plan ? { usage: plan } : {}) };
      }),
    };
  };

  app.get("/api/ai/claude/accounts", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return view();
  });

  app.post("/api/ai/claude/accounts/refresh", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return view(true);
  });

  app.put("/api/ai/claude/accounts", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const parsed = Order.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_accounts" });
    const current = new Map(accounts.list().map((account) => [account.id, account]));
    const wanted = parsed.data.accounts;
    if (wanted.length !== current.size || wanted.some((account) => !current.has(account.id))) return reply.code(409).send({ error: "accounts_changed" });
    if (!wanted.some((account) => account.enabled)) return reply.code(409).send({ error: "no_enabled_account" });
    accounts.save(wanted.map((account) => ({ ...current.get(account.id)!, enabled: account.enabled })));
    deps.changed();
    return view();
  });

  app.post("/api/ai/claude/accounts/link", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    if (!deps.linker) return reply.code(503).send({ error: "linking_unavailable" });
    const parsed = Start.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid_email" });
    try {
      return await deps.linker.start(parsed.data.email);
    } catch (error) {
      app.log.warn({ err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "claude account link could not start");
      return reply.code(503).send({ error: "login_unavailable" });
    }
  });

  app.post("/api/ai/claude/accounts/link/code", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    if (!deps.linker) return reply.code(503).send({ error: "linking_unavailable" });
    const parsed = Finish.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_code" });
    let linked;
    try {
      linked = await deps.linker.finish(parsed.data.code);
    } catch (error) {
      app.log.warn({ err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "claude account link failed");
      return reply.code(422).send({ error: "login_failed" });
    }
    const list = accounts.list();
    if (linked.email && list.some((account) => account.email === linked.email && account.org === linked.org)) {
      await deps.linker.unlink(linked.id);
      return reply.code(409).send({ error: "already_linked" });
    }
    accounts.save([...list, { id: linked.id, enabled: true, ...(linked.email ? { email: linked.email } : {}), ...(linked.plan ? { plan: linked.plan } : {}), ...(linked.org ? { org: linked.org } : {}) }]);
    deps.changed();
    return { linked: linked.id, ...(await view()) };
  });

  app.delete("/api/ai/claude/accounts/link", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    deps.linker?.cancel();
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>("/api/ai/claude/accounts/:id", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const { id } = request.params;
    if (!isLinkedAccountId(id)) return reply.code(400).send({ error: "not_linked_account" });
    const list = accounts.list();
    if (!list.some((account) => account.id === id)) return reply.code(404).send({ error: "not_found" });
    const rest = list.filter((account) => account.id !== id);
    if (!rest.some((account) => account.enabled)) return reply.code(409).send({ error: "last_enabled_account" });
    accounts.save(rest);
    accounts.clear(id);
    usage.forget(id);
    await deps.linker?.unlink(id);
    deps.changed();
    return view();
  });
}
