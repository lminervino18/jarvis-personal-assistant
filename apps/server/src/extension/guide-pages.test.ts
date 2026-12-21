import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { PageStore } from "../pages/page-store.js";
import { ensureGuidePages } from "./guide-pages.js";

const NOW = new Date("2026-12-21T12:00:00Z");

describe("ensureGuidePages", () => {
  it("publishes both guides as pages that do not expire, with links to the JARVIS origin and no scripts", () => {
    const store = new PageStore(openMigratedDatabase(":memory:"));
    ensureGuidePages(store, "https://jarvis.example.test/", true, NOW);
    const owner = store.require("guia-extension-jarvis");
    const juan = store.require("guia-grabador-de-reuniones");
    expect([owner.status, owner.expiresAt, juan.status, juan.expiresAt]).toEqual(["ready", null, "ready", null]);
    expect(juan.html).toContain("https://jarvis.example.test/extension/zip/reuniones");
    expect(juan.html).not.toContain("/extension/zip/jarvis");
    expect(juan.html).not.toContain("<script");
    expect(owner.html).toContain("https://jarvis.example.test/extension/zip/jarvis");
  });

  it("leaves an unchanged page alone and refreshes one whose text changed, keeping it pinned", () => {
    const store = new PageStore(openMigratedDatabase(":memory:"));
    ensureGuidePages(store, "https://a.example.test", true, NOW);
    const version = store.require("guia-extension-jarvis").version;
    ensureGuidePages(store, "https://a.example.test", true, new Date("2026-12-22T12:00:00Z"));
    expect(store.require("guia-extension-jarvis").version).toBe(version);
    ensureGuidePages(store, "https://b.example.test", true, new Date("2026-12-23T12:00:00Z"));
    const page = store.require("guia-extension-jarvis");
    expect(page.version).toBe(version + 1);
    expect(page.expiresAt).toBeNull();
  });

  it("pins a guide that was left with an expiry, and shows no download when there are no files", () => {
    const store = new PageStore(openMigratedDatabase(":memory:"));
    ensureGuidePages(store, "https://a.example.test", false, NOW);
    const page = store.require("guia-extension-jarvis");
    expect(page.html).toContain("La descarga no está disponible");
    expect(page.html).not.toContain("<script");
    store.setExpiry(page.id, "2026-12-28T12:00:00.000Z");
    ensureGuidePages(store, "https://a.example.test", false, NOW);
    expect(store.require("guia-extension-jarvis").expiresAt).toBeNull();
  });
});
