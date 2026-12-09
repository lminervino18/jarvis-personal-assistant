import { readFileSync } from "node:fs";
import type { GmailAccountLabel } from "@jarvis/contracts";
import { z } from "zod";
import type { GmailService } from "../integrations/gmail/gmail-service.js";

const ACCOUNTS: GmailAccountLabel[] = ["personal", "work"];

const Settings = z.object({
  meetUrl: z.url().startsWith("https://meet.google.com/").optional(),
  applyFrom: z.email().optional(),
});

export type ClientSettings = z.infer<typeof Settings>;

/**
 * The owner's settings for the clients system, from a JSON kept on the server outside Git: the fixed
 * Meet link and the Gmail address applications go out from. Empty when the file is missing or invalid.
 */
export function readClientSettings(path: string): ClientSettings {
  try {
    return Settings.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return {};
  }
}

/** The connected Gmail account whose address is applyFrom: applications and answers to clients go out from it. */
export function applySender(gmail: Pick<GmailService, "emailFor"> | undefined, settingsPath: string): GmailAccountLabel | undefined {
  const from = readClientSettings(settingsPath).applyFrom?.toLowerCase();
  if (!from || !gmail) return undefined;
  return ACCOUNTS.find((label) => gmail.emailFor(label)?.toLowerCase() === from);
}
