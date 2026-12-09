import { readFileSync } from "node:fs";
import { z } from "zod";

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
