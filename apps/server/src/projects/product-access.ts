import { z } from "zod";
import type { ProductResources } from "./product-resources.js";

const REQUEST_TIMEOUT_MS = 30_000;
const Answer = z.object({ url: z.string().url() });

export interface Invitation {
  email: string;
  name: string;
  role: "admin" | "editor";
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
}
