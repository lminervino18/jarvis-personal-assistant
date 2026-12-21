import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppStatusGroup, ago, runDetail, type AppStatusData, type RunView } from "./AppStatusGroup.js";

const now = new Date("2026-12-21T12:00:00Z");
const run: RunView = {
  number: 57,
  sha: "0123456",
  title: "feat(ios): widget",
  branch: "main",
  state: "searching",
  url: "https://github.com/x/y/actions/runs/1",
  startedAt: "2026-12-21T11:40:00Z",
  updatedAt: "2026-12-21T11:41:00Z",
  jobs: [{ name: "Pruebas en el simulador", state: "searching", since: "2026-12-21T11:40:00Z" }],
};
const data: AppStatusData = { checkedAt: now.toISOString(), iphone: { runs: [run] }, checks: { runs: [] }, githubConnected: false };

describe("AppStatusGroup", () => {
  it("says a change is searching for a Mac and since when", () => {
    expect(runDetail(run, now)).toBe("Buscando una Mac desde hace 20 min");
    const html = renderToStaticMarkup(<AppStatusGroup initialStatus={data} />);
    expect(html).toContain("feat(ios): widget");
    expect(html).toContain("#57");
    expect(html).toContain("Conectá GitHub");
  });

  it("says how a finished run ended", () => {
    expect(runDetail({ ...run, state: "passed", jobs: [] }, now)).toBe("Listo hace 19 min");
    expect(runDetail({ ...run, state: "failed", jobs: [] }, now)).toBe("Falló hace 19 min");
    expect(runDetail({ ...run, state: "testing", jobs: [] }, now)).toBe("Probando · empezó hace 20 min");
  });

  it("shows the signing list only when GitHub is connected and says when there is nothing", () => {
    expect(renderToStaticMarkup(<AppStatusGroup initialStatus={{ ...data, iphone: { runs: [] } }} />)).toContain("Ningún cambio de la app esperó pruebas");
    expect(renderToStaticMarkup(<AppStatusGroup initialStatus={data} />)).not.toContain("Firma y TestFlight");
    expect(renderToStaticMarkup(<AppStatusGroup initialStatus={{ ...data, testflight: { runs: [] }, githubConnected: true }} />)).toContain("Firma y TestFlight");
  });

  it("says why a list is missing instead of showing it empty", () => {
    const html = renderToStaticMarkup(<AppStatusGroup initialStatus={{ ...data, iphone: { runs: [], trouble: "limit" } }} />);
    expect(html).toContain("GitHub limitó las consultas");
    expect(html).not.toContain("Ningún cambio de la app");
  });

  it("tells how long ago", () => {
    expect(ago("2026-12-21T11:59:50Z", now)).toBe("recién");
    expect(ago("2026-12-21T09:00:00Z", now)).toBe("hace 3 h");
    expect(ago("2026-12-19T12:00:00Z", now)).toBe("hace 2 d");
  });
});
