const KEEP = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s)>\]]+/g;
const EDGE = String.raw`(?<![\p{L}\p{N}*_])`;
const EDGE_AFTER = String.raw`(?![\p{L}\p{N}*_])`;

const triple = new RegExp(`${EDGE}\\*\\*\\*(?=\\S)([^\\n]*?\\S)\\*\\*\\*${EDGE_AFTER}`, "gu");
const bold = new RegExp(`${EDGE}\\*\\*(?=\\S)([^\\n]*?\\S)\\*\\*${EDGE_AFTER}`, "gu");
const struck = new RegExp(`${EDGE}~~(?=\\S)([^\\n]*?\\S)~~${EDGE_AFTER}`, "gu");

/**
 * The chat writes Markdown; WhatsApp has its own marks (*bold*, _italic_, ~strike~). A text
 * written for the chat becomes one WhatsApp shows right: «**bold**» to «*bold*», headings in bold,
 * «~~x~~» to «~x~», links as «text: url», bullets as «- ». Single asterisks are left as they
 * are, since in WhatsApp they already mean bold. Code and links stay untouched.
 */
export function toWhatsAppText(text: string): string {
  const linked = text.replace(/!?\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_all, label: string, url: string) => (label.trim() === url ? url : `${label}: ${url}`));
  const kept: string[] = [];
  const hidden = linked.replace(KEEP, (match) => `${kept.push(match) - 1}`);
  const converted = hidden
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(?=\D)(.+?)[ \t]*#*[ \t]*$/gm, (_all, title: string) => `*${title.replace(/\*\*/g, "").trim()}*`)
    .replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, "")
    .replace(/^([ \t]*)\*[ \t]+/gm, "$1- ")
    .replace(triple, "*_$1_*")
    .replace(bold, "*$1*")
    .replace(struck, "~$1~")
    .replace(/\n{3,}/g, "\n\n");
  return converted.replace(/(\d+)/g, (_all, index: string) => kept[Number(index)] ?? "").trim();
}
