import { PDFDocument, degrees } from "pdf-lib";

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 24;
const MAX_PAGES = 300;

export class PdfEditError extends Error {}

/** One piece of the new PDF: pages of an existing PDF, or a single JPEG or PNG on its own page. */
export type PdfSource =
  | { kind: "pdf"; name: string; data: Buffer; pages?: string; without?: string; rotate?: 90 | 180 | 270 }
  | { kind: "image"; name: string; data: Buffer; mediaType: "image/jpeg" | "image/png"; rotate?: 90 | 180 | 270 };

function position(token: string, total: number): number {
  const word = token.toLowerCase();
  if (word === "ultimo" || word === "último" || word === "last") return total;
  if (!/^\d+$/.test(token)) throw new PdfEditError(`«${token}» no es un número de página.`);
  return Number(token);
}

/** Turns «1-3,5», «2-», «-2» or «último» into zero-based page indexes, in the order written. */
export function parsePages(spec: string, total: number, name: string): number[] {
  const indexes: number[] = [];
  for (const raw of spec.split(",")) {
    const token = raw.trim();
    if (!token) continue;
    const range = token.split("-").map((part) => part.trim());
    if (range.length > 2) throw new PdfEditError(`«${token}» no es un rango de páginas.`);
    const [startText, endText] = range.length === 1 ? [range[0]!, range[0]!] : range;
    const start = startText ? position(startText, total) : 1;
    const end = endText ? position(endText, total) : total;
    for (const page of [start, end]) {
      if (page < 1 || page > total) throw new PdfEditError(`«${name}» tiene ${total} página${total === 1 ? "" : "s"}; no existe la ${page}.`);
    }
    if (start <= end) for (let page = start; page <= end; page += 1) indexes.push(page - 1);
    else for (let page = start; page >= end; page -= 1) indexes.push(page - 1);
  }
  if (indexes.length === 0) throw new PdfEditError("No dijiste ninguna página.");
  return indexes;
}

async function load(source: Extract<PdfSource, { kind: "pdf" }>): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(source.data, { ignoreEncryption: false, updateMetadata: false });
  } catch {
    throw new PdfEditError(`No pude abrir «${source.name}»: está dañado o tiene contraseña.`);
  }
}

function turn(page: { getRotation(): { angle: number }; setRotation(angle: ReturnType<typeof degrees>): void }, extra: number | undefined) {
  if (extra) page.setRotation(degrees((page.getRotation().angle + extra) % 360));
}

async function addImage(out: PDFDocument, source: Extract<PdfSource, { kind: "image" }>): Promise<void> {
  let image;
  try {
    image = source.mediaType === "image/png" ? await out.embedPng(source.data) : await out.embedJpg(source.data);
  } catch {
    throw new PdfEditError(`No pude leer la foto «${source.name}».`);
  }
  const landscape = image.width > image.height;
  const page = out.addPage(landscape ? [A4.height, A4.width] : [A4.width, A4.height]);
  const { width, height } = page.getSize();
  const scale = Math.min((width - MARGIN * 2) / image.width, (height - MARGIN * 2) / image.height);
  const drawn = { width: image.width * scale, height: image.height * scale };
  page.drawImage(image, { x: (width - drawn.width) / 2, y: (height - drawn.height) / 2, ...drawn });
  turn(page, source.rotate);
}

/** Builds one PDF from pieces of existing PDFs and photos, with no brand and nothing added. */
export async function assemblePdf(sources: PdfSource[]): Promise<{ data: Buffer; pages: number }> {
  const out = await PDFDocument.create();
  for (const source of sources) {
    if (source.kind === "image") {
      if (out.getPageCount() >= MAX_PAGES) throw new PdfEditError(`El PDF pasaría de ${MAX_PAGES} páginas; armalo en partes.`);
      await addImage(out, source);
      continue;
    }
    const document = await load(source);
    const total = document.getPageCount();
    let indexes = source.pages ? parsePages(source.pages, total, source.name) : Array.from({ length: total }, (_, index) => index);
    if (source.without) {
      const removed = new Set(parsePages(source.without, total, source.name));
      indexes = indexes.filter((index) => !removed.has(index));
    }
    if (indexes.length === 0) throw new PdfEditError(`De «${source.name}» no queda ninguna página.`);
    if (out.getPageCount() + indexes.length > MAX_PAGES) throw new PdfEditError(`El PDF pasaría de ${MAX_PAGES} páginas; armalo en partes.`);
    const copied = await out.copyPages(document, indexes);
    for (const page of copied) {
      turn(page, source.rotate);
      out.addPage(page);
    }
  }
  const data = Buffer.from(await out.save());
  return { data, pages: out.getPageCount() };
}
