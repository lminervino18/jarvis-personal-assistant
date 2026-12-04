import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { dirname } from "node:path";
import { disabledConfiguredMcpArgs, safeCodexEnv } from "./codex-runtime.js";

const MAX_HELLO_BYTES = 1024;
type Hello = { mode: "chat" | "agent"; webSearch: "live" | "disabled" };

export function parseHello(line: string): Hello | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== "object") return undefined;
    const hello = value as Record<string, unknown>;
    if (hello.mode !== "chat" && hello.mode !== "agent") return undefined;
    if (hello.webSearch !== "live" && hello.webSearch !== "disabled") return undefined;
    return hello as Hello;
  } catch { return undefined; }
}

function appServerArgs(hello: Hello): string[] {
  return ["app-server", "--listen", "stdio://", "-c", "model_provider=\"openai\"", "-c", "approval_policy=\"never\"", "-c", `sandbox_mode="${hello.mode === "chat" ? "read-only" : "workspace-write"}"`, "-c", `web_search="${hello.webSearch}"`, "-c", "mcp_servers={}", ...disabledConfiguredMcpArgs(), ...(hello.mode === "chat" ? ["-c", "features.shell_tool=false"] : []), "-c", "features.apps=false"];
}

/** Runs in the credential-only sidecar; no /data, /work or service tokens are mounted here. */
export function startCodexBridge(socketPath: string, binary: string, cwd: string): Server {
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  if (existsSync(socketPath)) {
    if (!lstatSync(socketPath).isSocket()) throw new Error("Codex bridge path is not a socket");
    rmSync(socketPath);
  }
  const server = createServer((client) => {
    let helloBuffer = Buffer.alloc(0);
    let child: ChildProcessWithoutNullStreams | undefined;
    let finished = false;
    const stop = () => {
      if (finished) return;
      finished = true;
      child?.kill();
      client.destroy();
    };
    client.on("error", stop);
    client.on("close", stop);
    client.on("data", (chunk: Buffer) => {
      if (child) return;
      helloBuffer = Buffer.concat([helloBuffer, chunk]);
      const newline = helloBuffer.indexOf(10);
      if (newline < 0) { if (helloBuffer.length > MAX_HELLO_BYTES) stop(); return; }
      if (newline > MAX_HELLO_BYTES) { stop(); return; }
      const hello = parseHello(helloBuffer.subarray(0, newline).toString("utf8"));
      if (!hello) { stop(); return; }
      client.removeAllListeners("data");
      child = spawn(binary, appServerArgs(hello), { cwd, env: safeCodexEnv(), stdio: ["pipe", "pipe", "pipe"] });
      child.stderr.resume();
      child.on("error", stop);
      child.on("exit", stop);
      const initial = helloBuffer.subarray(newline + 1);
      if (initial.length) child.stdin.write(initial);
      client.pipe(child.stdin);
      child.stdout.pipe(client);
    });
  });
  server.listen(socketPath, () => chmodSync(socketPath, 0o600));
  return server;
}

/** Runs in JARVIS's server container; proxies only bytes, never Codex credentials. */
export function connectCodexBridge(socketPath: string, hello: Hello): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.removeListener("error", reject);
      socket.write(`${JSON.stringify(hello)}\n`);
      process.stdin.pipe(socket);
      socket.pipe(process.stdout);
      socket.on("close", () => resolve());
      socket.on("error", reject);
      process.stdin.on("end", () => socket.end());
    });
  });
}
