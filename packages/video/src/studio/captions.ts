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

/** Groups timed words into short phrases that fit a phone: a pause, a sentence end or the width limit closes one. */
export function captionGroups(words: CaptionWord[], maxChars: number, maxWords = 5): CaptionGroup[] {
  const groups: CaptionGroup[] = [];
  let current: CaptionWord[] = [];
  const close = () => {
    if (current.length === 0) return;
    groups.push({ fromMs: current[0]!.fromMs, toMs: current[current.length - 1]!.toMs, words: current });
    current = [];
  };
  for (const word of words) {
    const previous = current[current.length - 1];
    const chars = current.reduce((sum, item) => sum + item.text.length + 1, 0) + word.text.length;
    if (previous && (word.fromMs - previous.toMs > PAUSE_MS || chars > maxChars || current.length >= maxWords)) close();
    current.push(word);
    if (/[.!?¿¡…]$/.test(word.text) && /[.!?…]$/.test(word.text)) close();
  }
  close();
  return groups;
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
