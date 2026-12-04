import { expect, it } from "vitest";
import { codexUsageSnapshot } from "./provider-routes.js";

it("shows only official Codex windows, plan and credit balance when supplied", () => {
  const snapshot = codexUsageSnapshot({ type: "chatgpt", email: "owner@example.test" }, {
    ordinaryUsageAllowed: true,
    rateLimitsByLimitId: { codex: { planType: "plus", primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: null, credits: { hasCredits: true, unlimited: false, balance: "12.50" } } },
  }, "2026-12-03T10:00:00Z");
  expect(snapshot).toMatchObject({ plan: "plus", ordinaryUsageAllowed: true, credits: { hasCredits: true, unlimited: false, balance: "12.50" }, windows: [{ bucket: "codex", name: "primary", usedPercent: 37 }] });
});

it("does not invent missing Codex credit or quota data", () => {
  const snapshot = codexUsageSnapshot({ type: "chatgpt" }, undefined, "2026-12-03T10:00:00Z");
  expect(snapshot).toMatchObject({ connected: true, plan: null, ordinaryUsageAllowed: false, windows: [] });
  expect(snapshot).not.toHaveProperty("credits");
});

it("does not present another meter's credits as Codex credits", () => {
  const snapshot = codexUsageSnapshot({ type: "chatgpt" }, { ordinaryUsageAllowed: false, rateLimitsByLimitId: { codex: { credits: null }, research: { credits: { hasCredits: true, balance: "80" } } } }, "2026-12-03T10:00:00Z");
  expect(snapshot).not.toHaveProperty("credits");
});
