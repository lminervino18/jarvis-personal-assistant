import { decodeEntities } from "../integrations/google/text.js";
import type { GmailService } from "../integrations/gmail/gmail-service.js";

/** One thing to read for work requests: a platform's mail or a forum post. Its text is third-party data. */
export interface LeadInput {
  key: string;
  source: string;
  text: string;
  url?: string;
}

export type GmailReader = Pick<GmailService, "search" | "getThread">;

const PLATFORMS: Record<string, string> = { "upwork.com": "upwork", "workana.com": "workana", "linkedin.com": "linkedin", "contra.com": "contra", "fiverr.com": "fiverr" };
export const PLATFORM_QUERY = `from:(${Object.keys(PLATFORMS).join(" OR ")}) newer_than:2d`;
const ACCOUNT_MAIL = /verification code|security code|one-time|c[oó]digo de (verificaci[oó]n|seguridad|acceso)|contrase[ñn]a|password|sign-?in|inicio de sesi[oó]n|new login|nuevo acceso|invoice|factura|receipt|recibo/i;
const MAIL_TEXT_LIMIT = 6_000;
const MAIL_SEARCH_LIMIT = 40;

const HN_API = "https://hn.algolia.com/api/v1";
const HN_THREAD = /^Ask HN: Freelancer\? Seeking freelancer\?/i;
const HN_SEEKING = /^\s*SEEKING FREELANCER/i;
const HN_MAX_AGE_MS = 3 * 24 * 3_600_000;
const HN_TEXT_LIMIT = 4_000;

/** The platform a mail comes from, by the sender's domain; undefined for anyone else. */
export function platformOf(from: string): string | undefined {
  const domain = from.match(/@([a-z0-9.-]+)/i)?.[1]?.toLowerCase();
  if (!domain) return undefined;
  const match = Object.keys(PLATFORMS).find((root) => domain === root || domain.endsWith(`.${root}`));
  return match ? PLATFORMS[match] : undefined;
}

/**
 * The platforms' recent mails that were not read yet. Account mails (codes, passwords, invoices) are
 * never sent to the model: they are returned in `skipped` so they count as read.
 */
export async function mailInputs(gmail: GmailReader, unseen: (keys: string[]) => Set<string>): Promise<{ inputs: LeadInput[]; skipped: string[] }> {
  const found = await gmail.search("all", PLATFORM_QUERY, MAIL_SEARCH_LIMIT);
  const candidates = found.items.filter((message) => platformOf(message.from));
  const fresh = unseen(candidates.map((message) => `gmail:${message.messageId}`));
  const inputs: LeadInput[] = [];
  const skipped: string[] = [];
  for (const message of candidates) {
    const key = `gmail:${message.messageId}`;
    if (!fresh.has(key)) continue;
    if (ACCOUNT_MAIL.test(message.subject)) {
      skipped.push(key);
      continue;
    }
    const thread = await gmail.getThread(message.account, message.threadId);
    const full = thread.messages.find((item) => item.messageId === message.messageId);
    const body = full?.body ?? message.snippet;
    inputs.push({ key, source: platformOf(message.from) as string, text: `${message.subject}\n\n${body}`.slice(0, MAIL_TEXT_LIMIT) });
  }
  return { inputs, skipped };
}

function plainText(html: string): string {
  return decodeEntities(html.replace(/<p>/gi, "\n\n").replace(/<[^>]+>/g, "")).replace(/&#x2F;/gi, "/").trim();
}

interface HnHit { objectID: string; title?: string }
interface HnItem { id: number; text?: string | null; created_at?: string; children?: HnItem[] }

/** Requests posted in the last days on Hacker News's monthly «Freelancer? Seeking freelancer?» thread. */
export async function hackerNewsInputs(fetchFn: typeof fetch, now: Date): Promise<LeadInput[]> {
  const search = await fetchFn(`${HN_API}/search_by_date?tags=story,author_whoishiring&query=freelancer&hitsPerPage=5`);
  if (!search.ok) throw new Error(`hacker news search: ${search.status}`);
  const story = ((await search.json()) as { hits: HnHit[] }).hits.find((hit) => HN_THREAD.test(hit.title ?? ""));
  if (!story) return [];
  const thread = await fetchFn(`${HN_API}/items/${story.objectID}`);
  if (!thread.ok) throw new Error(`hacker news thread: ${thread.status}`);
  const comments = ((await thread.json()) as HnItem).children ?? [];
  return comments
    .filter((comment) => comment.text && comment.created_at && now.getTime() - Date.parse(comment.created_at) <= HN_MAX_AGE_MS)
    .map((comment) => ({ comment, text: plainText(comment.text as string) }))
    .filter(({ text }) => HN_SEEKING.test(text))
    .map(({ comment, text }) => ({ key: `hn:${comment.id}`, source: "hn", url: `https://news.ycombinator.com/item?id=${comment.id}`, text: text.slice(0, HN_TEXT_LIMIT) }));
}
