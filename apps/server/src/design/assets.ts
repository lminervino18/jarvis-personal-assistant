import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder with the fonts and the guides: next to `dist` in the image, next to `src` while developing. */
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

export const FONT_FAMILIES = {
  Fraunces: { files: ["Fraunces-400.ttf", "Fraunces-600.ttf"], kind: "serif" },
  Inter: { files: ["Inter-400.ttf", "Inter-500.ttf", "Inter-700.ttf"], kind: "sans" },
  Poppins: { files: ["Poppins-Regular.ttf", "Poppins-SemiBold.ttf", "Poppins-Bold.ttf"], kind: "sans" },
  "Bebas Neue": { files: ["BebasNeue-Regular.ttf"], kind: "display" },
  "DM Serif Display": { files: ["DMSerifDisplay-Regular.ttf"], kind: "serif" },
} as const;

export type FontFamily = keyof typeof FONT_FAMILIES;

export const FONT_NAMES = Object.keys(FONT_FAMILIES) as FontFamily[];

export const FONT_FILES: string[] = Object.values(FONT_FAMILIES).flatMap((family) => [...family.files]);

export const isFontFamily = (value: string): value is FontFamily => value in FONT_FAMILIES;
