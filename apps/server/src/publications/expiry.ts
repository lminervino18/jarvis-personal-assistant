const DAY_MS = 86_400_000;

/** Pages and apps on the public domain go away this many days after their last change, unless the owner keeps them. */
export const PUBLICATION_DAYS = 7;

export function publicationExpiry(now: Date): string {
  return new Date(now.getTime() + PUBLICATION_DAYS * DAY_MS).toISOString();
}
