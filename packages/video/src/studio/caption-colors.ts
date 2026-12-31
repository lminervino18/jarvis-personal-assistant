import type { Scene, StudioPalette } from "@jarvis/contracts";
import { contrastRatio, resolveColor } from "./track.js";

const MIN_CONTRAST = 4.5;
const PLATE_CONTRAST = 7;
const LIGHT = "#ffffff";
const DARK = "#1d1916";

/** The colors of captions with no plate: light over a dark background and dark over a light one, with the accent only where it reads. */
export function captionColors(background: Scene["background"], palette: StudioPalette): { text: string; accent: string; dark: boolean } {
  const behind = background.colors.map((color) => resolveColor(color, palette));
  const worst = (color: string) => Math.min(...behind.map((other) => contrastRatio(color, other)));
  const dark = worst(DARK) > worst(LIGHT);
  const text = dark ? DARK : LIGHT;
  const accent = resolveColor("accent", palette);
  return { text, accent: worst(accent) >= MIN_CONTRAST ? accent : text, dark };
}

/** The color of the plate behind white captions: the darkest one of the brand, so it does not look foreign, or a near black when none is dark enough. */
export function plateColor(palette: StudioPalette): string {
  const darkest = Object.values(palette).toSorted((a, b) => contrastRatio(LIGHT, b) - contrastRatio(LIGHT, a))[0]!;
  return contrastRatio(LIGHT, darkest) >= PLATE_CONTRAST ? darkest : DARK;
}
