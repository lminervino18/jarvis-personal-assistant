import { loadFont } from "@remotion/fonts";
import { FONT_LIBRARY } from "./font-library.js";

const loaded = new Map<string, Promise<unknown>>();

function loadFamily(family: string): Promise<unknown> {
  const faces = FONT_LIBRARY[family];
  if (!faces) return Promise.reject(new Error(`Font family not in the library: ${family}`));
  let pending = loaded.get(family);
  if (!pending) {
    pending = Promise.all(faces.map((face) => loadFont({ family, url: face.url, weight: face.weight, style: face.style })));
    loaded.set(family, pending);
  }
  return pending;
}

/** Loads only the families a video uses from the bundled library, so a render needs no network. */
export function loadStudioFonts(families: readonly string[]): Promise<unknown> {
  return Promise.all([...new Set(families)].map(loadFamily));
}
