import { posix } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { Parser } from "saxen";

const OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_OFFICE_REL = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const MAX_XML_BYTES = 32 * 1024 * 1024;
const MAX_FORMULAS_PER_SHEET = 300;

function parser(): Parser {
  const xml = new Parser();
  xml.ns({
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main": "sheet",
    "http://schemas.openxmlformats.org/package/2006/relationships": "package",
    "http://purl.oclc.org/ooxml/spreadsheetml/main": "sheet",
    [OFFICE_REL]: "r",
    [STRICT_OFFICE_REL]: "r",
  });
  return xml;
}

function selectedXml(data: Buffer, paths: ReadonlySet<string>): Record<string, Uint8Array> {
  let total = 0;
  return unzipSync(data, { filter: ({ name, originalSize }) => {
    if (!paths.has(name)) return false;
    total += originalSize;
    if (total > MAX_XML_BYTES) throw new Error("Workbook XML exceeds the analysis limit");
    return true;
  } });
}

function parseXml(xml: Parser, data: Uint8Array | undefined): void {
  if (data) xml.parse(strFromU8(data));
}

function worksheetPaths(data: Buffer, sheets: ReadonlySet<string>): Map<string, string> {
  const workbook = "xl/workbook.xml";
  const relationships = "xl/_rels/workbook.xml.rels";
  const files = selectedXml(data, new Set([workbook, relationships]));
  const targets = new Map<string, string>();
  const rels = parser();
  rels.on("openTag", (name, attributes, decode) => {
    if (name !== "package:Relationship") return;
    const { Id, Target, TargetMode, Type } = attributes();
    if (!Id || !Target || TargetMode === "External") return;
    if (Type !== `${OFFICE_REL}/worksheet` && Type !== `${STRICT_OFFICE_REL}/worksheet`) return;
    const path = decode(Target);
    targets.set(Id, path.startsWith("/") ? posix.normalize(path.slice(1)) : posix.join("xl", path));
  });
  parseXml(rels, files[relationships]);

  const result = new Map<string, string>();
  const book = parser();
  book.on("openTag", (element, attributes, decode) => {
    if (element !== "sheet:sheet") return;
    const { name, "r:id": id } = attributes();
    const path = id && targets.get(id);
    const title = decode(name ?? "").replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (path && sheets.has(title)) result.set(title, path);
  });
  parseXml(book, files[workbook]);
  return result;
}

function formulasInSheet(data: Uint8Array | undefined): string[] {
  const result: string[] = [];
  const shared = new Map<string, string>();
  const xml = parser();
  let cell: { address: string; formula?: string; sharedId?: string; cached: string } | undefined;
  let field: "formula" | "cached" | undefined;
  xml.on("openTag", (name, attributes) => {
    if (name === "sheet:c") {
      const address = attributes().r;
      cell = address && /^[A-Z]+[1-9]\d*$/u.test(address) ? { address, cached: "" } : undefined;
    } else if (cell && name === "sheet:f") {
      const { t, si } = attributes();
      cell.formula = "";
      cell.sharedId = t === "shared" ? si : undefined;
      field = "formula";
    } else if (cell && name === "sheet:v") {
      field = "cached";
    }
  });
  xml.on("closeTag", (name) => {
    if (name === "sheet:f" || name === "sheet:v") field = undefined;
    if (name !== "sheet:c" || !cell) return;
    const { address, formula, sharedId, cached } = cell;
    cell = undefined;
    if (formula === undefined) return;
    if (formula && sharedId !== undefined) shared.set(sharedId, address);
    if (result.length > MAX_FORMULAS_PER_SHEET) return;
    if (result.length === MAX_FORMULAS_PER_SHEET) {
      result.push("[…más fórmulas]");
      return;
    }
    const origin = sharedId === undefined ? undefined : shared.get(sharedId);
    const expression = formula ? `=${formula}` : origin ? `(fórmula compartida con ${origin}, referencias relativas)` : "(fórmula sin expresión guardada)";
    result.push(`${address}: ${expression}${cached ? ` (valor guardado: ${cached})` : ""}`);
  });
  const append = (value: string) => {
    if (cell && field) cell[field] = (cell[field] ?? "") + value;
  };
  xml.on("text", (value, decode) => { if (field) append(decode(value)); });
  xml.on("cdata", append);
  parseXml(xml, data);
  return result;
}

export function spreadsheetFormulas(data: Buffer, sheets: readonly string[]): Map<string, string[]> {
  const paths = worksheetPaths(data, new Set(sheets));
  const files = selectedXml(data, new Set(paths.values()));
  return new Map([...paths].map(([name, path]) => [name, formulasInSheet(files[path])]));
}
