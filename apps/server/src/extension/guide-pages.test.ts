import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { PageStore } from "../pages/page-store.js";
import { retireGuidePages } from "./guide-pages.js";

const NOW = new Date("2026-12-21T12:00:00Z");

describe("retireGuidePages", () => {
  it("takes down the guides that were published as pages and leaves every other page alone", () => {
    const store = new PageStore(openMigratedDatabase(":memory:"));
    for (const slug of ["guia-extension-jarvis", "guia-grabador-de-reuniones"]) store.create({ slug, title: slug, brief: "Guía paso a paso de instalación de las extensiones de Chrome" }, NOW);
    store.create({ slug: "cena", title: "cena", brief: "x" }, NOW);
    retireGuidePages(store);
    expect(store.get("guia-extension-jarvis")).toBeUndefined();
    expect(store.get("guia-grabador-de-reuniones")).toBeUndefined();
    expect(store.get("cena")).toBeDefined();
    retireGuidePages(store);
  });

  it("keeps a page of the owner that happens to use the same address", () => {
    const store = new PageStore(openMigratedDatabase(":memory:"));
    store.create({ slug: "guia-extension-jarvis", title: "mía", brief: "una guía que escribí yo" }, NOW);
    retireGuidePages(store);
    expect(store.get("guia-extension-jarvis")).toBeDefined();
  });
});
