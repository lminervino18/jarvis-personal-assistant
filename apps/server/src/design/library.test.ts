import { DESIGN_STYLE_IDS } from "@jarvis/contracts";
import { Resvg } from "@resvg/resvg-js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StudioFont } from "@jarvis/contracts";
import { fontCatalog, FONT_FILES, fontsDir } from "./assets.js";
import { expandFonts } from "./html-fonts.js";
import { lint } from "./lint.js";
import { missingGlyphs } from "./cmap.js";
import { styleCards } from "./styles.js";

const SPANISH = "ÁÉÍÓÚáéíóúÑñÜü¿¡«»—…º€ Ñandú ágil, ¿qué?";

describe("font library", () => {
  it("writes Spanish in every family", () => {
    for (const font of fontCatalog()) expect(missingGlyphs(font.name, SPANISH), font.name).toEqual([]);
  });

  it("draws every family with its own letters, not a substitute", () => {
    const draw = (family: string) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="120"><text x="10" y="80" font-family="${family}" font-size="64">Ñandú Rewind 1990</text></svg>`;
      return new Resvg(svg, { font: { fontFiles: FONT_FILES().map((file) => join(fontsDir(), file)), loadSystemFonts: false, defaultFontFamily: "Inter" } }).render().asPng();
    };
    const missing = draw("Familia Que No Existe");
    for (const font of fontCatalog()) {
      if (font.name === "Inter") continue;
      expect(Buffer.compare(draw(font.name), missing), font.name).not.toBe(0);
    }
  });

  it("has styles that point to installed fonts and to real styles", () => {
    const names = new Set(fontCatalog().map((font) => font.name));
    const cards = styleCards();
    expect(cards.map((card) => card.id).sort()).toEqual([...DESIGN_STYLE_IDS].sort());
    for (const card of cards) {
      for (const pair of card.fonts) {
        expect(names.has(pair.display), `${card.id}: ${pair.display}`).toBe(true);
        expect(names.has(pair.body), `${card.id}: ${pair.body}`).toBe(true);
      }
      for (const id of card.mixWith) expect(DESIGN_STYLE_IDS).toContain(id);
    }
  });

  it("offers the same families to the videos", () => {
    expect([...StudioFont.options].sort()).toEqual(fontCatalog().map((font) => font.name).sort());
  });

  it("keeps the generated video font library in sync with the catalog", () => {
    const source = readFileSync(join(import.meta.dirname, "../../../../packages/video/src/studio/font-library.ts"), "utf8");
    for (const font of fontCatalog()) {
      expect(source, font.name).toContain(JSON.stringify(font.name));
      for (const file of font.files) expect(source, file).toContain(`/fonts/${file}"`);
    }
  });

  it("embeds the families asked for in a page", () => {
    const { html, notes } = expandFonts('<html><head><fuentes usar="Sora:400,800;Newsreader:400i;Inventada:400"/></head><body style="font-family:Sora">Hola</body></html>');
    expect(html).toContain("@font-face");
    expect(html).toContain("data:font/ttf;base64,");
    expect(html).not.toContain("<fuentes");
    expect(notes.join(" ")).toMatch(/Inventada/);
  });
});

describe("lint", () => {
  const svg = (body: string, size = [1080, 1350]) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size[0]} ${size[1]}">${body}</svg>`;
  it("flags a font that cannot write the text and unknown fonts", () => {
    const warnings = lint({ svg: svg(`<text x="80" y="300" font-family="Caveat" font-size="80" fill="#DDDDDD">Vamos → ya</text><text x="80" y="500" font-family="Zzz" font-size="60" fill="#000">Hola</text>`), canvas: { width: 1080, height: 1350 }, brand: undefined, bounds: undefined });
    const text = warnings.join(" ");
    expect(text).toMatch(/→/);
    expect(text).toMatch(/Zzz/);
  });
});

describe("lint units and transforms", () => {
  it("reads sizes with px and skips transformed text for margins", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350"><text x="540px" y="600" font-family="Sora" font-size="48px" fill="#111">Hola</text><g transform="rotate(-8 100 100)"><text x="5" y="100" font-family="Sora" font-size="60" fill="#111">Torcido</text></g></svg>`;
    const warnings = lint({ svg, canvas: { width: 1080, height: 1350 }, brand: undefined, bounds: undefined }).join(" ");
    expect(warnings).not.toMatch(/16px/);
    expect(warnings).not.toMatch(/4% del borde/);
  });
});
