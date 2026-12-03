import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { saveBuildFiles } from "./build-files.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("files sent with a Construir request", () => {
  it("copies the chat attachments to a folder of the work directory with safe, distinct names", () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-build-files-"));
    dirs.push(root);
    const store = new AttachmentStore(openMigratedDatabase(":memory:"), join(root, "attachments"));
    const first = store.save({ name: "../../diseño.pdf", mediaType: "application/pdf", data: Buffer.from("pdf uno") }, new Date());
    const second = store.save({ name: "diseño.pdf", mediaType: "application/pdf", data: Buffer.from("pdf dos") }, new Date());
    const files = saveBuildFiles(store, join(root, "work"), [first?.id as string, second?.id as string, "no-existe"]);
    expect(files?.dir).toMatch(/^build\/inbox\/\d+-[0-9a-f]{8}$/);
    expect(files?.names).toHaveLength(2);
    expect(files?.names.every((name) => !name.includes("/") && !name.startsWith("."))).toBe(true);
    for (const [index, name] of (files?.names ?? []).entries()) expect(readFileSync(join(root, "work", files?.dir as string, name), "utf8")).toBe(index === 0 ? "pdf uno" : "pdf dos");
  });

  it("does nothing when none of the attachments exist", () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-build-files-"));
    dirs.push(root);
    const store = new AttachmentStore(openMigratedDatabase(":memory:"), join(root, "attachments"));
    expect(saveBuildFiles(store, join(root, "work"), ["nada"])).toBeUndefined();
  });
});
