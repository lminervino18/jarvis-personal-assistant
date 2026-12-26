import { describe, expect, it } from "vitest";
import { PERMISSIONS_POLICY, applySecurityHeaders, contentSecurityPolicy } from "./security.js";

describe("content security policy", () => {
  it("lets the app frame the public domain, for Creaciones previews, only when there is one", () => {
    expect(contentSecurityPolicy("https://j.example.test")).toContain("frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com;");
    expect(contentSecurityPolicy("https://j.example.test", "https://p.example.test")).toContain("frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com https://p.example.test;");
    expect(contentSecurityPolicy("https://j.example.test", "https://p.example.test")).toContain("frame-ancestors 'none'");
  });

  it("loads map tiles from OpenStreetMap and product photos from Mercado Libre only, and lets only the app itself ask where the browser is", () => {
    const imgSrc = contentSecurityPolicy("https://j.example.test").split("; ").find((part) => part.startsWith("img-src"));
    expect(imgSrc).toBe("img-src 'self' data: blob: https://i.ytimg.com https://tile.openstreetmap.org https://http2.mlstatic.com");
    expect(PERMISSIONS_POLICY).toContain("geolocation=(self)");
    expect(PERMISSIONS_POLICY).toContain("camera=()");
  });

  it("keeps the policy a route already chose", () => {
    const headers = new Map<string, string>([["Content-Security-Policy", "sandbox"]]);
    const reply = { hasHeader: (name: string) => headers.has(name), header: (name: string, value: string) => headers.set(name, value) };
    applySecurityHeaders(reply as never, "https://j.example.test");
    expect(headers.get("Content-Security-Policy")).toBe("sandbox");
  });
});
