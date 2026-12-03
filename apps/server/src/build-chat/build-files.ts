import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AttachmentStore } from "../attachments/attachment-store.js";

/** Files the owner sends with a Construir request: the folder under the work directory, and their names. */
export interface BuildFiles {
  dir: string;
  names: string[];
}

const KEEP_DAYS = 14;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

const safeName = (name: string) => Array.from(name).filter((char) => char.charCodeAt(0) >= 32).join("").replace(/[\\/]/g, "_").replace(/^\.+/, "_").slice(0, 120) || "archivo";

/** Forgets what the owner sent more than two weeks ago: the folders are named after the moment they were made. */
function purgeOld(inbox: string): void {
  const limit = Date.now() - KEEP_DAYS * 86_400_000;
  for (const name of existsSync(inbox) ? readdirSync(inbox) : []) if (Number(name.split("-")[0]) < limit) rmSync(join(inbox, name), { recursive: true, force: true });
}

/** Copies chat attachments into `<workDir>/build/inbox/<id>/` so the Construir agent in the runner can read them. */
export function saveBuildFiles(attachments: AttachmentStore, workDir: string, ids: readonly string[]): BuildFiles | undefined {
  let total = 0;
  const found = ids.flatMap((id) => {
    const stored = attachments.read(id);
    if (!stored || total + stored.data.length > MAX_TOTAL_BYTES) return [];
    total += stored.data.length;
    return [stored];
  });
  if (found.length === 0) return undefined;
  purgeOld(join(workDir, "build", "inbox"));
  const dir = join("build", "inbox", `${Date.now()}-${randomUUID().slice(0, 8)}`);
  const target = join(workDir, dir);
  mkdirSync(target, { recursive: true });
  const names: string[] = [];
  for (const { attachment, data } of found) {
    let name = safeName(attachment.name);
    for (let n = 2; existsSync(join(target, name)); n++) name = safeName(attachment.name).replace(/(\.[^.]*)?$/, ` (${n})$1`);
    writeFileSync(join(target, name), data);
    names.push(name);
  }
  return { dir, names };
}
