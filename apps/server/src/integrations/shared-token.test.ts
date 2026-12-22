import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shareToken } from "./shared-token.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("a token shared with another installation", () => {
  it("is written for its owner alone, replaced, and removed when there is none", () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-shared-"));
    dirs.push(root);
    const path = join(root, "workspace-shared", "github-token");
    shareToken(path, "gho_synthetic_token_value");
    expect(readFileSync(path, "utf8")).toBe("gho_synthetic_token_value");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    shareToken(path, "gho_synthetic_second_value");
    expect(readFileSync(path, "utf8")).toBe("gho_synthetic_second_value");
    expect(readdirSync(join(root, "workspace-shared"))).toEqual(["github-token"]);
    shareToken(path, undefined);
    expect(existsSync(path)).toBe(false);
  });
});
