import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppStatusGroup, ago, attemptsLine, plainTitle, summarize, type AppStatusData, type RunView } from "./AppStatusGroup.js";

const now = new Date("2026-12-21T12:00:00Z");
const run = (over: Partial<RunView> = {}): RunView => ({
  id: 1,
  attempt: 1,
  number: 57,
  sha: "0123456",
  title: "feat(ios): add the widget",
  branch: "main",
  state: "searching",
  url: "https://github.com/x/y/actions/runs/1",
  startedAt: "2026-12-21T11:40:00Z",
  updatedAt: "2026-12-21T11:41:00Z",
  jobs: [{ name: "Pruebas en el simulador", state: "searching", since: "2026-12-21T11:40:00Z" }],
  ...over,
});
const data = (over: Partial<AppStatusData> = {}): AppStatusData => ({ checkedAt: now.toISOString(), iphone: { runs: [run()] }, checks: { runs: [] }, githubConnected: false, ...over });

describe("summarize", () => {
  it("says it is waiting for a Mac and since when, with the steps", () => {
    const summary = summarize(data(), now);
    expect(summary).toMatchObject({ stage: "searching", title: "Esperando una Mac", tone: "orange" });
    expect(summary.detail).toContain("hace 20 min");
    expect(summary.steps.map((step) => [step.label, step.state])).toEqual([
      ["Esperar una Mac", "current"],
      ["Probar el cambio", "todo"],
      ["Listo", "todo"],
    ]);
  });

  it("follows the change through testing, signing and done", () => {
    expect(summarize(data({ iphone: { runs: [run({ state: "testing" })] } }), now).title).toBe("Probando tu cambio");
    const passed = run({ state: "passed" });
    const signing = summarize(data({ githubConnected: true, iphone: { runs: [passed] }, testflight: { runs: [run({ state: "testing", startedAt: "2026-12-21T11:50:00Z" })] } }), now);
    expect(signing).toMatchObject({ stage: "signing", title: "Firmando para TestFlight" });
    expect(signing.steps.map((step) => step.label)).toContain("Firmar para TestFlight");
    const done = summarize(data({ githubConnected: true, iphone: { runs: [passed] }, testflight: { runs: [run({ state: "passed", startedAt: "2026-12-21T11:50:00Z" })] } }), now);
    expect(done).toMatchObject({ stage: "done", title: "Todo al día", tone: "green" });
    expect(done.detail).toContain("se firmó");
  });

  it("never says it was signed before the signing ran", () => {
    const passed = run({ state: "passed", updatedAt: "2026-12-21T11:55:00Z" });
    const waiting = summarize(data({ githubConnected: true, iphone: { runs: [passed] }, testflight: { runs: [run({ state: "passed", startedAt: "2026-12-21T09:00:00Z" })] } }), now);
    expect(waiting).toMatchObject({ stage: "signing", title: "Preparando la firma" });
    const old = summarize(data({ githubConnected: true, iphone: { runs: [run({ state: "passed", updatedAt: "2026-12-21T09:00:00Z" })] }, testflight: { runs: [run({ state: "passed", startedAt: "2026-12-20T09:00:00Z" })] } }), now);
    expect(old.detail).not.toContain("se firmó");
    const unreadable = summarize(data({ githubConnected: true, iphone: { runs: [passed] }, testflight: { runs: [], trouble: "limit" } }), now);
    expect(unreadable.detail).not.toContain("se firmó");
    const cancelled = summarize(data({ githubConnected: true, iphone: { runs: [passed] }, testflight: { runs: [run({ state: "cancelled", startedAt: "2026-12-21T11:50:00Z" })] } }), now);
    expect(cancelled.title).toBe("No se pudo firmar");
  });

  it("says what failed in plain words", () => {
    expect(summarize(data({ iphone: { runs: [run({ state: "failed" })] } }), now)).toMatchObject({ stage: "failed", title: "Las pruebas no pasaron", tone: "red", retry: true });
    const unsigned = summarize(data({ githubConnected: true, iphone: { runs: [run({ state: "passed" })] }, testflight: { runs: [run({ state: "failed", startedAt: "2026-12-21T11:50:00Z" })] } }), now);
    expect(unsigned.title).toBe("No se pudo firmar");
  });

  it("tells when another provider took over and with what it tried", () => {
    const attempts = [
      { provider: "github" as const, sha: "0123456", at: now.toISOString(), note: "falló" },
      { provider: "azure" as const, sha: "0123456", at: now.toISOString(), note: "pedido a Azure Pipelines" },
    ];
    const status = data({ attempts, iphone: { runs: [run({ state: "failed" })] } });
    expect(summarize(status, now)).toMatchObject({ stage: "testing", title: "Probando con Azure", tone: "cyan" });
    expect(summarize(status, now).retry).toBeUndefined();
    expect(attemptsLine(status)).toBe("Probé con: GitHub Actions (falló) → Azure Pipelines (pedido).");
    expect(attemptsLine(data())).toBeUndefined();
  });

  it("explains when there is nothing or GitHub cannot be read", () => {
    expect(summarize(data({ iphone: { runs: [] } }), now).title).toBe("Sin cambios en la app");
    expect(summarize(data({ iphone: { runs: [], trouble: "limit" } }), now).detail).toContain("limitó");
  });
});

describe("AppStatusGroup", () => {
  it("shows one card with the answer, the change in plain words and a way to GitHub", () => {
    const html = renderToStaticMarkup(<AppStatusGroup initialStatus={data()} />);
    expect(html).toContain("Esperando una Mac");
    expect(html).toContain("Add the widget");
    expect(html).toContain("Esperar una Mac");
    expect(html).toContain("Ver en GitHub");
    expect(html).not.toContain("feat(ios)");
    expect(html).toContain("Conectá GitHub");
  });

  it("says when there was no Mac and that it retries by itself, or that it is already retrying", () => {
    const noMac = summarize(data({ iphone: { runs: [run({ state: "failed", noMac: true, attempt: 2 })] } }), now);
    expect(noMac).toMatchObject({ title: "No había una Mac libre", tone: "orange", retry: true });
    expect(noMac.detail).toContain("Se reintenta solo");
    const again = summarize(data({ iphone: { runs: [run({ state: "searching", attempt: 2 })] } }), now);
    expect(again.detail).toContain("Es el intento 2");
    expect(again.retry).toBeUndefined();
    expect(summarize(data({ iphone: { runs: [run({ state: "testing", attempt: 3 })] } }), now).title).toBe("Reintentando las pruebas");
  });

  it("does not promise a retry for tests someone cancelled", () => {
    const cancelled = summarize(data({ iphone: { runs: [run({ state: "cancelled" })] } }), now);
    expect(cancelled.title).toBe("Se cortaron las pruebas");
    expect(cancelled.detail).not.toContain("Se reintenta solo");
  });

  it("offers Reintentar only when it failed, and no list of old versions or steps once all is done", () => {
    const failed = renderToStaticMarkup(<AppStatusGroup initialStatus={data({ iphone: { runs: [run({ state: "failed" })] } })} />);
    expect(failed).toContain("Reintentar ahora");
    const done = renderToStaticMarkup(<AppStatusGroup initialStatus={data({ iphone: { runs: [run({ state: "passed" }), run({ number: 56, state: "failed" })] } })} />);
    expect(done).toContain("Todo al día");
    expect(done).not.toContain("Reintentar");
    expect(done).not.toContain("project-steps");
    expect(done).not.toContain("Versiones anteriores");
    expect(done).not.toContain("Ver en GitHub");
  });

  it("formats time and titles", () => {
    expect(ago("2026-12-21T11:59:50Z", now)).toBe("recién");
    expect(ago("2026-12-21T09:00:00Z", now)).toBe("hace 3 h");
    expect(plainTitle("fix: arreglo")).toBe("Arreglo");
    expect(plainTitle("")).toBe("Cambio de la app");
  });
});
