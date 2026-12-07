import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

const CLAUDE_QUOTA_PATTERN =
  /(?:rate[_ .-]limit|usage[_ .-]limit|usage[_ .-]cap|quota[_ .-]exceeded|quota[_ .-]exhausted|billing[_ .-]error|hit your .*limit|weekly limit|session limit|5-hour limit|out of extra usage|credit balance is too low)/i;

const CLAUDE_LOGIN_ERRORS: ReadonlySet<string> = new Set(["authentication_failed", "oauth_org_not_allowed", "account_on_hold", "verification_required"]);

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

/** Claude refused because of its login (a missing, expired or revoked token), not because of the work. */
export class ClaudeLoginError extends Error {
  readonly code = "authentication_failed";

  constructor(reason: string) {
    super(`Claude authentication_failed (${reason})`);
    this.name = "ClaudeLoginError";
  }
}

/**
 * The login refusal a Claude SDK message carries, if any. Claude Code reports it as an assistant
 * message whose text reads like an answer («Invalid API key · Please run /login»), so callers
 * must raise it instead of showing that text to the owner.
 */
export function claudeLoginRefusal(message: SDKMessage): ClaudeLoginError | undefined {
  return message.type === "assistant" && message.error && CLAUDE_LOGIN_ERRORS.has(message.error) ? new ClaudeLoginError(message.error) : undefined;
}
