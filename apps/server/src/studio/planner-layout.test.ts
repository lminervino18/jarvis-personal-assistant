import { StudioPlan, StudioRequest } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { PROVISIONAL_STYLE } from "./plan.js";
import { planVideo } from "./planner.js";

const written = (format: string) => ({
  title: "Reel",
  format,
  style: PROVISIONAL_STYLE,
  scenes: [{ id: "uno", name: "Uno", durationMs: 3000, layers: [{ id: "t", type: "text", text: "Hola a todos", size: 9, y: 0.4, reveal: "pop", revealMs: 2000 }] }],
  audio: { voice: "none", sfx: false },
  captions: { enabled: false, position: "bottom" },
});
const planned = async (format: "vertical" | "horizontal", previous?: StudioPlan) => {
  const request = StudioRequest.parse({ request: "Un reel", format });
  const { plan } = await planVideo({ complete: async () => JSON.stringify(written(format)) }, { request, attachments: [], signal: new AbortController().signal, ...(previous ? { previous: { plan: previous, instruction: "otro título", keep: [] } } : {}) });
  return plan.captions.position;
};

describe("the layout of a new video", () => {
  it("is always the one of an ad when it is vertical, whatever the model wrote", async () => {
    expect(await planned("vertical")).toBe("top");
    expect(await planned("horizontal")).toBe("bottom");
  });

  it("stays as it was in a video made before the rule", async () => {
    expect(await planned("vertical", StudioPlan.parse(written("vertical")))).toBe("bottom");
  });
});
