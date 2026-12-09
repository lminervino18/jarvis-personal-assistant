import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { agentNote, AIGroup, claudeEmptyText, providerVisualState, type AISnapshot, type ClaudeUsageData } from "./AIGroup.js";

const futureIso = new Date(Date.now() + 24 * 3_600_000).toISOString();

const fixtureSnapshot: AISnapshot = {
  settings: {
    mode: "automatic",
    primary: "claude",
    claudeEnabled: true,
    codexEnabled: true,
    antigravityEnabled: true,
    antigravityFamily: "auto",
    fallbackOrder: ["claude", "codex", "antigravity"],
  },
  active: "codex",
  activeModel: "gpt-6.2-sol",
  switches: 1,
  providers: [
    { id: "claude", installed: true, enabled: true, available: false, retryAt: futureIso, lastError: "quota_exceeded", turns: 0 },
    { id: "codex", installed: true, enabled: true, available: true, turns: 3 },
    { id: "antigravity", installed: true, enabled: true, available: true, turns: 0 },
  ],
  codex: {
    connected: true,
    ordinaryUsageAllowed: true,
    windows: [
      { bucket: "codex", name: "primary", usedPercent: 4, durationMinutes: 300, resetsAt: futureIso },
      { bucket: "codex", name: "secondary", usedPercent: 16, durationMinutes: 10080, resetsAt: futureIso },
    ],
  },
  antigravity: {
    installed: true,
    connected: true,
    pools: {
      gemini: { pool: "gemini", name: "Gemini", available: true, windows: [] },
      claude: { pool: "claude", name: "Claude", available: true, windows: [] },
    },
    windows: [
      { pool: "gemini", group: "Gemini", bucket: "g5", name: "5h", window: "5h", usedPercent: 47, remainingFraction: 0.53, resetsAt: futureIso },
      { pool: "gemini", group: "Gemini", bucket: "gw", name: "weekly", window: "weekly", usedPercent: 12, remainingFraction: 0.88, resetsAt: futureIso },
    ],
  },
};

const exhaustedClaude: ClaudeUsageData = { allowed: false, checkedAt: new Date().toISOString() };

describe("AIGroup", () => {
  it("renders active provider, switcher options, logos and switches for Claude, OpenAI, and Antigravity", () => {
    const html = renderToStaticMarkup(<AIGroup initialSnapshot={fixtureSnapshot} initialClaude={exhaustedClaude} />);
    expect(html).toContain("Inteligencia artificial");
    expect(html).toContain("En uso ahora");
    expect(html).toContain("Auto");
    expect(html).toContain("Claude");
    expect(html).toContain("OpenAI");
    expect(html).toContain("Antigravity");
    expect(html).toContain("Habilitar Claude");
    expect(html).toContain("Habilitar OpenAI");
    expect(html).toContain("Habilitar Antigravity");
    expect(html).toContain("Sin cuota");
  });

  it("shows separate orders for conversation and creation only in automatic mode", () => {
    const split: AISnapshot = { ...fixtureSnapshot, settings: { ...fixtureSnapshot.settings, primary: "codex", fallbackOrder: ["codex", "claude", "antigravity"], creationOrder: ["claude", "antigravity", "codex"] } };
    const html = renderToStaticMarkup(<AIGroup initialSnapshot={split} initialClaude={exhaustedClaude} />);
    expect(html).toContain("Conversación");
    expect(html).toContain("Creación");
    expect(html).toContain("OpenAI → Claude → Antigravity");
    expect(html).toContain("Claude → Antigravity → OpenAI");
    const fixed = renderToStaticMarkup(<AIGroup initialSnapshot={{ ...split, settings: { ...split.settings, mode: "codex" } }} initialClaude={exhaustedClaude} />);
    expect(fixed).not.toContain("Creación");
  });

  it("blocks manual selection of providers whose quota is exhausted while keeping available ones selectable", () => {
    const claudeState = providerVisualState("claude", fixtureSnapshot, exhaustedClaude);
    const codexState = providerVisualState("codex", fixtureSnapshot, exhaustedClaude);
    const agyState = providerVisualState("antigravity", fixtureSnapshot, exhaustedClaude);

    expect(claudeState.exhausted).toBe(true);
    expect(claudeState.selectable).toBe(false);
    expect(claudeState.tone).toBe("exhausted");
    expect(claudeState.text).toContain("Cuota agotada");

    expect(codexState.exhausted).toBe(false);
    expect(codexState.selectable).toBe(true);
    expect(codexState.tone).toBe("connected");

    expect(agyState.exhausted).toBe(false);
    expect(agyState.selectable).toBe(true);
    expect(agyState.tone).toBe("connected");
  });

  it("says when Construir skips a provider the chat still uses, and why", () => {
    const snapshot: AISnapshot = { ...fixtureSnapshot, agents: { claude: { retryAt: futureIso, lastError: "auth" }, codex: { retryAt: new Date(Date.now() - 1_000).toISOString(), lastError: "auth" } } };
    expect(agentNote("claude", snapshot)).toMatch(/^En Construir: sin sesión · reintenta /);
    expect(agentNote("codex", snapshot)).toBeUndefined();
    expect(agentNote("antigravity", snapshot)).toBeUndefined();
    expect(renderToStaticMarkup(<AIGroup initialSnapshot={snapshot} initialClaude={null} />)).toContain("En Construir: sin sesión");
  });
});

describe("Claude meter without a percentage", () => {
  const seen = (extra: Partial<ClaudeUsageData>): ClaudeUsageData => ({ checkedAt: "2026-12-08T12:00:00Z", ...extra });
  it("says whether Claude is out of quota, available, or unknown", () => {
    expect(claudeEmptyText(true, null)).toBe("Cuota agotada");
    expect(claudeEmptyText(false, seen({ allowed: true }))).toBe("Disponible, sin límite alcanzado");
    expect(claudeEmptyText(false, seen({ allowed: true, stale: true }))).toBe("Sin porcentaje disponible");
    expect(claudeEmptyText(false, null)).toBe("Sin porcentaje disponible");
  });
});
