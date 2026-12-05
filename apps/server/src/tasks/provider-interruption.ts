const CLAUDE_QUOTA_PATTERN =
  /(?:rate[_ .-]limit|usage[_ .-]limit|usage[_ .-]cap|quota[_ .-]exceeded|quota[_ .-]exhausted|billing[_ .-]error|hit your .*limit|weekly limit|session limit|5-hour limit|out of extra usage|credit balance is too low)/i;

/** Whether an error or Claude SDK text indicates a subscription/quota limit rather than a local code defect. */
export function isClaudeQuotaError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /^(?:rate_limit|billing_error|quota_exceeded)$/.test(code) || CLAUDE_QUOTA_PATTERN.test(message);
}

/** Only provider-origin failures may trigger a second model; tool/code errors stay on their task. */
export function claudeProviderInterruption(error: unknown): boolean {
  if (isClaudeQuotaError(error)) return true;
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /^(?:authentication_failed|overloaded|server_error|ECONNRESET|ETIMEDOUT)$/.test(code)
    || /(?:authentication_failed|overloaded|not logged in|oauth.*expired)/i.test(message)
    || /(?:claude|anthropic|agent sdk).*(?:connection closed|ECONNRESET|ETIMEDOUT|provider unavailable)/i.test(message);
}
