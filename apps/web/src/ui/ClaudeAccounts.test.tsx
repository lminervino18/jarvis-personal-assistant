import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { accountName, accountsNote, accountState, ClaudeAccounts, orderWithFirst, type ClaudeAccountView } from "./ClaudeAccounts.js";

const later = new Date(Date.now() + 3 * 3_600_000).toISOString();
const original: ClaudeAccountView = { id: "original", enabled: true, email: "owner@example.test", plan: "pro", inUse: false };
const team: ClaudeAccountView = { id: "aaaaaaaaaaaa", enabled: true, email: "team@example.test", plan: "team", org: "Example Org", inUse: true };

describe("Claude accounts", () => {
  it("shows every account as a tile with its plan, a switch, and Quitar only for linked ones", () => {
    const html = renderToStaticMarkup(<ClaudeAccounts data={{ accounts: [team, original] }} onChange={() => {}} />);
    expect(html).toContain("team@example.test");
    expect(html).toContain("Team · En uso");
    expect(html).toContain("Pro · Disponible");
    expect(html.match(/role="switch"/g)).toHaveLength(2);
    expect(html.match(/>Quitar</g)).toHaveLength(1);
    expect(html).toContain('data-chosen="true"');
    expect(html).toContain("Agregar cuenta");
    expect(html).toContain("Si se queda sin cuota, pasa sola a owner@example.test.");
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
    expect(accountState({ id: "original", enabled: false, inUse: false }).text).toBe("Apagada");
    expect(accountsNote([{ id: "original", enabled: true, inUse: true }])).toBeUndefined();
  });
});
