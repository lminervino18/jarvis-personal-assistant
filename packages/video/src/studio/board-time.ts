import { boardParts, type BoardLayer, type BoardMoment, type BoardMove, type BoardPart } from "@jarvis/contracts";
import type { SceneWord } from "./types.js";

/** Starts the line of the console that carries what the audit of a frame found. */
export const AUDIT_MARK = "STUDIO-AUDIT ";

const LEAD_MS = 70;

const plain = (text: string): string => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]/gu, "");

/** When a moment happens, in milliseconds of the scene; nothing when it names a word nobody says. */
export function momentMs(moment: BoardMoment, words: readonly SceneWord[]): number | undefined {
  if (typeof moment === "number") return moment;
  const [, word = "", turn = "1", later = "0"] = /^(.*?)(?:#(\d+))?([+-]\d+)?$/.exec(moment.trim()) ?? [];
  const wanted = plain(word.split(" ")[0] ?? "");
  const exact = words.filter((item) => plain(item.text) === wanted);
  const said = exact.length > 0 ? exact : words.filter((item) => wanted !== "" && plain(item.text).startsWith(wanted));
  if (said.length === 0) return /^\d+$/.test(word) ? Number(word) + Number(later) : undefined;
  return Math.max(0, said[Math.min(said.length, Number(turn)) - 1]!.fromMs - LEAD_MS + Number(later));
}

const TIMES = ["in", "out", "strike", "at"] as const;

/** A long move is something happening all along, so it counts once a second. */
function spansOf(part: BoardPart, words: readonly SceneWord[]): number[] {
  return (part.moves ?? []).flatMap((move) => {
    const at = momentMs(move.at, words);
    return at === undefined ? [] : Array.from({ length: Math.ceil((move.ms ?? 500) / 1000) }, (_, i) => Math.min(at + (i + 1) * 1000, at + (move.ms ?? 500)));
  });
}

function momentsOf(part: BoardPart): BoardMoment[] {
  const own = TIMES.flatMap((key) => (key in part ? ((part as Record<string, unknown>)[key] as BoardMoment | undefined) ?? [] : []));
  const blocks = part.k === "screen" ? part.blocks.flatMap((block) => [...(block.in === undefined ? [] : [block.in]), ...(block.on === undefined ? [] : [block.on])]) : [];
  return [...own, ...(part.moves ?? []).map((move) => move.at), ...blocks];
}

/** The instants in which something happens in a board: a part enters, leaves, moves or is marked. */
export function boardTimes(board: BoardLayer, words: readonly SceneWord[]): number[] {
  const parts = boardParts(board);
  return [...parts.flatMap(momentsOf).flatMap((moment) => momentMs(moment, words) ?? []), ...parts.flatMap((part) => spansOf(part, words))];
}

/** The words a board waits for and nobody says in its scene. */
export function lostMoments(board: BoardLayer, words: readonly SceneWord[]): string[] {
  const moments = [...boardParts(board).flatMap(momentsOf), ...(board.camera ?? []).map((move) => move.at)];
  return [...new Set(moments.filter((moment): moment is string => typeof moment === "string" && momentMs(moment, words) === undefined))];
}

const isMoments = (key: string, value: unknown): value is BoardMoment => (TIMES as readonly string[]).concat("on").includes(key) && (typeof value === "string" || typeof value === "number");

const NEVER = 1e9;

/** The same board with every moment in milliseconds. What waited for a word nobody says any more is there from the start, and does not leave. */
export function timedBoard(board: BoardLayer, words: readonly SceneWord[]): BoardLayer {
  const walk = (value: unknown, key = ""): unknown => {
    if (isMoments(key, value)) return momentMs(value, words) ?? (key === "out" || key === "strike" ? NEVER : 0);
    if (Array.isArray(value)) return value.map((item) => walk(item));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name)]));
  };
  return { ...board, root: walk(board.root) as BoardLayer["root"], ...(board.back ? { back: walk(board.back) as BoardLayer["root"] } : {}), ...(board.camera ? { camera: walk(board.camera) as BoardMove[] } : {}) };
}

export const ms = (moment: BoardMoment | undefined): number => (typeof moment === "number" ? moment : 0);
