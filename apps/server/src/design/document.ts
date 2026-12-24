import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolvedColors, resolvedFonts, type DesignBrand } from "./brand.js";
import { fontsDir } from "./assets.js";

const run = promisify(execFile);
const MAX_SOURCE = 400_000;
const MAX_PREVIEW_PAGES = 4;
const TIMEOUT_MS = 40_000;
const MEMORY_KB = 2_000_000;

export class DocumentError extends Error {}

const typstString = (value: string): string => JSON.stringify(value);

/** The library every document imports with `#import "estudio.typ": *`: the brand's colors and fonts, the page and a few editorial pieces. */
export function designLibrary(brand: DesignBrand | undefined): string {
  const colors = resolvedColors(brand);
  const fonts = resolvedFonts(brand);
  return `#let fondo = rgb(${typstString(colors.background)})
#let tinta = rgb(${typstString(colors.ink)})
#let acento = rgb(${typstString(colors.accent)})
#let apoyo = rgb(${typstString(colors.support)})
#let titulos = ${typstString(fonts.display)}
#let textos = ${typstString(fonts.body)}

#let fondo-contraste(color) = if luma(color).components(alpha: false).at(0) > 58% { rgb("#1A1A1A") } else { rgb("#FFFFFF") }

#let kicker(texto, color: acento) = text(font: textos, size: 8pt, weight: "bold", tracking: 1.6pt, fill: color, upper(texto))

#let estudio(body, fondo: fondo, tinta: tinta, margen: (x: 22mm, top: 24mm, bottom: 22mm), pie: none) = {
  set page(paper: "a4", fill: fondo, margin: margen, footer: if pie == none { none } else { context {
    set text(size: 7.5pt, fill: tinta.transparentize(40%))
    grid(columns: (1fr, auto), pie, counter(page).display("01"))
  } })
  set text(font: textos, size: 10pt, fill: tinta, lang: "es", region: "AR", hyphenate: false)
  set par(leading: 0.72em, spacing: 1.2em, justify: false)
  show heading: it => {
    set text(font: titulos, weight: 600, fill: tinta)
    set block(above: 1.6em, below: 0.7em)
    it
  }
  show heading.where(level: 1): set text(size: 26pt)
  show heading.where(level: 2): set text(size: 15pt)
  body
}

#let portada(titulo, subtitulo: none, para: none, fecha: none, fondo: acento, tinta: fondo-contraste(acento)) = page(fill: fondo, margin: (x: 22mm, y: 24mm), footer: none)[
  #set text(fill: tinta, font: textos)
  #v(1fr)
  #text(font: titulos, size: 44pt, weight: 600, fill: tinta)[#titulo]
  #if subtitulo != none { v(6mm); text(size: 13pt, fill: tinta.transparentize(15%))[#subtitulo] }
  #v(1fr)
  #line(length: 100%, stroke: 0.6pt + tinta.transparentize(55%))
  #v(3mm)
  #grid(columns: (1fr, auto), if para != none [#kicker("Preparado para", color: tinta.transparentize(25%)) \\ #text(size: 11pt)[#para]], align(right)[#if fecha != none [#kicker("Fecha", color: tinta.transparentize(25%)) \\ #text(size: 11pt)[#fecha]]])
]

#let tarjeta(titulo, cuerpo, fondo: apoyo) = block(fill: fondo, radius: 4mm, inset: 6mm, width: 100%)[
  #text(font: titulos, size: 13pt, weight: 600, fill: tinta)[#titulo]
  #v(2mm)
  #cuerpo
]

#let cifra(valor, etiqueta) = block[
  #text(font: titulos, size: 30pt, weight: 600, fill: acento)[#valor] \\
  #kicker(etiqueta, color: tinta)
]

#let precio(concepto, monto, detalle: none) = grid(columns: (1fr, auto), column-gutter: 6mm, row-gutter: 1mm, [#text(weight: "medium")[#concepto]#if detalle != none [ \\ #text(size: 8.5pt, fill: tinta.transparentize(30%))[#detalle]]], align(right + horizon)[#text(font: titulos, size: 14pt, weight: 600, fill: tinta)[#monto]])
`;
}

async function typst(bin: string, cwd: string, args: string[]): Promise<string> {
  try {
    const dead = "http://127.0.0.1:9";
    const env = { HOME: cwd, PATH: "/usr/local/bin:/usr/bin:/bin", HTTP_PROXY: dead, HTTPS_PROXY: dead, ALL_PROXY: dead, NO_PROXY: "", TYPST_PACKAGE_PATH: join(cwd, "none"), TYPST_PACKAGE_CACHE_PATH: join(cwd, "none") };
    const { stderr } = await run("sh", ["-c", `ulimit -v ${MEMORY_KB}; exec "$0" "$@"`, bin, ...args], { cwd, timeout: TIMEOUT_MS, maxBuffer: 2_000_000, env, killSignal: "SIGKILL" });
    return stderr;
  } catch (error) {
    const failed = error as { stderr?: string; killed?: boolean; code?: string };
    if (failed.code === "ENOENT") throw new DocumentError("Este servidor no tiene Typst instalado.");
    if (failed.killed) throw new DocumentError("El documento tardó demasiado en armarse (más de 40 segundos): simplificalo.");
    const detail = (failed.stderr ?? "").replaceAll(cwd, ".").split("\n").slice(0, 12).join("\n");
    throw new DocumentError(`Typst no pudo armar el documento:\n${detail || "error desconocido"}`);
  }
}

export interface DocumentRender {
  pdf: Buffer;
  pages: number;
  previews: Buffer[];
  warnings: string[];
}

/** Compiles a Typst document in its own folder: it can only read what is in there, fetches no packages and is killed if it takes too long. */
export async function renderDocument(input: { bin: string; source: string; brand?: DesignBrand | undefined; files?: Record<string, Buffer> }): Promise<DocumentRender> {
  if (input.source.length > MAX_SOURCE) throw new DocumentError("El documento es demasiado grande.");
  if (/@(preview|local)\b/.test(input.source)) throw new DocumentError("No se pueden importar paquetes externos: usá solo estudio.typ y el propio Typst.");
  const dir = await mkdtemp(join(tmpdir(), "jarvis-doc-"));
  try {
    await writeFile(join(dir, "estudio.typ"), designLibrary(input.brand));
    await writeFile(join(dir, "main.typ"), input.source);
    for (const [name, data] of Object.entries(input.files ?? {})) await writeFile(join(dir, name), data);
    const base = ["--root", dir, "--font-path", fontsDir(), "--ignore-system-fonts"];
    const stderr = await typst(input.bin, dir, ["compile", "main.typ", "out.pdf", ...base]);
    await typst(input.bin, dir, ["compile", "main.typ", "page-{0p}.png", "--format", "png", "--ppi", "72", "--pages", `1-${MAX_PREVIEW_PAGES}`, ...base]);
    const names = (await readdir(dir)).filter((name) => /^page-\d+\.png$/.test(name)).sort();
    const previews = await Promise.all(names.map((name) => readFile(join(dir, name))));
    const pdf = await readFile(join(dir, "out.pdf"));
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    const warnings = stderr.split("\n").filter((line) => line.startsWith("warning")).slice(0, 8).map((line) => line.replaceAll(dir, "."));
    return { pdf, pages, previews, warnings };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
