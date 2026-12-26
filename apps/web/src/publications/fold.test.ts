import { describe, expect, it } from "vitest";
import { foldVectors, type Publication } from "./api.js";

const file = (id: string, title: string, mediaType: string): Publication => ({ kind: "file", id, title, url: `/f/${id}`, links: [], state: "live", removable: true, mediaType, createdAt: "2026-12-26T10:00:00Z", expiresAt: null, keepable: true });

describe("foldVectors", () => {
  it("makes the SVG part of the PNG with the same name", () => {
    const items = foldVectors([file("1", "flyer.png", "image/png"), file("2", "flyer.svg", "image/svg+xml"), file("3", "solo.svg", "image/svg+xml")]);
    expect(items.map((item) => item.id)).toEqual(["1", "3"]);
    expect(items[0]?.vector?.id).toBe("2");
  });
});
