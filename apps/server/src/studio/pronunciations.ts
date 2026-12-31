import { z } from "zod";
import type { Db } from "../db/database.js";
import type { PronunciationRule } from "../videos/speech-line.js";

export const PronunciationInput = z.object({
  client: z.string().trim().max(60).default(""),
  word: z.string().trim().regex(/^[\p{L}\p{N}][\p{L}\p{N}.&+'-]{0,39}$/u, "una sola palabra"),
  say: z.string().trim().min(1).max(80).regex(/^[^[\]<>{}]+$/, "sin corchetes ni llaves"),
});
export type PronunciationInput = z.infer<typeof PronunciationInput>;

export interface Pronunciation extends PronunciationInput {
  updatedAt: string;
}

const plain = (value: string) => value.normalize("NFC").toLowerCase();

/** How the voice says the words it gets wrong, for every video or for one client's. Captions and texts keep the real spelling. */
export class PronunciationStore {
  constructor(private readonly db: Db) {}

  list(): Pronunciation[] {
    return this.db.prepare("SELECT client, word, say, updated_at AS updatedAt FROM studio_pronunciations ORDER BY client, word").all() as Pronunciation[];
  }

  save(input: PronunciationInput, now: Date): void {
    this.db
      .prepare("INSERT INTO studio_pronunciations (client, word, say, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(client, word) DO UPDATE SET say = excluded.say, updated_at = excluded.updated_at")
      .run(plain(input.client), plain(input.word), input.say, now.toISOString());
  }

  remove(client: string, word: string): boolean {
    return this.db.prepare("DELETE FROM studio_pronunciations WHERE client = ? AND word = ?").run(plain(client), plain(word)).changes > 0;
  }

  /** The rules of a video: the general ones, with the client's own on top. */
  rulesFor(client?: string): PronunciationRule[] {
    const rules = new Map<string, string>();
    for (const item of this.list().filter((entry) => entry.client === "")) rules.set(item.word, item.say);
    if (client) for (const item of this.list().filter((entry) => entry.client === plain(client))) rules.set(item.word, item.say);
    return [...rules].map(([word, say]) => ({ word, say }));
  }
}
