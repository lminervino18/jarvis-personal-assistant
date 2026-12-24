import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fontEntry, fontsDir } from "./assets.js";
import { fileStyle } from "./cmap.js";

const TAG = /<fuentes\s+usar\s*=\s*["']([^"']*)["']\s*\/?>(?:\s*<\/fuentes>)?/gi;

export interface ExpandedFonts {
  html: string;
  notes: string[];
}

function faces(family: string, spec: string, notes: string[]): string[] {
  const entry = fontEntry(family);
  if (!entry) {
    notes.push(`La tipografía «${family}» no está instalada: no se pudo embeber (mirá design_fonts).`);
    return [];
  }
  const styles = entry.files.map((file) => ({ file, ...fileStyle(file) }));
  const wanted = spec ? spec.split(/[,\s]+/).filter(Boolean) : ["400"];
  const css: string[] = [];
  for (const item of wanted) {
    const italic = item.endsWith("i");
    const weight = Number(italic ? item.slice(0, -1) : item) || 400;
    const pool = styles.filter((style) => style.italic === italic);
    const options = pool.length > 0 ? pool : styles;
    const best = [...options].sort((a, b) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight))[0]!;
    if (best.weight !== weight || best.italic !== italic) notes.push(`${family} ${item}: no existe; se usa ${best.weight}${best.italic ? " itálica" : ""}.`);
    const data = readFileSync(join(fontsDir(), best.file)).toString("base64");
    css.push(`@font-face{font-family:"${entry.name}";font-weight:${weight};font-style:${italic ? "italic" : "normal"};font-display:block;src:url(data:font/ttf;base64,${data}) format("truetype")}`);
  }
  return css;
}

/** Replaces `<fuentes usar="Sora:400,800;Newsreader:400,400i"/>` with the fonts themselves, embedded, so the page looks the same anywhere. */
export function expandFonts(html: string): ExpandedFonts {
  const notes: string[] = [];
  const out = html.replace(TAG, (_whole, list: string) => {
    const css = list
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .flatMap((part) => {
        const [family = "", spec = ""] = part.split(":");
        return faces(family.trim(), spec.trim(), notes);
      });
    return css.length > 0 ? `<style>${css.join("")}</style>` : "";
  });
  return { html: out, notes };
}
