import { boardParts, type BoardBlock, type BoardLayer, type Layer } from "@jarvis/contracts";

/** A text a person sees in a scene and can change on its own. */
export interface LayerText {
  /** Where it is, as an edit names it: the layer, or the layer and its part. */
  layer: string;
  text: string;
  put(text: string): void;
}

const MARKS = /[{}]/g;
const BLOCK_TEXTS = ["text", "title", "label", "detail", "value"] as const;

/** Keeps the accent on the words that had it and are still there. */
function marked(before: string, after: string): string {
  if (/[{}]/.test(after)) return after;
  return [...before.matchAll(/\{([^}]+)\}/g)].reduce((text, [, words]) => text.replace(words!, `{${words}}`), after);
}

function blockTexts(block: BoardBlock, address: string): LayerText[] {
  const holder = block as Record<string, unknown>;
  const own = BLOCK_TEXTS.flatMap((key) => {
    const text = holder[key];
    return typeof text === "string" && text ? [{ layer: key === BLOCK_TEXTS.find((name) => typeof holder[name] === "string") ? address : `${address}${key[0]}`, text, put: (next: string) => void (holder[key] = next) }] : [];
  });
  const list = block.kind === "chips" ? block.options : block.kind === "table" ? block.cells : [];
  return [...own, ...list.flatMap((text, i) => (text ? [{ layer: `${address}-${i}`, text, put: (next: string) => {
    if (block.kind === "chips" && block.picked) block.picked = block.picked.map((option) => (option === list[i] ? next : option));
    list[i] = next;
  } }] : []))];
}

/** Every text of a layer, in the order it is read. Changing one changes the layer it was taken from. */
export function layerTexts(layer: Layer): LayerText[] {
  if (layer.type === "text") return [{ layer: layer.id, text: layer.text, put: (text) => void (layer.text = text) }];
  if (layer.type !== "board") return [];
  return boardParts(layer).flatMap((part) => {
    const address = `${layer.id}.${part.id}`;
    if (part.k === "text") return [{ layer: address, text: part.t.replace(MARKS, ""), put: (text: string) => void (part.t = marked(part.t, text)) }];
    if (part.k === "label") return [{ layer: address, text: part.t, put: (text: string) => void (part.t = text) }];
    if (part.k !== "screen") return [];
    const header = part.header ? [{ layer: `${address}.h`, text: part.header, put: (text: string) => void (part.header = text) }] : [];
    return [...header, ...part.blocks.flatMap((block, i) => blockTexts(block, `${address}.${i}`))];
  });
}

export const isBoard = (layer: Layer): layer is BoardLayer => layer.type === "board";
