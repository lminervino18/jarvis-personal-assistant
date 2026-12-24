import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FastLaneSwitch, VoiceDiagnosticsGroup, ms, waitOf, type VoiceDiagnosticsData } from "./VoiceDiagnosticsGroup.js";

const empty = { turns: 0, completed: 0, cancelled: 0, heardOnPhone: { n: 0 }, firstText: { n: 0 }, firstAudio: { n: 0 }, transcript: { n: 0 }, endpoint: { n: 0 }, turnDone: { n: 0 }, cancelledBy: {} };
const data: VoiceDiagnosticsData = {
  days: 7,
  calls: { count: 3, minutes: 12.5 },
  lanes: {
    fast: { ...empty, turns: 4, completed: 4, firstText: { n: 4, p50: 310, p95: 420, p99: 420 }, heardOnPhone: { n: 4, p50: 900, p95: 1600, p99: 1600 } },
    main: empty,
  },
};

describe("VoiceDiagnosticsGroup", () => {
  it("shows percentiles per lane and says when a lane has no turns", () => {
    const html = renderToStaticMarkup(<VoiceDiagnosticsGroup initialData={data} />);
    expect(html).toContain("Carril rápido");
    expect(html).toContain("900 ms");
    expect(html).toContain("hasta 1,6 s los más lentos");
    expect(html).toContain("310 ms");
    expect(html).toContain("Todavía no hay turnos en este período.");
    expect(html).toContain("3 llamadas");
  });

  it("prefers what the phone heard, then the generated audio, then the first text", () => {
    expect(waitOf(data.lanes.fast)).toEqual({ typical: 900, slow: 1600 });
    expect(waitOf({ ...data.lanes.fast, heardOnPhone: { n: 0 } })).toEqual({ typical: 310, slow: 420 });
  });

  it("shows the switch on, off and unavailable", () => {
    expect(renderToStaticMarkup(<FastLaneSwitch initialState={{ available: true, enabled: true }} />)).toMatch(/role="switch"[^>]*checked/);
    expect(renderToStaticMarkup(<FastLaneSwitch initialState={{ available: true, enabled: false }} />)).not.toMatch(/checked/);
    const html = renderToStaticMarkup(<FastLaneSwitch initialState={{ available: false, enabled: false }} />);
    expect(html).toContain("disabled");
    expect(html).toContain("falta la clave de Groq");
  });

  it("formats times", () => {
    expect(ms(undefined)).toBe("–");
    expect(ms(999)).toBe("999 ms");
    expect(ms(2450)).toBe("2,5 s");
  });
});
