import { describe, expect, it } from "vitest";
import { ovanteBrand, ovanteLogoSvg } from "./ovante-brand.js";

describe("ovanteBrand", () => {
  it("carries the official palette and fonts, and the logo when it is saved", () => {
    const brand = ovanteBrand("5b1c1a62-4f55-4a0e-9a5b-6f7a2d6c1e11");
    expect(brand).toMatchObject({ name: "Ovante", logoAttachmentId: "5b1c1a62-4f55-4a0e-9a5b-6f7a2d6c1e11", palette: { bg: "#8C6A4F", accent: "#C98A2B" }, fonts: { display: "Fraunces", body: "Inter" } });
    expect(brand.facts.join(" ")).toContain("usala tal cual");
  });

  it("tells the planner to draw the ribbon itself when the file is missing", () => {
    const brand = ovanteBrand(undefined);
    expect(brand.logoAttachmentId).toBeUndefined();
    expect(brand.facts.join(" ")).toContain("path");
  });

  it("draws the logo exactly as approved", () => {
    expect(ovanteLogoSvg("#EFE7DB")).toContain("M0 0L29 0L57.5 60.85L86 0L115 0L158 100L129 100L100.5 39.15L72 100L43 100Z");
  });
});
