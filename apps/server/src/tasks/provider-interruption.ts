/** Only provider-origin failures may trigger a second model; tool/code errors stay on their task. */
export function claudeProviderInterruption(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error);
  return /^(?:authentication_failed|rate_limit|billing_error|overloaded|server_error|ECONNRESET|ETIMEDOUT)$/.test(code)
    || /(?:authentication_failed|rate.limit|usage.limit|quota.exceeded|overloaded)/i.test(message)
    || /(?:claude|anthropic|agent sdk).*(?:connection closed|ECONNRESET|ETIMEDOUT|provider unavailable)/i.test(message);
}
