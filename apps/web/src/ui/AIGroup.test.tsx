import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AIGroup, buildLane, chatLane, claudeEmptyText, priorityNote, priorityOf, settingsAfterToggle, priorityOrder, prioritySettings, providerVisualState, takesWork, type AISnapshot, type ClaudeUsageData, type ProviderId } from "./AIGroup.js";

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
  it("shows one priority card for Charla and one for Construir, each with the three engines, their logos and the switches", () => {
    const html = renderToStaticMarkup(<AIGroup initialSnapshot={fixtureSnapshot} initialClaude={exhaustedClaude} />);
    expect(html).toContain("Charla");
    expect(html).toContain("Construir");
    expect(html).toContain('aria-label="Prioridad para Charla"');
    expect(html).toContain('aria-label="Prioridad para Construir"');
    expect(html.match(/class="ai-tile"/g)).toHaveLength(6);
    expect(html).toContain("Habilitar Claude");
    expect(html).toContain("Habilitar OpenAI");
    expect(html).toContain("Habilitar Antigravity");
    expect(html).toContain("Sin cuota");
    expect(html).not.toContain("→");
  });

  it("makes one engine the first choice for one kind of work and keeps the rest behind it as the automatic fallback", () => {
    const settings = { ...fixtureSnapshot.settings, mode: "automatic" as const, primary: "claude" as const, fallbackOrder: ["claude", "codex", "antigravity"] as ProviderId[], creationOrder: ["claude", "antigravity", "codex"] as ProviderId[] };
    expect(prioritySettings(settings, "chat", "codex")).toEqual({ mode: "automatic", primary: "codex", fallbackOrder: ["codex", "claude", "antigravity"] });
    expect(prioritySettings(settings, "build", "codex")).toEqual({ mode: "automatic", creationOrder: ["codex", "claude", "antigravity"] });
    expect(priorityOf(settings, "chat")).toBe("claude");
    expect(priorityOf(settings, "build")).toBe("claude");
    expect(priorityOrder({ ...settings, creationOrder: ["antigravity", "codex", "claude"] }, "build")).toEqual(["antigravity", "codex", "claude"]);
    expect(priorityOf({ ...settings, mode: "codex" }, "build")).toBe("codex");
  });

  it("says who takes the work when the first choice has no quota", () => {
    const visual = { claude: providerVisualState("claude", fixtureSnapshot, exhaustedClaude), codex: providerVisualState("codex", fixtureSnapshot, exhaustedClaude), antigravity: providerVisualState("antigravity", fixtureSnapshot, exhaustedClaude) };
    expect(takesWork(["claude", "codex", "antigravity"], visual, () => true)).toBe("codex");
    expect(takesWork(["claude", "codex", "antigravity"], visual, (id) => id === "antigravity")).toBe("antigravity");
    const html = renderToStaticMarkup(<AIGroup initialSnapshot={fixtureSnapshot} initialClaude={exhaustedClaude} />);
    expect(html).toContain("Claude no tiene cuota: OpenAI trabaja en su lugar hasta que vuelva.");
  });

  it("tells what the first choice is doing, in each case", () => {
    const ok = { tone: "connected", text: "Conectado", exhausted: false, selectable: true } as const;
    const out = { tone: "exhausted", text: "Cuota agotada", exhausted: true, selectable: false } as const;
    const off = { tone: "off", text: "Sin vincular", exhausted: false, selectable: false } as const;
    expect(priorityNote("claude", "claude", ["codex", "antigravity"], false, ok)).toBe("Si Claude se queda sin cuota, pasa solo a OpenAI y después a Antigravity.");
    expect(priorityNote("claude", "codex", ["codex"], false, out)).toBe("Claude no tiene cuota: OpenAI trabaja en su lugar hasta que vuelva.");
    expect(priorityNote("codex", "claude", ["claude"], false, off)).toBe("OpenAI no está disponible ahora: Claude trabaja en su lugar.");
    expect(priorityNote("claude", undefined, [], false, out)).toContain("Ningún motor está disponible");
    expect(priorityNote("codex", "codex", [], true, ok)).toContain("sin respaldo");
  });

  it("cannot pick an engine that is switched off, and moves the priority when the chosen one is switched off", () => {
    const off = { ...fixtureSnapshot, settings: { ...fixtureSnapshot.settings, primary: "claude" as const, codexEnabled: false } };
    const html = renderToStaticMarkup(<AIGroup initialSnapshot={off} initialClaude={null} />);
    expect(html).toContain("Apagado");
    expect(html).toMatch(/data-provider="codex" data-chosen="false"[^>]*disabled/);
    const settings = { ...fixtureSnapshot.settings, mode: "automatic" as const, primary: "claude" as const, fallbackOrder: ["claude", "codex", "antigravity"] as ProviderId[], creationOrder: ["claude", "antigravity", "codex"] as ProviderId[] };
    expect(settingsAfterToggle(settings, "claude", false)).toEqual({ claudeEnabled: false, primary: "codex", fallbackOrder: ["codex", "claude", "antigravity"], creationOrder: ["antigravity", "claude", "codex"] });
    expect(settingsAfterToggle(settings, "codex", false)).toEqual({ codexEnabled: false });
    expect(settingsAfterToggle(settings, "codex", true)).toEqual({ codexEnabled: true });
    expect(settingsAfterToggle({ ...settings, mode: "claude" }, "claude", false)).toMatchObject({ claudeEnabled: false, mode: "automatic", primary: "codex" });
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

  it("tells apart how an engine does for Charla and for Construir, which can pause an engine the chat still uses", () => {
    const snapshot: AISnapshot = { ...fixtureSnapshot, agents: { codex: { retryAt: futureIso, lastError: "auth" }, antigravity: { retryAt: new Date(Date.now() - 1_000).toISOString(), lastError: "auth" } } };
    const state = providerVisualState("codex", snapshot, null);
    expect(chatLane(state)).toEqual({ status: "connected", text: state.text });
    expect(buildLane("codex", snapshot, state)).toMatchObject({ status: "warning", text: expect.stringMatching(/^En pausa: sin sesión · reintenta /) });
    expect(buildLane("antigravity", snapshot, providerVisualState("antigravity", snapshot, null))).toEqual({ status: "connected", text: "Disponible" });
    const html = renderToStaticMarkup(<AIGroup initialSnapshot={snapshot} initialClaude={null} />);
    expect(html).toContain("<b>Charla</b>");
    expect(html).toContain("<b>Construir</b>");
    expect(html).toContain("En pausa: sin sesión");
  });

  it("lets OpenAI be linked without opening Ajustes, and keeps the other settings hidden once it is", () => {
    const unlinked: AISnapshot = { ...fixtureSnapshot, codex: { ...fixtureSnapshot.codex, connected: false } };
    expect(renderToStaticMarkup(<AIGroup initialSnapshot={unlinked} initialClaude={null} />)).toContain("Conectar");
    const linked = renderToStaticMarkup(<AIGroup initialSnapshot={fixtureSnapshot} initialClaude={null} />);
    expect(linked).not.toContain("Conectar");
    expect(linked).not.toContain("Desvincular");
    expect(linked).toContain("Ajustes");
  });

  it("shows the limits of every engine without opening anything", () => {
    const html = renderToStaticMarkup(<AIGroup initialSnapshot={fixtureSnapshot} initialClaude={null} />);
    expect(html.match(/class="ai-limits"/g)).toHaveLength(3);
    expect(html).toContain("Límite de sesión (5 h)");
    expect(html).toContain("Límite semanal");
    expect(html).not.toContain("Actualizar límites");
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
