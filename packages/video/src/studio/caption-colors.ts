import type { Scene, StudioPalette } from "@jarvis/contracts";
import { contrastRatio, resolveColor } from "./track.js";

const MIN_CONTRAST = 4.5;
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
