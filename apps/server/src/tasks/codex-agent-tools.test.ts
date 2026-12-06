import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { AgentRunRequest } from "./agent-backend.js";
import { codexCommandSandboxArgs, createCodexAgentTools } from "./codex-agent-tools.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function request(role: AgentRunRequest["role"]): AgentRunRequest {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-agent-tools-"));
  dirs.push(cwd);
  return { role, taskId: "fixture", prompt: "work", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({}), signal: new AbortController().signal };
}

describe("Codex coding tools", () => {
  it("writes and reads inside the authorized workspace", async () => {
    const input = request("executor");
    const tools = createCodexAgentTools(input);
    expect((await tools.find((tool) => tool.name === "write_file")!.invoke({ path: "src/ok.txt", content: "LISTO\n" })).success).toBe(true);
    expect(readFileSync(join(input.dirs.cwd, "src/ok.txt"), "utf8")).toBe("LISTO\n");
    expect((await tools.find((tool) => tool.name === "read_file")!.invoke({ path: "src/ok.txt" })).contentItems[0]).toEqual({ type: "inputText", text: "LISTO\n" });
  });

  it("rejects traversal and symlink escapes", async () => {
    const input = request("executor");
    const tools = createCodexAgentTools(input);
    const write = tools.find((tool) => tool.name === "write_file")!;
    expect((await write.invoke({ path: "../outside.txt", content: "bad" })).success).toBe(false);
    const outside = mkdtempSync(join(tmpdir(), "jarvis-agent-tools-outside-"));
    dirs.push(outside);
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(outside, join(input.dirs.cwd, "link"));
    expect((await write.invoke({ path: "link/evil.txt", content: "bad" })).success).toBe(false);
    expect((await tools.find((tool) => tool.name === "read_file")!.invoke({ path: "link/secret.txt" })).success).toBe(false);
  });

  it("edits only an unambiguous match and searches without following symlinks", async () => {
    const input = request("executor");
    const tools = createCodexAgentTools(input);
    const write = tools.find((tool) => tool.name === "write_file")!;
    const edit = tools.find((tool) => tool.name === "edit_file")!;
    const search = tools.find((tool) => tool.name === "search_text")!;
    await write.invoke({ path: "src/main.ts", content: "const answer = 41;\n" });
    chmodSync(join(input.dirs.cwd, "src/main.ts"), 0o755);
    expect((await edit.invoke({ path: "src/main.ts", oldText: "41", newText: "42" })).success).toBe(true);
    expect(readFileSync(join(input.dirs.cwd, "src/main.ts"), "utf8")).toBe("const answer = 42;\n");
    expect(statSync(join(input.dirs.cwd, "src/main.ts")).mode & 0o777).toBe(0o755);
    expect((await edit.invoke({ path: "src/main.ts", oldText: "missing", newText: "0" })).success).toBe(false);
    expect((await search.invoke({ query: "answer" })).contentItems[0]).toMatchObject({ type: "inputText", text: expect.stringContaining("src/main.ts:1: const answer = 42;") });
    const outside = mkdtempSync(join(tmpdir(), "jarvis-search-outside-"));
    dirs.push(outside);
    writeFileSync(join(outside, "secret.txt"), "PRIVATE_TOKEN");
    symlinkSync(outside, join(input.dirs.cwd, "linked"));
    expect((await search.invoke({ query: "PRIVATE_TOKEN" })).contentItems[0]).toMatchObject({ type: "inputText", text: expect.stringContaining("Sin coincidencias") });
  });

  it("reads Git status without exposing a shell", async () => {
    const input = request("planner");
    execFileSync("git", ["init", "--quiet"], { cwd: input.dirs.cwd });
    writeFileSync(join(input.dirs.cwd, "new.txt"), "new");
    const status = await createCodexAgentTools(input).find((tool) => tool.name === "git_status")!.invoke({});
    expect(status.success).toBe(true);
    expect(status.contentItems[0]).toMatchObject({ type: "inputText", text: expect.stringContaining("new.txt") });
  });

  it("masks host Codex credentials and unrelated work before mounting one task for commands", () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-command-mounts-"));
    dirs.push(root);
    const workRoot = join(root, "work");
    const task = join(workRoot, "tasks", "t1", "work");
    const codexHome = join(root, "codex-home");
    mkdirSync(task, { recursive: true });
    mkdirSync(codexHome);
    const input = request("executor");
    input.dirs = { cwd: task, readable: [], forbiddenRoot: join(workRoot, "tasks") };
    const args = codexCommandSandboxArgs(input, "pnpm check", [codexHome]);
    expect(args.join(" ")).toContain(`--tmpfs ${workRoot}`);
    expect(args.join(" ")).toContain(`--tmpfs ${codexHome}`);
    expect(args.join(" ")).toContain("--tmpfs /tmp");
    expect(args.join(" ")).toContain(`--bind ${task} ${task}`);
    expect(args).toContain("--unshare-pid");
    expect(args).not.toContain("--unshare-net");
    expect(args.slice(-3)).toEqual(["/bin/sh", "-c", "pnpm check"]);
  });

  it("treats oversized run_command input as a recoverable validation error instead of a sandbox failure", async () => {
    const tools = createCodexAgentTools(request("executor"));
    const run = tools.find((tool) => tool.name === "run_command")!;
    const oversized = await run.invoke({ command: "x".repeat(16_001) });
    expect(oversized.success).toBe(false);
    expect(oversized.recoverable).toBe(true);
    expect(oversized.contentItems[0]).toMatchObject({ type: "inputText", text: expect.stringContaining("demasiado largo") });
  });

  it("keeps planner read-only and lets the independent reviewer run isolated checks", () => {
    expect(createCodexAgentTools(request("planner")).map((tool) => tool.name)).toEqual(["read_file", "view_image", "list_files", "search_text", "git_status"]);
    expect(createCodexAgentTools(request("reviewer")).map((tool) => tool.name)).toEqual(["read_file", "view_image", "list_files", "search_text", "git_status", "run_command"]);
  });

  it("views only images inside the authorized workspace", async () => {
    const input = request("reviewer");
    const tool = createCodexAgentTools(input).find((entry) => entry.name === "view_image")!;
    writeFileSync(join(input.dirs.cwd, "shield.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect((await tool.invoke({ path: "shield.png" })).contentItems[0]).toEqual({ type: "inputImage", imageUrl: "data:image/png;base64,iVBORw==" });
    expect((await tool.invoke({ path: "../secret.png" })).success).toBe(false);
    writeFileSync(join(input.dirs.cwd, "secret.txt"), "not an image");
    expect((await tool.invoke({ path: "secret.txt" })).success).toBe(false);
  });
});
