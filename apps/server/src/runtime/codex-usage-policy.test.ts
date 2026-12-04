import { expect, it } from "vitest";
import { codexUsageRoute } from "./codex-usage-policy.js";

it("uses included ChatGPT allowance first", () => {
  expect(codexUsageRoute({ ordinaryUsageAllowed: true })).toBe("included");
});

it("permits existing ChatGPT credits when included usage is exhausted", () => {
  expect(codexUsageRoute({ ordinaryUsageAllowed: false, rateLimitsByLimitId: { codex: { credits: { hasCredits: true, balance: "12.50" } } } })).toBe("existing_credits");
});

it("never infers availability from a missing permission or percentages", () => {
  expect(codexUsageRoute({ ordinaryUsageAllowed: null, rateLimits: { credits: { hasCredits: true } } })).toBe("unavailable");
  expect(codexUsageRoute({ ordinaryUsageAllowed: false, rateLimits: { primary: { usedPercent: 0 }, credits: { hasCredits: false } } })).toBe("unavailable");
  expect(codexUsageRoute({ ordinaryUsageAllowed: false, rateLimits: { credits: { hasCredits: true }, spendControlReached: true } })).toBe("unavailable");
  expect(codexUsageRoute({ ordinaryUsageAllowed: false, rateLimitsByLimitId: { codex: { credits: { hasCredits: false } }, research: { credits: { hasCredits: true } } } })).toBe("unavailable");
});
