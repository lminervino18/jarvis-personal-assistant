const TRAILING_INCOMPLETE = new Set([
  "y", "e", "o", "u", "ni", "pero", "que", "porque", "como", "cuando", "donde", "si", "sino", "aunque", "mientras", "entonces",
  "de", "del", "a", "al", "en", "con", "para", "por", "sin", "sobre", "entre", "hasta", "desde", "hacia", "segun",
  "el", "la", "los", "las", "lo", "un", "una", "unos", "unas", "mi", "mis", "tu", "tus", "su", "sus", "nuestro", "nuestra",
  "este", "esta", "estos", "estas", "ese", "esa", "esos", "esas", "aquel", "cual", "quien", "cuyo",
  "me", "te", "se", "le", "les", "nos",
  "eh", "em", "ehm", "mm", "mmm", "tipo", "osea", "digo", "perdon", "bueno",
  "quiero", "queria", "necesito", "podes", "podrias", "puedo", "tengo", "voy", "vamos", "hay", "es", "son", "esta", "estoy",
  "mas", "muy", "tambien", "tan",
]);
const TRAILING_PHRASES = ["o sea", "mejor dicho", "es decir", "no espera", "no espera que"];
const SHORT_ANSWERS = new Set(["si", "no", "dale", "ok", "okay", "listo", "gracias", "chau", "bueno", "claro", "perfecto", "joya", "genial", "obvio"]);

function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isShortAnswer(folded: string): boolean {
  const words = folded.split(" ");
  return words.length <= 2 && words.every((word) => SHORT_ANSWERS.has(word));
}

/**
 * Whether a transcript at a pause sounds like a finished turn in Rioplatense Spanish. A trailing
 * connector ("quiero que…", "el de…"), an open ellipsis or comma, or a self-correction marker
 * ("perdón", "o sea") means the owner is probably still talking. A final period or question mark is
 * only a hint: Whisper ends almost any clip cut at a pause with one.
 */
export function turnLooksComplete(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/(\.\.\.|…|,|;|:|-)$/.test(trimmed)) return false;
  if (/[?!¿¡]$/.test(trimmed)) return true;
  const folded = fold(trimmed);
  if (!folded) return false;
  if (TRAILING_PHRASES.some((phrase) => folded === phrase || folded.endsWith(` ${phrase}`))) return false;
  if (isShortAnswer(folded)) return true;
  return !TRAILING_INCOMPLETE.has(folded.split(" ").at(-1) ?? "");
}

/** Silence, beyond the phone's own pause, before the server closes a turn that is not a short answer. */
export const END_OF_TURN_WAIT_MS = { open: 1500, short: 500 } as const;

/**
 * How long to wait after a pause before closing the turn, from what was heard up to it (Whisper's
 * checkpoint or the phone's own text). Only a short answer ("sí", "dale") closes at once; anything
 * else that sounds finished, ends in a full stop or has no words waits a little, since its final
 * punctuation is provisional; words that hang on a connector, a comma or an ellipsis, or no text yet,
 * get the longest wait, so a natural pause in the middle of a sentence is kept.
 */
export function endOfTurnWaitMs(text: string | undefined): number {
  if (text === undefined) return END_OF_TURN_WAIT_MS.open;
  const trimmed = text.trim();
  if (!/\p{L}/u.test(trimmed)) return END_OF_TURN_WAIT_MS.short;
  if (!turnLooksComplete(trimmed)) return /[^.]\.$/.test(trimmed) ? END_OF_TURN_WAIT_MS.short : END_OF_TURN_WAIT_MS.open;
  return isShortAnswer(fold(trimmed)) ? 0 : END_OF_TURN_WAIT_MS.short;
}
