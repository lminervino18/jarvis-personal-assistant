import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Keeps a token in a file another installation on the same host mounts read-only (the studio's
 * workspace reads the owner's GitHub token this way), so nobody copies it by hand. Without a
 * token the file is removed.
 */
export function shareToken(path: string, token: string | undefined): void {
  if (!token) {
    rmSync(path, { force: true });
    return;
  }
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pending = join(dir, ".pending-token");
  writeFileSync(pending, token, { mode: 0o600 });
  renameSync(pending, path);
}
