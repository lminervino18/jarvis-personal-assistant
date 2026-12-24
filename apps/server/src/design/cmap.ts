import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fontEntry, fontsDir } from "./assets.js";

const cache = new Map<string, Set<number>>();

function table(data: Buffer, tag: string): { offset: number; length: number } | undefined {
  const count = data.readUInt16BE(4);
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16;
    if (data.toString("latin1", at, at + 4) === tag) return { offset: data.readUInt32BE(at + 8), length: data.readUInt32BE(at + 12) };
  }
  return undefined;
}

function format4(data: Buffer, start: number, into: Set<number>): void {
  const segments = data.readUInt16BE(start + 6) / 2;
  const ends = start + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const offsets = deltas + segments * 2;
  for (let segment = 0; segment < segments; segment += 1) {
    const first = data.readUInt16BE(starts + segment * 2);
    const last = data.readUInt16BE(ends + segment * 2);
    if (first === 0xffff) continue;
    const offset = data.readUInt16BE(offsets + segment * 2);
    const delta = data.readInt16BE(deltas + segment * 2);
    for (let code = first; code <= last; code += 1) {
      const glyph = offset === 0 ? (code + delta) & 0xffff : data.readUInt16BE(offsets + segment * 2 + offset + (code - first) * 2);
      if (glyph !== 0) into.add(code);
    }
  }
}

function format12(data: Buffer, start: number, into: Set<number>): void {
  const groups = data.readUInt32BE(start + 12);
  for (let group = 0; group < groups; group += 1) {
    const at = start + 16 + group * 12;
    const first = data.readUInt32BE(at);
    const last = Math.min(data.readUInt32BE(at + 4), first + 0x2ffff);
    for (let code = first; code <= last; code += 1) into.add(code);
  }
}

/** The characters a font file really draws, read from its own character map. */
export function fileCoverage(file: string): Set<number> {
  const cached = cache.get(file);
  if (cached) return cached;
  const data = readFileSync(join(fontsDir(), file));
  const found = new Set<number>();
  const cmap = table(data, "cmap");
  if (cmap) {
    const count = data.readUInt16BE(cmap.offset + 2);
    for (let index = 0; index < count; index += 1) {
      const at = cmap.offset + 4 + index * 8;
      const start = cmap.offset + data.readUInt32BE(at + 4);
      const format = data.readUInt16BE(start);
      if (format === 4) format4(data, start, found);
      else if (format === 12) format12(data, start, found);
    }
  }
  cache.set(file, found);
  return found;
}

/** The characters of `text` that the family cannot draw, so a missing accent is caught before the piece goes out. */
export function missingGlyphs(family: string, text: string): string[] {
  const entry = fontEntry(family);
  const file = entry?.files[0];
  if (!file) return [];
  const covered = fileCoverage(file);
  const missing = new Set<string>();
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code > 0x20 && code !== 0xa0 && !covered.has(code)) missing.add(char);
  }
  return [...missing];
}

export interface FileStyle {
  weight: number;
  italic: boolean;
}

/** The weight and slant a font file declares in its own OS/2 table. */
export function fileStyle(file: string): FileStyle {
  const data = readFileSync(join(fontsDir(), file));
  const os2 = table(data, "OS/2");
  if (!os2) return { weight: 400, italic: false };
  return { weight: data.readUInt16BE(os2.offset + 4), italic: (data.readUInt16BE(os2.offset + 62) & 1) === 1 };
}
