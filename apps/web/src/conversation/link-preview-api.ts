import { LinkPreview } from "@jarvis/contracts";

const answered = new Map<string, LinkPreview | null>();
const asking = new Map<string, Promise<LinkPreview | null>>();

/** What the server already said about a link in this session: its preview, null for none, undefined when not asked yet. */
export function knownLinkPreview(url: string): LinkPreview | null | undefined {
  return answered.get(url);
}

async function ask(url: string): Promise<LinkPreview | null> {
  const response = await fetch(`/api/link-preview?url=${encodeURIComponent(url)}`, { credentials: "same-origin" }).catch(() => null);
  if (!response) return null;
  const parsed = response.status === 200 ? LinkPreview.safeParse(await response.json().catch(() => null)) : undefined;
  const preview = parsed?.success ? parsed.data : null;
  answered.set(url, preview);
  return preview;
}

/** The preview of a link, asked once per session; null when it has none. A link asked while offline is asked again next time. */
export function loadLinkPreview(url: string): Promise<LinkPreview | null> {
  const known = answered.get(url);
  if (known !== undefined) return Promise.resolve(known);
  const pending = asking.get(url) ?? ask(url).finally(() => asking.delete(url));
  asking.set(url, pending);
  return pending;
}
