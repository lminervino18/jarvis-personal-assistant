import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { NeonClient } from "./neon/neon-client.js";
import { ProviderError, providerCall } from "./provider-api.js";
import { R2Client, validR2Account, type R2Account } from "./r2/r2-client.js";
import type { ServiceAccountStore } from "./service-accounts.js";

const ROUTE_LIMIT = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };
const NeonBody = z.object({ key: z.string().trim().min(20).max(300).regex(/^\S+$/) });
const R2Body = z.object({ accountId: z.string().trim().refine(validR2Account), token: z.string().trim().min(20).max(300).regex(/^\S+$/) });
const ResendBody = z.object({ key: z.string().trim().min(20).max(300).regex(/^\S+$/), from: z.email().max(200) });
const GoogleBody = z.object({ clientId: z.string().trim().max(200).regex(/^[\w-]+\.apps\.googleusercontent\.com$/), secret: z.string().trim().min(20).max(300).regex(/^\S+$/) });
const ProviderParams = z.object({ provider: z.enum(["neon", "r2", "resend", "google-client"]) });

/** Where Google sends back everyone who connects an account: Ovante, which passes them on to their product. */
export const GOOGLE_RETURN = "https://ovante.com.ar/api/productos/google";

/** Resend's own sink: it accepts a mail and delivers it nowhere. */
const RESEND_SINK = "delivered@resend.dev";

export interface MailAccount {
  apiKey: string;
  /** The address the products send from, on a domain verified in the studio's Resend account. */
  from: string;
}

export interface GoogleClient {
  clientId: string;
  secret: string;
}

/**
 * Whether Google knows the app: it is asked to exchange a made-up code, which it refuses with
 * `invalid_grant` when the app and its secret are right and with `invalid_client` when they are not.
 */
async function knownByGoogle(fetchFn: typeof fetch, { clientId, secret }: GoogleClient): Promise<boolean> {
  const response = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: "authorization_code", code: "comprobacion", redirect_uri: GOOGLE_RETURN }),
    signal: AbortSignal.timeout(15_000),
  });
  const { error } = (await response.json()) as { error?: string };
  if (error === "invalid_grant") return true;
  if (response.status >= 500 || response.status === 429) throw new Error("google is unavailable");
  return false;
}

export interface ProductProviders {
  neon: NeonClient;
  r2: R2Client;
  /** The organization key of the studio's Neon account, when it is connected. */
  neonKey(): string | undefined;
  /** The studio's Cloudflare account and its key, when they are connected. */
  r2Account(): R2Account | undefined;
  /** The studio's Resend key and sender, when they are connected. */
  mail(): MailAccount | undefined;
  /** The studio's Google app, when it is connected. */
  googleClient(): GoogleClient | undefined;
  registerRoutes(app: FastifyInstance, helpers: RouteHelpers): void;
}

/**
 * The studio's accounts at Neon, Cloudflare R2 and Resend, where each customer's product gets a database
 * and a bucket of its own and the key it sends mail with. Their keys are pasted once in Configuración, checked against the provider and kept
 * encrypted; nothing answers them back.
 */
export function createProductProviders(accounts: ServiceAccountStore | undefined, fetchFn: typeof fetch = fetch): ProductProviders {
  const neon = new NeonClient(fetchFn);
  const r2 = new R2Client(fetchFn);
  const state = () => ({
    available: Boolean(accounts),
    neon: accounts?.get("neon")?.account ?? null,
    r2: accounts?.get("r2")?.account ?? null,
    resend: accounts?.get("resend")?.account ?? null,
    google: accounts?.get("google-client")?.account ?? null,
  });
  const refused = (error: unknown) => (error instanceof ProviderError && error.reason !== "unavailable" ? { code: 400, error: "invalid_key" } : { code: 502, error: "unavailable" });

  const registerRoutes = (app: FastifyInstance, helpers: RouteHelpers) => {
    app.get("/api/product-providers", async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      return state();
    });

    app.post("/api/product-providers/neon", ROUTE_LIMIT, async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      if (!accounts) return reply.code(503).send({ error: "not_configured" });
      const body = NeonBody.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_key" });
      try {
        const organization = await neon.organization(body.data.key);
        accounts.connect({ provider: "neon", account: organization, token: body.data.key }, new Date());
        return state();
      } catch (error) {
        const { code, error: reason } = refused(error);
        return reply.code(code).send({ error: reason });
      }
    });

    app.post("/api/product-providers/r2", ROUTE_LIMIT, async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      if (!accounts) return reply.code(503).send({ error: "not_configured" });
      const body = R2Body.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_key" });
      try {
        await r2.verify(body.data);
        accounts.connect({ provider: "r2", account: body.data.accountId, token: body.data.token }, new Date());
        return state();
      } catch (error) {
        const { code, error: reason } = refused(error);
        return reply.code(code).send({ error: reason });
      }
    });

    app.post("/api/product-providers/resend", ROUTE_LIMIT, async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      if (!accounts) return reply.code(503).send({ error: "not_configured" });
      const body = ResendBody.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_key" });
      try {
        await providerCall(fetchFn, { provider: "resend", url: "https://api.resend.com/emails", token: body.data.key, method: "POST", body: { from: body.data.from, to: RESEND_SINK, subject: "Ovante", text: "Prueba de conexión." } });
        accounts.connect({ provider: "resend", account: body.data.from, token: body.data.key }, new Date());
        return state();
      } catch (error) {
        const { code, error: reason } = refused(error);
        return reply.code(code).send({ error: reason });
      }
    });

    app.post("/api/product-providers/google-client", ROUTE_LIMIT, async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      if (!accounts) return reply.code(503).send({ error: "not_configured" });
      const body = GoogleBody.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_key" });
      const known = await knownByGoogle(fetchFn, body.data).catch(() => undefined);
      if (known === undefined) return reply.code(502).send({ error: "unavailable" });
      if (!known) return reply.code(400).send({ error: "invalid_key" });
      accounts.connect({ provider: "google-client", account: body.data.clientId, token: body.data.secret }, new Date());
      return state();
    });

    app.post("/api/product-providers/:provider/disconnect", ROUTE_LIMIT, async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      const params = ProviderParams.safeParse(request.params);
      if (!params.success || !accounts) return reply.code(404).send({ error: "not_found" });
      accounts.disconnect(params.data.provider);
      return state();
    });
  };

  return {
    neon,
    r2,
    neonKey: () => accounts?.token("neon"),
    r2Account: () => {
      const accountId = accounts?.get("r2")?.account;
      const token = accounts?.token("r2");
      return accountId && token ? { accountId, token } : undefined;
    },
    mail: () => {
      const from = accounts?.get("resend")?.account;
      const apiKey = accounts?.token("resend");
      return from && apiKey ? { apiKey, from } : undefined;
    },
    googleClient: () => {
      const clientId = accounts?.get("google-client")?.account;
      const secret = accounts?.token("google-client");
      return clientId && secret ? { clientId, secret } : undefined;
    },
    registerRoutes,
  };
}
