import { describe, expect, it } from "vitest";
import { z } from "zod";
import { StudioCard, StudioPlan } from "./studio.js";

describe("the studio schemas", () => {
  it.each([["plan", StudioPlan], ["card", StudioCard]])("can be described to the model: %s", (_name, schema) => {
    expect(() => z.toJSONSchema(schema, { io: "input" })).not.toThrow();
    expect(() => z.toJSONSchema(schema)).not.toThrow();
  });
});
