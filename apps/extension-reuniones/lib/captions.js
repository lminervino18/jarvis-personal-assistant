const MIN_OVERLAP = 12;
const SELF_NAMES = new Set(["you", "tú", "tu", "usted", "vos"]);

export function meetCode(pathname) {
  return /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:\/|$)/.exec(pathname)?.[1] ?? null;
}

export function speakerName(name, selfName) {
  const clean = name.replace(/\s+/g, " ").trim();
  return selfName && SELF_NAMES.has(clean.toLowerCase()) ? selfName : clean;
}

export function blocksFromLeaves(items) {
  const blocks = [];
  let current = null;
  for (const item of items) {
    if (item.kind === "avatar") {
      current = [];
      blocks.push(current);
    } else if (current && item.text) {
      current.push(item.text);
    }
  }
  return blocks.filter((texts) => texts.length >= 2).map((texts) => ({ speaker: texts[0], text: texts.slice(1).join(" ") }));
}

const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * The text of a turn after Meet showed it again, or null when `next` is another turn. Meet keeps rewriting a
 * turn while the person talks (capitals, punctuation, the last words), so both are compared without those.
 */
export function mergeText(previous, next) {
  const before = plain(previous);
  const after = plain(next);
  if (!after) return previous;
  if (before === after) return next;
  if (before.startsWith(after) || (after.length >= MIN_OVERLAP && before.includes(after))) return previous;
  if (after.startsWith(before) || (before.length >= MIN_OVERLAP && after.includes(before))) return next;
  for (let size = Math.min(previous.length, next.length); size >= MIN_OVERLAP; size -= 1) {
    if (previous.endsWith(next.slice(0, size))) return previous + next.slice(size);
  }
  let shared = 0;
  const shortest = Math.min(before.length, after.length);
  while (shared < shortest && before[shared] === after[shared]) shared += 1;
  if (shared >= Math.max(MIN_OVERLAP, shortest * 0.6)) return after.length >= before.length * 0.8 ? next : previous;
  return null;
}

function matchingBlock(open, from, speaker, text) {
  let mergeable = -1;
  for (let index = from; index < open.length; index += 1) {
    if (open[index].speaker !== speaker) continue;
    if (plain(open[index].text) === plain(text)) return index;
    if (mergeable < 0 && mergeText(open[index].text, text) !== null) mergeable = index;
  }
  return mergeable;
}

/**
 * Turns what Meet shows on each reading into segments. Meet keeps the recent captions on screen, with one
 * block per turn of a person, so the blocks of a reading are matched in order with those of the reading before:
 * a block that is still there keeps its segment and only a new block starts another.
 */
export class CaptionTracker {
  constructor(selfName = "") {
    this.selfName = selfName;
    this.next = 0;
    this.open = [];
  }

  ingest(blocks, now) {
    const changed = [];
    const shown = [];
    let from = 0;
    for (const block of blocks) {
      const speaker = speakerName(block.speaker, this.selfName);
      const text = block.text.replace(/\s+/g, " ").trim();
      if (!speaker || !text) continue;
      const index = matchingBlock(this.open, from, speaker, text);
      if (index < 0) {
        const created = { seq: this.next, at: now.toISOString(), speaker, text: text.slice(0, 4000) };
        this.next += 1;
        shown.push(created);
        changed.push({ ...created });
        continue;
      }
      const current = this.open[index];
      const merged = mergeText(current.text, text);
      if (merged !== current.text) {
        current.text = merged;
        changed.push({ ...current });
      }
      shown.push(current);
      from = index + 1;
    }
    this.open = shown;
    return changed;
  }
}
