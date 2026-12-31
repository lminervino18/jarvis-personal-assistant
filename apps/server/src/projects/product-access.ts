import { z } from "zod";
import type { ProductResources } from "./product-resources.js";

const REQUEST_TIMEOUT_MS = 30_000;
const EXPORT_TIMEOUT_MS = 90_000;
const MAX_EXPORT_BYTES = 40 * 1024 * 1024;
const MAX_ALERTS = 20;
const MAX_ALERT_CHARS = 60;
const MAX_EXTENSIONS = 20;
const Answer = z.object({ url: z.string().url() });
const count = z.number().int().nonnegative();
const version = z.string().min(1).max(40);
const State = z.object({
  engine: version,
  shop: version.nullable(),
  alerts: z.array(z.string()),
  ordersToReview: count,
  ordersToPrepare: count,
  stuckMessages: count,
  backgroundPass: z.object({ at: z.iso.datetime() }).nullable(),
  extensions: z.array(z.object({ name: z.string().min(1).max(40), version: version.nullable() })).default([]),
});

export interface Invitation {
  email: string;
  name: string;
  role: "admin" | "editor";
}

/** How a shop says it stands: its versions, what waits on someone and the alerts it raises by itself. */
export interface ShopState {
  engine: string;
  shop: string | null;
  alerts: string[];
  ordersToReview: number;
  ordersToPrepare: number;
  stuckMessages: number;
  backgroundPassAt: string | null;
  /** What the shop adds to its engine, each with its version. */
  extensions: { name: string; version: string | null }[];
}

function isJsonObject(body: Buffer): boolean {
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/** The product could not give the link; the message is safe to show. */
export class AccessError extends Error {}

/**
 * Asks a published product for the link with which a person chooses their own password to its panel.
 * The call carries the key only the product and this server hold (`OVANTE_KEY`); the link answers once
 * and nobody at the studio ever sees a password.
 */
export class ProductAccess {
  constructor(
    private readonly resources: Pick<ProductResources, "accessKey">,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /** Whether the product was given a key of its own, which is what a panel that takes invitations has. */
  has(product: string): boolean {
    return this.resources.accessKey(product) !== undefined;
  }

  async invite(product: string, site: string, person: Invitation): Promise<string> {
    const key = this.resources.accessKey(product);
    if (!key) throw new AccessError("Ese producto no tiene panel con acceso propio.");
    const origin = new URL(site).origin;
    let response: Response;
    try {
      response = await this.fetchFn(`${origin}/api/ovante/invitar`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-ovante-key": key },
        body: JSON.stringify(person),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new AccessError("El producto no respondió al pedido de acceso.");
    }
    if (!response.ok) throw new AccessError(`El producto no aceptó el pedido de acceso (respondió ${response.status}).`);
    const answer = Answer.safeParse(await response.json().catch(() => undefined));
    if (!answer.success || new URL(answer.data.url).origin !== origin) throw new AccessError("El producto respondió algo que no es un enlace de acceso propio.");
    return answer.data.url;
  }

  /**
   * Everything a product's panel holds, as the JSON its own export route answers: what a customer who
   * leaves takes with them. It is passed on as it comes and kept nowhere.
   */
  async export(product: string, site: string): Promise<Buffer> {
    const key = this.resources.accessKey(product);
    if (!key) throw new AccessError("Ese producto no tiene panel: todo su contenido está en el repositorio.");
    let response: Response;
    try {
      response = await this.fetchFn(`${new URL(site).origin}/api/ovante/exportar`, { headers: { "x-ovante-key": key }, redirect: "error", signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS) });
    } catch {
      throw new AccessError("El producto no respondió al pedido de exportación.");
    }
    if (response.status === 404) throw new AccessError("Este producto se construyó antes de que existiera la exportación: pedile como cambio que la agregue (ruta /api/ovante/exportar de la guía del panel).");
    if (!response.ok) throw new AccessError(`El producto no aceptó el pedido de exportación (respondió ${response.status}).`);
    const body = Buffer.from(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
    if (body.length === 0 || body.length > MAX_EXPORT_BYTES || !isJsonObject(body)) throw new AccessError("El producto respondió algo que no es una exportación.");
    return body;
  }

  /**
   * How a published shop says it stands, from its own state route; `undefined` when the product has no
   * key or does not have the route (it is not a shop, or it was built before the route existed).
   * Only the known fields are passed on, never the body as it came.
   */
  async state(product: string, site: string): Promise<ShopState | undefined> {
    const key = this.resources.accessKey(product);
    if (!key) return undefined;
    let response: Response;
    try {
      response = await this.fetchFn(`${new URL(site).origin}/api/ovante/estado`, { headers: { "x-ovante-key": key }, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      throw new AccessError("La tienda no respondió al pedido de estado.");
    }
    if (response.status === 404) return undefined;
    if (!response.ok) throw new AccessError(`La tienda no aceptó el pedido de estado (respondió ${response.status}).`);
    const answer = State.safeParse(await response.json().catch(() => undefined));
    if (!answer.success) throw new AccessError("La tienda respondió algo que no es su estado.");
    const { backgroundPass, alerts, extensions, ...state } = answer.data;
    return { ...state, alerts: alerts.slice(0, MAX_ALERTS).map((alert) => alert.slice(0, MAX_ALERT_CHARS)), backgroundPassAt: backgroundPass?.at ?? null, extensions: extensions.slice(0, MAX_EXTENSIONS) };
  }
}
