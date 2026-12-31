import { sanitizeForSpeech } from "../voice/sanitizer.js";

/** One stretch of narration: what is said and shown, and the acting direction only the voice receives. */
export interface SpokenLine {
  text: string;
  direction?: string;
}

export interface PronunciationRule {
  word: string;
  /** A respelling, or IPA between slashes for the models that read it. */
  say: string;
}

/** The text a voice model gets, and how many of its tokens belong to each word people read. */
export interface SpeechText {
  said: string;
  shown: { text: string; skip: number; tokens: number }[];
}

const tokensOf = (text: string) => text.split(/\s+/).filter(Boolean);

/** Only v3 and v4 act on directions in brackets; any other model would read them out. */
export function takesDirections(model: string): boolean {
  return /v3|v4/.test(model);
}

function pronounce(word: string, rules: ReadonlyMap<string, string>, model: string): string {
  const [, before = "", core = "", after = ""] = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(word) ?? [];
  const say = rules.get(core.normalize("NFC").toLowerCase());
  if (!say || (say.startsWith("/") && !/v4/.test(model))) return word;
  return `${before}${say}${after}`;
}

/** A stretch of speech ends like a sentence, so the voice lets its tone fall, unless a comma says the next one goes on with it. */
function closeSentence(text: string): string {
  return text && !/[.!?…:;,]$/.test(text) ? `${text}.` : text;
}

/** Turns a line into the text the model speaks: respelled words and directions stay out of what people read. */
export function speechText(line: SpokenLine, rules: readonly PronunciationRule[], model: string): SpeechText {
  const words = tokensOf(closeSentence(sanitizeForSpeech(line.text)));
  const known = new Map(rules.map((rule) => [rule.word.normalize("NFC").toLowerCase(), rule.say]));
  const direction = line.direction && takesDirections(model) ? `[${line.direction}]` : "";
  const said = words.map((word) => pronounce(word, known, model));
  return {
    said: [direction, ...said].filter(Boolean).join(" "),
    shown: words.map((text, index) => ({ text, skip: index === 0 ? tokensOf(direction).length : 0, tokens: tokensOf(said[index]!).length })),
  };
}

/** Gives the times of a take back to the words people read. */
export function shownWords<T extends { text: string; startMs: number; endMs: number }>(spoken: readonly T[], lines: readonly SpeechText[]): { text: string; startMs: number; endMs: number }[] {
  const shown = lines.flatMap((line) => line.shown);
  if (shown.reduce((sum, word) => sum + word.skip + word.tokens, 0) !== spoken.length) throw new Error("the take does not match its script");
  let at = 0;
  return shown.map((word) => {
    at += word.skip;
    const own = spoken.slice(at, at + word.tokens);
    at += word.tokens;
    return { text: word.text, startMs: own[0]!.startMs, endMs: own[own.length - 1]!.endMs };
  });
}
