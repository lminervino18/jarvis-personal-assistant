import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { accountName, accountsNote, accountState, ClaudeAccounts, orderWithFirst, type ClaudeAccountView } from "./ClaudeAccounts.js";

const later = new Date(Date.now() + 3 * 3_600_000).toISOString();
const original: ClaudeAccountView = { id: "original", enabled: true, email: "owner@example.test", plan: "pro", inUse: false };
const team: ClaudeAccountView = { id: "aaaaaaaaaaaa", enabled: true, email: "team@example.test", plan: "team", org: "Example Org", inUse: true };

describe("Claude accounts", () => {
  it("gives every account the same card with the same three actions, whatever its state", () => {
    const off = { ...original, id: "bbbbbbbbbbbb", email: "una.cuenta.con.un.nombre.muy.largo@example.test", enabled: false };
    const html = renderToStaticMarkup(<ClaudeAccounts data={{ accounts: [team, original, off] }} onChange={() => {}} />);
    expect(html).toContain("team@example.test");
    expect(html).toContain("Team · En uso");
    expect(html).toContain("Pro · Disponible");
    expect(html).toContain("Pro · Desactivada");
    const cards = html.match(/<li class="ai-account-card"[^]*?<\/li>/g) ?? [];
    expect(cards).toHaveLength(3);
    for (const card of cards) expect(card.match(/class="ai-account-action"/g)).toHaveLength(3);
    expect(cards[0]).toMatch(/aria-pressed="true"[^>]*disabled=""[^>]*>Priorizada</);
    expect(cards[0]).toContain(">Desactivar<");
    expect(cards[1]).toMatch(/aria-pressed="false"[^>]*>Priorizar</);
    expect(cards[1]).toMatch(/title="La cuenta original no se quita desde acá" disabled=""[^>]*>Quitar</);
    expect(cards[2]).toContain(">Activar<");
    expect(cards[2]).toMatch(/aria-label="Quitar una.cuenta[^"]*"[^>]*>Quitar</);
    expect(html).not.toContain('role="switch"');
    expect(html).toContain("Agregar cuenta");
    expect(html).toContain("Si se queda sin cuota, pasa sola a owner@example.test.");
  });

  it("never lets the only active account be switched off", () => {
    const html = renderToStaticMarkup(<ClaudeAccounts data={{ accounts: [team, { ...original, enabled: false }] }} onChange={() => {}} />);
    expect(html).toMatch(/title="Es la única cuenta activa" disabled=""[^>]*>Desactivar</);
  });

  it("says when the chosen account rests and another one works in its place", () => {
    const resting = { ...team, inUse: false, resting: { until: later, reason: "quota" as const } };
    const working = { ...original, inUse: true };
    expect(accountState(resting)).toMatchObject({ exhausted: true });
    expect(accountState(resting).text).toMatch(/^Team · Sin cuota · vuelve /);
    expect(accountsNote([resting, working])).toBe("team@example.test no tiene cuota: owner@example.test trabaja en su lugar hasta que vuelva.");
    expect(accountsNote([resting, { ...working, inUse: false, resting: { until: later, reason: "login" } }])).toBe("Ninguna cuenta de Claude puede trabajar ahora: el trabajo pasa a los otros motores prendidos.");
  });

  it("puts the picked account first and switches it on, keeping the rest in place", () => {
    const off = { ...original, enabled: false };
    expect(orderWithFirst([team, off], "original")).toEqual([{ id: "original", enabled: true }, { id: "aaaaaaaaaaaa", enabled: true }]);
  });

  it("names the original account even before its email is known", () => {
    expect(accountName({ id: "original", enabled: true, inUse: true })).toBe("Cuenta original");
    expect(accountState({ id: "original", enabled: false, inUse: false }).text).toBe("Desactivada");
    expect(accountsNote([{ id: "original", enabled: true, inUse: true }])).toBeUndefined();
  });
});
