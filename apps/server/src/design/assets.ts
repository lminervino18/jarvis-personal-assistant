import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder with the fonts, the guides and the styles: next to `dist` in the image, next to `src` while developing. */
export function designAssetsDir(): string {
  let here = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(here, "design-assets");
    if (existsSync(join(candidate, "fonts"))) return candidate;
    here = dirname(here);
  }
  throw new Error("design-assets folder not found");
}

export const fontsDir = (): string => join(designAssetsDir(), "fonts");

export interface FontEntry {
  name: string;
  category: string;
  tags: string[];
  uses: string[];
  pairWith: string[];
  avoid: string;
  weights: number[];
  italic: boolean;
  license: string;
  source: string;
  spanish: boolean;
  files: string[];
}

let catalog: FontEntry[] | undefined;

export function fontCatalog(): FontEntry[] {
  catalog ??= (JSON.parse(readFileSync(join(fontsDir(), "catalog.json"), "utf8")) as { families: FontEntry[] }).families;
  return catalog;
}

export const FONT_NAMES = (): string[] => fontCatalog().map((font) => font.name);

export const FONT_FILES = (): string[] => fontCatalog().flatMap((font) => font.files);

export function fontEntry(name: string): FontEntry | undefined {
  const wanted = name.trim().toLowerCase();
  return fontCatalog().find((font) => font.name.toLowerCase() === wanted);
}

export const isFontFamily = (value: string): boolean => fontEntry(value) !== undefined;
