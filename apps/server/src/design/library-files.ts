import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { designAssetsDir } from "./assets.js";

const GUIDES = ["creative-direction", "anti-generico", "referencias", "color", "tipografia", "motion", "dispositivos", "control-visual"];

export interface LibraryFile {
  name: string;
  data: Buffer;
}

/**
 * The art direction library as files an agent that builds a web product can read: the styles, the
 * font catalog and the guides that apply to a page. Named `direccion-artistica-…` so the agent tells
 * them from the customer's material.
 */
export function designLibraryFiles(root = designAssetsDir()): LibraryFile[] {
  const files = [
    { name: "direccion-artistica-estilos.json", path: join(root, "styles.json") },
    { name: "direccion-artistica-tipografias.json", path: join(root, "fonts", "catalog.json") },
    ...GUIDES.map((guide) => ({ name: `direccion-artistica-${guide}.md`, path: join(root, "skills", guide, "GUIDE.md") })),
  ];
  return files.filter(({ path }) => existsSync(path)).map(({ name, path }) => ({ name, data: readFileSync(path) }));
}
