import type { MusicKind } from "@jarvis/contracts";
import { CATALOG } from "./music-catalog-data.js";

/** A song anybody may use in an ad: its author gave it to the public domain and the exact file was checked. */
export interface CatalogTrack {
  id: string;
  title: string;
  author: string;
  kind: Exclude<MusicKind, "none">;
  /** From 1 (quiet) to 5 (a party). */
  energy: number;
  bpm: number;
  seconds: number;
  /** Genre, instruments and mood, in Spanish and English. */
  tags: string;
  /** The page where the author publishes it with its license. */
  page: string;
  url: string;
  sha256: string;
}

export const CATALOG_LICENSE = "https://creativecommons.org/publicdomain/zero/1.0/";
export { CATALOG };

const STRETCH = 0.06;
/** What the cut and the fade need past the end of the video. */
const MARGIN_SECONDS = 2;

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const wordsOf = (text: string) => plain(text).split(/[^a-z0-9]+/).filter((word) => word.length > 2);

export function songNamed(title: string, catalog = CATALOG): CatalogTrack | undefined {
  return catalog.find((track) => plain(track.title) === plain(title.trim()));
}

/** The songs that fit a video, the best first: the one named, or the nearest in mood, words and tempo, with the favorites ahead of the alike. */
export function rankTracks(wish: { kind: Exclude<MusicKind, "none">; query: string; plannedBpm: number; durationMs: number; avoid?: string | undefined; favorites?: readonly string[] }, catalog = CATALOG): CatalogTrack[] {
  const named = songNamed(wish.query, catalog);
  const avoided = wish.avoid ? songNamed(wish.avoid, catalog) : undefined;
  const asked = new Set(wordsOf(wish.query));
  const score = (track: CatalogTrack) => {
    if (track === named) return Infinity;
    const words = wordsOf(track.tags).filter((word) => asked.has(word)).length;
    const away = Math.max(0, Math.abs(Math.log(wish.plannedBpm / track.bpm)) - STRETCH);
    return words * 2 + (track.kind === wish.kind ? 3 : 0) + (wish.favorites?.includes(track.id) ? 1 : 0) - away * 10 - (track === avoided ? 100 : 0);
  };
  return catalog.filter((track) => track.seconds >= wish.durationMs / 1000 + MARGIN_SECONDS)
    .map((track) => ({ track, score: score(track) }))
    .sort((a, b) => b.score - a.score || a.track.id.localeCompare(b.track.id))
    .map(({ track }) => track);
}

/** The list whoever writes or corrects a plan chooses from. */
export function describeCatalog(): string {
  return CATALOG.map((track) => `  · «${track.title}»: ${track.kind}, energía ${track.energy}, ${track.bpm} bpm, ${track.seconds} s, ${track.tags}`).join("\n");
}
