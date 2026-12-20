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

export function mergeText(previous, next) {
  if (next === previous || previous.includes(next)) return previous;
  if (next.includes(previous)) return next;
  const largest = Math.min(previous.length, next.length);
  for (let size = largest; size >= MIN_OVERLAP; size -= 1) {
    if (previous.endsWith(next.slice(0, size))) return previous + next.slice(size);
  }
  return null;
}

export class CaptionTracker {
  constructor(selfName = "") {
    this.selfName = selfName;
    this.next = 0;
    this.open = new Map();
  }

  ingest(blocks, now) {
    const changed = [];
    const seen = new Set();
    for (const block of blocks) {
      const speaker = speakerName(block.speaker, this.selfName);
      const text = block.text.replace(/\s+/g, " ").trim();
      if (!speaker || !text) continue;
      seen.add(speaker);
      const current = this.open.get(speaker);
      const merged = current ? mergeText(current.text, text) : null;
      if (current && merged !== null) {
        if (merged !== current.text) {
          current.text = merged;
          changed.push({ ...current });
        }
        continue;
      }
      const created = { seq: this.next, at: now.toISOString(), speaker, text: text.slice(0, 4000) };
      this.next += 1;
      this.open.set(speaker, created);
      changed.push({ ...created });
    }
    for (const speaker of this.open.keys()) if (!seen.has(speaker)) this.open.delete(speaker);
    return changed;
  }
}
