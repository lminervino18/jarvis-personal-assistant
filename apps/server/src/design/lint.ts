import { brandFonts, brandPalette, NEUTRAL_HEX, type DesignBrand } from "./brand.js";
import { isFontFamily } from "./assets.js";
import { missingGlyphs } from "./cmap.js";

export interface Canvas {
  width: number;
  height: number;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextLine {
  text: string;
  x: number;
  y: number;
  size: number;
  family: string;
  anchor: "start" | "middle" | "end";
  weight: string;
  letterSpacing: number;
  fill: string | undefined;
  opacity: number;
  transformed: boolean;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const decode = (value: string): string =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") return String.fromCodePoint(code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1)));
    return ENTITIES[code.toLowerCase()] ?? whole;
  });

function attribute(raw: string, name: string): string | undefined {
  const quoted = new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(raw);
  if (quoted) return quoted[1];
  const style = new RegExp(`style\\s*=\\s*["'][^"']*?(?:^|;|\\s)${name}\\s*:\\s*([^;"']+)`, "i").exec(raw);
  return style?.[1]?.trim();
}

const firstFamily = (value: string | undefined): string | undefined => value?.split(",")[0]?.trim().replace(/^['"]|['"]$/g, "");

/** Every line of text a piece draws, with the position, size, font and color it was given. */
export function textLines(svg: string): TextLine[] {
  const lines: TextLine[] = [];
  const groups = [...svg.matchAll(/<(\/?)g\b([^>]*)>/gi)];
  const insideTransform = (index: number): boolean => {
    const stack: boolean[] = [];
    for (const group of groups) {
      if ((group.index ?? 0) > index) break;
      if (group[1]) stack.pop();
      else if (!/\/\s*>$/.test(group[0])) stack.push(/\btransform\s*=/.test(group[2] ?? ""));
    }
    return stack.some(Boolean);
  };
  for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const raw = match[1] ?? "";
    const body = match[2] ?? "";
    const base = {
      size: parseFloat(attribute(raw, "font-size") ?? "") || 16,
      family: firstFamily(attribute(raw, "font-family")) ?? "Inter",
      anchor: (attribute(raw, "text-anchor") as TextLine["anchor"] | undefined) ?? "start",
      weight: attribute(raw, "font-weight") ?? "400",
      letterSpacing: parseFloat(attribute(raw, "letter-spacing") ?? "") || 0,
      fill: attribute(raw, "fill"),
      opacity: Number(attribute(raw, "fill-opacity") ?? attribute(raw, "opacity") ?? 1),
      transformed: /\btransform\s*=/.test(raw) || insideTransform(match.index ?? 0),
    };
    let x = parseFloat(attribute(raw, "x") ?? "") || 0;
    let y = parseFloat(attribute(raw, "y") ?? "") || 0;
    const spans = [...body.matchAll(/<tspan\b([^>]*)>([\s\S]*?)<\/tspan>/gi)];
    if (spans.length === 0) {
      const text = decode(body.replace(/<[^>]+>/g, "")).trim();
      if (text) lines.push({ ...base, text, x, y });
      continue;
    }
    for (const span of spans) {
      const spanRaw = span[1] ?? "";
      x = attribute(spanRaw, "x") !== undefined ? parseFloat(attribute(spanRaw, "x") ?? "") : x + (Number(attribute(spanRaw, "dx")) || 0);
      y = attribute(spanRaw, "y") !== undefined ? parseFloat(attribute(spanRaw, "y") ?? "") : y + (Number(attribute(spanRaw, "dy")) || 0);
      const text = decode((span[2] ?? "").replace(/<[^>]+>/g, "")).trim();
      if (!text) continue;
      lines.push({
        text,
        x,
        y,
        size: parseFloat(attribute(spanRaw, "font-size") ?? "") || base.size,
        family: firstFamily(attribute(spanRaw, "font-family")) ?? base.family,
        anchor: (attribute(spanRaw, "text-anchor") as TextLine["anchor"] | undefined) ?? base.anchor,
        weight: attribute(spanRaw, "font-weight") ?? base.weight,
        letterSpacing: parseFloat(attribute(spanRaw, "letter-spacing") ?? "") || base.letterSpacing,
        fill: attribute(spanRaw, "fill") ?? base.fill,
        opacity: Number(attribute(spanRaw, "fill-opacity") ?? base.opacity),
        transformed: base.transformed || /\btransform\s*=/.test(spanRaw),
      });
    }
  }
  return lines;
}

export type Measure = (line: TextLine) => number | undefined;

/** The box a line of text takes: measured with the real font when possible, otherwise letters average about half their size. */
export function lineBox(line: TextLine, measure?: Measure): Bounds {
  const width = measure?.(line) ?? [...line.text].length * line.size * 0.52;
  const left = line.anchor === "middle" ? line.x - width / 2 : line.anchor === "end" ? line.x - width : line.x;
  return { x: left, y: line.y - line.size * 0.85, width, height: line.size * 1.1 };
}

export function parseColor(value: string | undefined): [number, number, number] | undefined {
  if (!value) return undefined;
  const text = value.trim().toLowerCase();
  if (text === "white") return [255, 255, 255];
  if (text === "black") return [0, 0, 0];
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short) return [parseInt(short[1]! + short[1]!, 16), parseInt(short[2]! + short[2]!, 16), parseInt(short[3]! + short[3]!, 16)];
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/.exec(text);
  return long ? [parseInt(long[1]!, 16), parseInt(long[2]!, 16), parseInt(long[3]!, 16)] : undefined;
}

const channel = (value: number): number => {
  const unit = value / 255;
  return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
};

export const luminance = (color: [number, number, number]): number => 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);

export function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const [high, low] = luminance(a) >= luminance(b) ? [luminance(a), luminance(b)] : [luminance(b), luminance(a)];
  return (high + 0.05) / (low + 0.05);
}

export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Share of a region whose background is too close to the text color to read, from the piece drawn without its text. */
function unreadableShare(background: Pixels, scale: number, line: TextLine, color: [number, number, number], needed: number, measure: Measure | undefined): number {
  const box = lineBox(line, measure);
  const x0 = Math.max(0, Math.floor(box.x * scale));
  const x1 = Math.min(background.width, Math.ceil((box.x + box.width) * scale));
  const y0 = Math.max(0, Math.floor(box.y * scale));
  const y1 = Math.min(background.height, Math.ceil((box.y + box.height) * scale));
  let total = 0;
  let bad = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const at = (y * background.width + x) * 4;
      const alpha = (background.data[at + 3] ?? 255) / 255;
      const base: [number, number, number] = [background.data[at]! * alpha + 255 * (1 - alpha), background.data[at + 1]! * alpha + 255 * (1 - alpha), background.data[at + 2]! * alpha + 255 * (1 - alpha)];
      const mixed: [number, number, number] = line.opacity < 1 ? [color[0] * line.opacity + base[0] * (1 - line.opacity), color[1] * line.opacity + base[1] * (1 - line.opacity), color[2] * line.opacity + base[2] * (1 - line.opacity)] : color;
      total += 1;
      if (contrastRatio(mixed, base) < needed) bad += 1;
    }
  }
  return total === 0 ? 0 : bad / total;
}

export interface LintInput {
  svg: string;
  canvas: Canvas;
  brand: DesignBrand | undefined;
  bounds: Bounds | undefined;
  background?: { pixels: Pixels; scale: number };
  measure?: Measure;
}

const unique = <T>(items: T[]): T[] => [...new Set(items)];

function storyZones(canvas: Canvas, lines: TextLine[]): string | undefined {
  if (canvas.height / canvas.width < 1.7) return undefined;
  const top = canvas.height * 0.13;
  const bottom = canvas.height * 0.78;
  const inside = lines.filter((line) => line.y - line.size < top || line.y > bottom);
  if (inside.length === 0) return undefined;
  return `Texto en la zona que tapa la interfaz de Instagram en historias y reels (arriba ${Math.round(top)}px y abajo desde ${Math.round(bottom)}px): «${inside[0]!.text.slice(0, 40)}». Subí o bajá el contenido.`;
}

export function lint(input: LintInput): string[] {
  const { svg, canvas, brand, bounds } = input;
  const warnings: string[] = [];
  const box = /viewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg);
  if (!box) warnings.push(`El <svg> no tiene viewBox; usá viewBox="0 0 ${canvas.width} ${canvas.height}".`);
  else if (Math.abs(Number(box[1]) / Number(box[2]) - canvas.width / canvas.height) > 0.01) warnings.push(`El viewBox ${box[1]}×${box[2]} no tiene la proporción del formato (${canvas.width}×${canvas.height}).`);
  if (bounds && (bounds.x < -2 || bounds.y < -2 || bounds.x + bounds.width > canvas.width + 2 || bounds.y + bounds.height > canvas.height + 2) && box && Number(box[1]) === canvas.width) {
    warnings.push("Hay contenido que sale del lienzo (texto o formas cortadas por el borde); si no es intencional, reacomodalo.");
  }
  const lines = textLines(svg);
  if (lines.length === 0) warnings.push("No hay texto real: el texto va como <text>, nunca como imagen ni curvas.");
  const sizes = lines.map((line) => line.size);
  if (sizes.length > 0 && Math.min(...sizes) < canvas.width * 0.018) warnings.push(`Hay texto de ${Math.min(...sizes)}px: en un lienzo de ${canvas.width}px se vuelve ilegible en el celular (mínimo ${Math.round(canvas.width * 0.018)}px).`);
  const distinctSizes = unique(sizes.map((size) => Math.round(size / 4)));
  if (distinctSizes.length > 6) warnings.push(`Hay ${distinctSizes.length} tamaños de letra distintos: ordená la jerarquía en 3 o 4 niveles claros.`);
  const families = unique(lines.map((line) => line.family).filter(Boolean));
  const unknown = families.filter((family) => !isFontFamily(family) && !/^(sans-serif|serif|monospace)$/i.test(family));
  if (unknown.length) warnings.push(`Tipografías que no tengo: ${unknown.join(", ")}. Mirá design_fonts para elegir una que sí esté instalada.`);
  const known = families.filter((family) => isFontFamily(family));
  if (known.length > 3) warnings.push(`Usás ${known.length} tipografías (${known.join(", ")}): quedate con dos, y variá peso y tamaño.`);
  for (const family of known) {
    const text = lines.filter((line) => line.family === family).map((line) => line.text).join("");
    const missing = missingGlyphs(family, text);
    if (missing.length) warnings.push(`${family} no tiene estos caracteres (se verían con otra letra o vacíos): ${missing.join(" ")}.`);
  }
  const margin = canvas.width * 0.04;
  const tight = lines.filter((line) => !line.transformed).filter((line) => {
    const rect = lineBox(line, input.measure);
    return rect.x < margin || rect.x + rect.width > canvas.width - margin;
  });
  if (tight.length > 0) warnings.push(`Texto a menos del 4% del borde: «${tight[0]!.text.slice(0, 40)}»${tight.length > 1 ? ` y ${tight.length - 1} más` : ""}. Dale aire (márgenes de 6% a 8%).`);
  const zones = storyZones(canvas, lines);
  if (zones) warnings.push(zones);
  if (input.background) {
    const weak = lines
      .filter((line) => !line.transformed && (!line.fill || parseColor(line.fill)))
      .map((line) => {
        const color = parseColor(line.fill) ?? [0, 0, 0];
        const large = line.size >= canvas.width * 0.05;
        return { line, share: unreadableShare(input.background!.pixels, input.background!.scale, line, color, large ? 3 : 4.5, input.measure) };
      })
      .filter((item) => item.share > 0.35);
    if (weak.length > 0) warnings.push(`Poco contraste entre la letra y el fondo en «${weak[0]!.line.text.slice(0, 40)}»${weak.length > 1 ? ` y ${weak.length - 1} línea(s) más` : ""}: cambiá el color, oscurecé o aclará el fondo o poné un panel detrás.`);
  }
  const palette = brandPalette(brand);
  if (palette) {
    const colors = new Set([...svg.matchAll(/#[0-9a-f]{6}\b/gi)].map((match) => match[0].toUpperCase()));
    const off = [...colors].filter((hex) => !palette.has(hex) && !NEUTRAL_HEX.has(hex));
    if (off.length) warnings.push(`Colores fuera de la paleta pedida: ${off.join(", ")}. Usá los de la marca (o sus mezclas con opacidad).`);
  }
  const fonts = brandFonts(brand);
  if (fonts) {
    const other = families.filter((family) => !fonts.has(family.toLowerCase()) && !/^(sans-serif|serif|monospace)$/i.test(family));
    if (other.length) warnings.push(`Tipografías fuera de la marca: ${other.join(", ")}.`);
  }
  return warnings;
}
