/** Subscription-backed routing only: no API key or credit purchase is initiated here. */
export function codexUsageRoute(limits: Record<string, unknown>): "included" | "existing_credits" | "unavailable" {
  if (limits.ordinaryUsageAllowed === true) return "included";
  if (limits.ordinaryUsageAllowed !== false) return "unavailable";
  const byId = limits.rateLimitsByLimitId as Record<string, Record<string, unknown> | undefined> | undefined;
  const bucket = byId?.codex ?? limits.rateLimits as Record<string, unknown> | undefined;
  if (bucket?.spendControlReached === true) return "unavailable";
  const credits = bucket?.credits as Record<string, unknown> | undefined;
  return credits?.hasCredits === true ? "existing_credits" : "unavailable";
}
