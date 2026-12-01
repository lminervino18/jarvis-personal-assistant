import { describe, expect, it } from "vitest";
import { contentSecurityPolicy } from "./security.js";

describe("content security policy", () => {
  it("lets the app frame the public domain, for Publicaciones previews, only when there is one", () => {
    expect(contentSecurityPolicy("https://j.example.test")).toContain("frame-src https://www.youtube-nocookie.com https://www.youtube.com;");
    expect(contentSecurityPolicy("https://j.example.test", "https://p.example.test")).toContain("frame-src https://www.youtube-nocookie.com https://www.youtube.com https://p.example.test;");
    expect(contentSecurityPolicy("https://j.example.test", "https://p.example.test")).toContain("frame-ancestors 'none'");
  });
});
