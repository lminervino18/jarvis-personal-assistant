import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const SongTaste = z.enum(["favorite", "hidden"]);
export type SongTaste = z.infer<typeof SongTaste>;
const Tastes = z.record(z.string(), SongTaste);

/** What people think of each catalog song, kept next to the songs: a favorite is chosen more, a hidden one never again. */
export class SongTastes {
  private readonly path: string;

  constructor(private readonly root: string) {
    this.path = join(root, "tastes.json");
  }

  all(): Record<string, SongTaste> {
    return existsSync(this.path) ? Tastes.parse(JSON.parse(readFileSync(this.path, "utf8"))) : {};
  }

  set(songId: string, taste: SongTaste | undefined): void {
    const { [songId]: _, ...rest } = this.all();
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    writeFileSync(`${this.path}.part`, JSON.stringify(taste ? { ...rest, [songId]: taste } : rest));
    renameSync(`${this.path}.part`, this.path);
  }
}
