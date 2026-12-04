import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startCodexBridge } from "./codex-bridge.js";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

describe("credential-isolated Codex bridge", () => {
  it("forwards framed App Server RPC bytes through a private Unix socket", async () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-codex-bridge-"));
    roots.push(root);
    const binary = join(root, "fake-codex");
    writeFileSync(binary, "#!/bin/sh\nexec cat\n");
    chmodSync(binary, 0o755);
    const socketPath = join(root, "bridge.sock");
    const server = startCodexBridge(socketPath, binary, root);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      expect(statSync(socketPath).mode & 0o777).toBe(0o600);
      const echoed = await new Promise<string>((resolve, reject) => {
        const socket = createConnection(socketPath);
        socket.once("error", reject);
        socket.once("connect", () => socket.write('{"mode":"chat","webSearch":"disabled"}\n{"id":1,"method":"initialize"}\n'));
        socket.once("data", (data: Buffer) => { socket.end(); resolve(data.toString("utf8")); });
      });
      expect(echoed).toBe('{"id":1,"method":"initialize"}\n');
      expect(readFileSync(binary, "utf8")).toContain("exec cat");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects invalid handshakes without starting Codex", async () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-codex-bridge-bad-"));
    roots.push(root);
    const socketPath = join(root, "bridge.sock");
    const server = startCodexBridge(socketPath, "/bin/false", root);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = createConnection(socketPath);
        socket.once("error", reject);
        socket.once("connect", () => socket.write('{"mode":"write-anywhere","webSearch":"live"}\n'));
        socket.once("close", () => resolve());
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
