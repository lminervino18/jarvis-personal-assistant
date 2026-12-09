import { decodeEntities } from "../integrations/google/text.js";
import type { GmailService } from "../integrations/gmail/gmail-service.js";

/** One thing to read for work requests: a platform's mail or a forum post. Its text is third-party data. */
export interface LeadInput {
  key: string;
  source: string;
  text: string;
  url?: string;
}

export type GmailReader = Pick<GmailService, "search" | "getThread" | "send" | "emailFor">;

const PLATFORMS: Record<string, string> = { "upwork.com": "upwork", "workana.com": "workana", "linkedin.com": "linkedin", "contra.com": "contra", "fiverr.com": "fiverr" };
export const PLATFORM_QUERY = `from:(${Object.keys(PLATFORMS).join(" OR ")}) newer_than:2d`;
const ACCOUNT_MAIL = /verification code|security code|one-time|c[oó]digo de (verificaci[oó]n|seguridad|acceso)|contrase[ñn]a|password|sign-?in|inicio de sesi[oó]n|new login|nuevo acceso|invoice|factura|receipt|recibo/i;
const MAIL_TEXT_LIMIT = 6_000;
const MAIL_SEARCH_LIMIT = 40;

const HN_API = "https://hn.algolia.com/api/v1";
const HN_THREADS = [
  { query: "Who is hiring", title: /^Ask HN: Who is hiring\?/i, wanted: (head: string) => /contract|freelance|part[- ]time/i.test(head) && /remote/i.test(head) },
  { query: "Seeking freelancer", title: /^Ask HN: Freelancer\? Seeking freelancer\?/i, wanted: (head: string) => /^\s*SEEKING FREELANCER/i.test(head) },
];
const HN_THREAD_MIN_COMMENTS = 10;
const HN_MAX_AGE_MS = 10 * 24 * 3_600_000;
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
  return decodeEntities(html.replace(/<p>/gi, "\n\n").replace(/<[^>]+>/g, "")).trim();
}

interface HnHit { objectID: string; title?: string; created_at?: string; num_comments?: number }
interface HnItem { id: number; text?: string | null; created_at?: string; children?: HnItem[] }

async function hnJson<T>(fetchFn: typeof fetch, path: string): Promise<T> {
  const response = await fetchFn(`${HN_API}/${path}`);
  if (!response.ok) throw new Error(`hacker news: ${response.status}`);
  return (await response.json()) as T;
}

/**
 * Work offered in the last days on Hacker News's monthly threads: remote contract, freelance or part-time
 * roles from «Who is hiring?» and requests from «Freelancer? Seeking freelancer?». The thread is the newest
 * with that title and some activity, whoever posted it, so stray copies with a couple of comments are left out.
 */
export async function hackerNewsInputs(fetchFn: typeof fetch, now: Date): Promise<LeadInput[]> {
  const inputs: LeadInput[] = [];
  for (const thread of HN_THREADS) {
    const { hits } = await hnJson<{ hits: HnHit[] }>(fetchFn, `search_by_date?tags=story&hitsPerPage=10&query=${encodeURIComponent(`"${thread.query}"`)}`);
    const story = hits.find((hit) => thread.title.test(hit.title ?? "") && (hit.num_comments ?? 0) >= HN_THREAD_MIN_COMMENTS);
    if (!story) continue;
    const comments = (await hnJson<HnItem>(fetchFn, `items/${story.objectID}`)).children ?? [];
    for (const comment of comments) {
      if (!comment.text || !comment.created_at || now.getTime() - Date.parse(comment.created_at) > HN_MAX_AGE_MS) continue;
      const text = plainText(comment.text);
      if (!thread.wanted(text.split("\n")[0] ?? "")) continue;
      inputs.push({ key: `hn:${comment.id}`, source: "hn", url: `https://news.ycombinator.com/item?id=${comment.id}`, text: text.slice(0, HN_TEXT_LIMIT) });
    }
  }
  return inputs;
}
