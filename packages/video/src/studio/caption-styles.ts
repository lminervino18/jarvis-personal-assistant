import type { CaptionStyle } from "@jarvis/contracts";
import type { CSSProperties } from "react";
import type { CaptionWord } from "./captions.js";

interface CaptionColors {
  text: string;
  accent: string;
  dark: boolean;
}

/** What a caption style is drawn from: `plate` is the color behind the text when the caption needs one. */
export interface CaptionLook {
  style: CaptionStyle;
  size: number;
  colors: CaptionColors;
  plate?: string;
  fonts: { display: string; body: string };
  maxWidth: number;
}

const MIN_KEY_LETTERS = 7;
/** The warm white of film subtitles. */
const FILM_WHITE = "#fff1cc";
const QUIET = new Set<CaptionStyle>(["editorial", "premium", "cine", "accent"]);
const BODY_FONT = new Set<CaptionStyle>(["editorial", "cine"]);
const WEIGHTS: Record<CaptionStyle, number> = { bold: 800, clean: 700, karaoke: 800, editorial: 400, word: 800, accent: 700, premium: 500, cine: 500 };
const SIZES: Partial<Record<CaptionStyle, number>> = { editorial: 0.84, premium: 0.88, cine: 0.8 };
const letters = (word: string) => word.replace(/[^\p{L}\p{N}]/gu, "");

/** The word a caption leans on: a figure, or the longest word when it is long enough to carry meaning. */
export function keyWord(words: CaptionWord[]): number {
  const figure = words.findIndex((word) => /\p{N}/u.test(word.text));
  if (figure >= 0) return figure;
  const lengths = words.map((word) => letters(word.text).length);
  const longest = Math.max(...lengths);
  return longest >= MIN_KEY_LETTERS ? lengths.indexOf(longest) : -1;
}

/** Whether the caption of this style comes in with a little jump or only fades in. */
export const jumpsIn = (style: CaptionStyle): boolean => !QUIET.has(style);

function outline(style: CaptionStyle, size: number, dark: boolean): CSSProperties {
  if (dark) return {};
  const soft = { textShadow: `0 ${size * 0.03}px ${size * 0.16}px rgba(0,0,0,0.85), 0 0 ${size * 0.5}px rgba(0,0,0,0.55)` };
  if (style === "editorial" || style === "premium" || style === "cine") return soft;
  return { textShadow: `0 ${size * 0.05}px ${size * 0.3}px rgba(0,0,0,0.85), 0 0 ${size * 0.08}px rgba(0,0,0,0.9)`, WebkitTextStroke: `${Math.max(1.5, size * 0.035)}px rgba(0,0,0,0.55)`, paintOrder: "stroke fill" };
}

/** How the whole caption looks. */
export function captionBox({ style, size, colors, plate, fonts, maxWidth }: CaptionLook): CSSProperties {
  const fontSize = size * (SIZES[style] ?? 1);
  return {
    fontFamily: `"${BODY_FONT.has(style) ? fonts.body : fonts.display}", sans-serif`,
    fontWeight: plate && WEIGHTS[style] === 800 ? 700 : WEIGHTS[style],
    fontSize,
    ...(style === "premium" ? { letterSpacing: "0.045em" } : {}),
    ...(plate ? { background: plate, borderRadius: size * 0.42, padding: `${size * 0.26}px ${size * 0.55}px`, width: "fit-content", maxWidth } : outline(style, size, colors.dark)),
  };
}

/** How one word looks at a moment of the voice: `said` once its turn came, `active` while it sounds, `key` when the caption leans on it. */
export function captionWord({ style, size, colors, plate }: CaptionLook, { said, active, key }: { said: boolean; active: boolean; key: boolean }): CSSProperties {
  switch (style) {
    case "karaoke":
      return { color: active ? colors.accent : colors.text, opacity: said ? 1 : 0.45 };
    case "word":
      return { color: active ? colors.accent : colors.text, opacity: said ? 1 : 0 };
    case "accent":
      return key ? { color: colors.accent, boxShadow: `inset 0 ${-size * 0.09}px 0 ${plate ? colors.text : colors.accent}` } : { color: colors.text };
    case "editorial":
      return { color: colors.text, ...(key ? { fontWeight: 800 } : {}) };
    case "cine":
      return { color: plate || colors.dark ? colors.text : FILM_WHITE };
    case "bold":
      return { color: active ? colors.accent : colors.text };
    default:
      return { color: colors.text };
  }
}
