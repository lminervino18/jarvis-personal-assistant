import { connectCodexBridge, parseHello, startCodexBridge } from "./runtime/codex-bridge.js";

const socket = process.env.CODEX_BRIDGE_SOCKET ?? "/codex-bridge/bridge.sock";
if (process.argv[2] === "serve") {
  startCodexBridge(socket, process.env.CODEX_BINARY ?? "codex", process.env.CODEX_CHAT_CWD ?? "/data/codex-chat");
} else if (process.argv[2] === "client") {
  const hello = parseHello(JSON.stringify({ mode: process.argv[3], webSearch: process.argv[4] }));
  if (!hello) process.exitCode = 2;
  else void connectCodexBridge(socket, hello).catch(() => { process.exitCode = 1; });
} else process.exitCode = 2;
