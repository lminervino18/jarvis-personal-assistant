const REQUEST_TIMEOUT_MS = 30_000;

export type ProviderFailure = "unauthorized" | "not_found" | "conflict" | "rejected" | "unavailable";

/** A failed call to a provider's API. The message never carries keys or response bodies. */
export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly reason: ProviderFailure,
    readonly status?: number,
  ) {
    super(`${provider} ${reason}${status ? ` (${status})` : ""}`);
  }
}

function failure(status: number): ProviderFailure {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status >= 500) return "unavailable";
  return "rejected";
}

export interface ProviderCall {
  provider: string;
  url: string;
  token: string;
  method?: string;
  body?: unknown;
}

/** One JSON call with a bearer key; a body it cannot read or a status that is not 2xx throws `ProviderError`. */
export async function providerCall(fetchFn: typeof fetch, { provider, url, token, method = "GET", body }: ProviderCall): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ProviderError(provider, "unavailable");
  }
  if (!response.ok) throw new ProviderError(provider, failure(response.status), response.status);
  const text = await response.text();
  try {
    return text ? (JSON.parse(text) as unknown) : undefined;
  } catch {
    throw new ProviderError(provider, "unavailable", response.status);
  }
}
