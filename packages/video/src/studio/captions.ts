export interface CaptionWord {
  text: string;
  fromMs: number;
  toMs: number;
}

export interface CaptionGroup {
  fromMs: number;
  toMs: number;
  words: CaptionWord[];
}

const PAUSE_MS = 380;

const MIN_READ_MS = 833;
const MAX_CHARS_PER_SECOND = 17;
const LEANING_WORDS = new Set(
  "a al ante bajo con contra de del desde durante e el en entre es hacia hasta la las le les lo los me mi mis más muy ni no nos o os para pero por porque que se si sin sobre son su sus te tu tus u un una unas unos y ya cada como cuando donde este esta estos estas ese esa esos esas nuestro nuestra nuestros nuestras".split(" "),
);

export interface CaptionLimits {
  maxChars: number;
  maxWords: number;
}

/** How much text a caption holds in one line, by the shape of the frame. */
export function captionLimits(vertical: boolean): CaptionLimits {
  return vertical ? { maxChars: 21, maxWords: 4 } : { maxChars: 34, maxWords: 6 };
}

function captionText(words: CaptionWord[]): string {
  return words.map((word) => word.text).join(" ");
}

function leansOnNext(word: CaptionWord): boolean {
  return LEANING_WORDS.has(word.text.toLowerCase().replace(/[¿¡"«(]/g, ""));
}

function phrases(words: CaptionWord[]): CaptionWord[][] {
  const result: CaptionWord[][] = [];
  for (const word of words) {
    const current = result[result.length - 1];
    const previous = current?.[current.length - 1];
    if (!current || !previous || word.fromMs - previous.toMs > PAUSE_MS || /[.!?…]["»)]?$/.test(previous.text)) result.push([word]);
    else current.push(word);
  }
  return result;
}

function groupCost(words: CaptionWord[], endsPhrase: boolean): number {
  const last = words[words.length - 1]!;
  const ms = Math.max(1, last.toMs - words[0]!.fromMs);
  let cost = 10;
  if (!endsPhrase && leansOnNext(last)) cost += 60;
  if (!endsPhrase && /[,;:]$/.test(last.text)) cost -= 12;
  if (words.length === 1) cost += 25;
  if (ms < MIN_READ_MS) cost += (30 * (MIN_READ_MS - ms)) / MIN_READ_MS;
  cost += Math.max(0, (captionText(words).length * 1000) / ms - MAX_CHARS_PER_SECOND) * 2;
  return cost;
}

function splitPhrase(words: CaptionWord[], { maxChars, maxWords }: CaptionLimits): CaptionWord[][] {
  const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }];
  for (let end = 1; end <= words.length; end += 1) {
    best[end] = { cost: Infinity, from: end - 1 };
    for (let from = end - 1; from >= Math.max(0, end - maxWords); from -= 1) {
      const group = words.slice(from, end);
      if (group.length > 1 && captionText(group).length > maxChars) break;
      const cost = best[from]!.cost + groupCost(group, end === words.length);
      if (cost < best[end]!.cost) best[end] = { cost, from };
    }
  }
  const result: CaptionWord[][] = [];
  for (let end = words.length; end > 0; end = best[end]!.from) result.unshift(words.slice(best[end]!.from, end));
  return result;
}

/** A quote that opens in one caption and closes in the next would leave a loose mark in each. */
function withoutLooseQuotes(words: CaptionWord[]): CaptionWord[] {
  const text = captionText(words);
  return text.split("«").length === text.split("»").length ? words : words.map((word) => ({ ...word, text: word.text.replace(/[«»]/g, "") }));
}

/**
 * Groups timed words into captions. A sentence end or a pause always closes one; inside a phrase the
 * cuts avoid leaving an article or a preposition hanging, a lone word or a caption too brief to read.
 */
export function captionGroups(words: CaptionWord[], limits: CaptionLimits): CaptionGroup[] {
  return phrases(words)
    .flatMap((phrase) => splitPhrase(phrase, limits))
    .map((group) => ({ fromMs: group[0]!.fromMs, toMs: group[group.length - 1]!.toMs, words: withoutLooseQuotes(group) }));
}

/** The group on screen at `tMs`, which stays until the next one starts so there is never a gap flash. */
export function groupAt(groups: CaptionGroup[], tMs: number, holdMs = 250): CaptionGroup | undefined {
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!;
    const next = groups[i + 1];
    const end = Math.min(group.toMs + holdMs, next ? next.fromMs : Number.POSITIVE_INFINITY);
    if (tMs >= group.fromMs - 40 && tMs < end) return group;
  }
  return undefined;
}

function stamp(ms: number, separator: "," | "."): string {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  const f = total % 1000;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(h)}:${two(m)}:${two(s)}${separator}${String(f).padStart(3, "0")}`;
}

export function groupsToSrt(groups: CaptionGroup[]): string {
  return groups.map((group, index) => `${index + 1}\n${stamp(group.fromMs, ",")} --> ${stamp(Math.min(group.toMs + 120, groups[index + 1]?.fromMs ?? Infinity), ",")}\n${group.words.map((word) => word.text).join(" ")}\n`).join("\n");
}
