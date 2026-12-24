import { readFileSync } from "node:fs";
import { join } from "node:path";
import { designAssetsDir } from "./assets.js";

export interface StyleCard {
  id: string;
  name: string;
  aka: string[];
  when: string[];
  vibe: string;
  fonts: { display: string; body: string; note: string }[];
  palettes: { name: string; colors: { role: string; hex: string }[] }[];
  composition: string[];
  hierarchy: string[];
  spacing: string;
  resources: string[];
  imagery: string;
  iconography: string;
  textures: string;
  motion: string;
  mistakes: string[];
  mixWith: string[];
  example: string;
}

let cards: StyleCard[] | undefined;

export function styleCards(): StyleCard[] {
  cards ??= (JSON.parse(readFileSync(join(designAssetsDir(), "styles.json"), "utf8")) as { styles: StyleCard[] }).styles;
  return cards;
}

const plain = (value: string): string => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** The styles that fit the words of a request, best first. */
export function matchStyles(query: string): StyleCard[] {
  const words = plain(query).split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  if (words.length === 0) return [];
  return styleCards()
    .map((card) => {
      const text = plain([card.id, card.name, card.vibe, ...card.aka, ...card.when].join(" "));
      return { card, score: words.filter((word) => text.includes(word)).length };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.card);
}
