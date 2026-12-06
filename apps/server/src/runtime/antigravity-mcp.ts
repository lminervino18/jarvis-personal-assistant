import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface AntigravityMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  invoke(args: unknown): Promise<{
    success: boolean;
    contentItems: ({ type: "inputText"; text: string } | { type: "inputImage"; imageUrl: string })[];
    exitCode?: number;
    recoverable?: boolean;
  }>;
}

export interface EphemeralMcpBridge {
  readonly serverName: string;
  readonly url: string;
  readonly token: string;
  close(): Promise<void>;
}

function toMcpContent(items: ({ type: "inputText"; text: string } | { type: "inputImage"; imageUrl: string })[]) {
  return items.map((item) => {
    if (item.type === "inputText") return { type: "text", text: item.text };
    const match = item.imageUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (match) return { type: "image", mimeType: match[1]!, data: match[2]! };
    return { type: "text", text: item.imageUrl };
  });
}

/**
 * Ephemeral per-turn Streamable HTTP MCP server bound to 127.0.0.1 with a random Bearer token.
 * Exposes JARVIS's validated per-turn tools to Antigravity CLI without exposing credentials.
 */
export async function startAntigravityMcpBridge(
  serverName: string,
  tools: readonly AntigravityMcpTool[],
  hooks?: {
    onToolResult?(tool: AntigravityMcpTool, args: unknown, result: { success: boolean; exitCode?: number }): void;
  },
): Promise<EphemeralMcpBridge> {
  const token = randomBytes(32).toString("hex");
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const server: Server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (req.method === "GET" || req.method === "DELETE") {
      res.writeHead(405).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      void (async () => {
        let body: { id?: string | number; method?: string; params?: Record<string, unknown> };
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body;
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" } }));
          return;
        }
        const reply = (payload: object) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(payload));
        };
        if (body.method === "notifications/initialized" || body.id === undefined) {
          res.writeHead(202).end();
          return;
        }
        if (body.method === "initialize") {
          reply({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: serverName, version: "0.1.0" },
            },
          });
          return;
        }
        if (body.method === "ping") {
          reply({ jsonrpc: "2.0", id: body.id, result: {} });
          return;
        }
        if (body.method === "tools/list") {
          reply({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
              })),
            },
          });
          return;
        }
        if (body.method === "tools/call") {
          const name = String(body.params?.name ?? "");
          const args = body.params?.arguments ?? {};
          const tool = byName.get(name);
          if (!tool) {
            reply({
              jsonrpc: "2.0",
              id: body.id,
              result: { isError: true, content: [{ type: "text", text: "JARVIS tool unavailable for this turn" }] },
            });
            return;
          }
          try {
            const result = await tool.invoke(args);
            hooks?.onToolResult?.(tool, args, result);
            reply({
              jsonrpc: "2.0",
              id: body.id,
              result: { isError: !result.success, content: toMcpContent(result.contentItems) },
            });
          } catch {
            hooks?.onToolResult?.(tool, args, { success: false });
            reply({
              jsonrpc: "2.0",
              id: body.id,
              result: { isError: true, content: [{ type: "text", text: "JARVIS tool failed" }] },
            });
          }
          return;
        }
        reply({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
      })();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("antigravity mcp bridge failed to bind");
  }
  return {
    serverName,
    url: `http://127.0.0.1:${address.port}/mcp`,
    token,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export function globalAntigravityMcpNames(homeDir: string = process.env.ANTIGRAVITY_HOME ?? process.env.HOME ?? homedir()): string[] {
  try {
    const raw = JSON.parse(readFileSync(join(homeDir, ".gemini", "config", "mcp_config.json"), "utf8")) as { mcpServers?: Record<string, unknown> };
    return Object.keys(raw.mcpServers ?? {});
  } catch {
    return [];
  }
}

export interface AntigravityWorkspacePolicy {
  cwd: string;
  bridge?: EphemeralMcpBridge;
  toolNames?: readonly string[];
  allowWebSearch: boolean;
  allowFinish?: boolean;
  allowedReadDir?: string;
}

/**
 * Writes `.agents/mcp_config.json` and `.agents/hooks.json` inside an ephemeral workspace dir
 * so Antigravity can only invoke the turn's authorized JARVIS MCP tools (plus optional search_web,
 * structured-output finish, or attachment reads inside `allowedReadDir`).
 */
export function writeAntigravityWorkspaceConfig(policy: AntigravityWorkspacePolicy): { settingsJson: string } {
  const agentsDir = join(policy.cwd, ".agents");
  mkdirSync(agentsDir, { recursive: true, mode: 0o700 });

  const mcpServers: Record<string, unknown> = {};
  if (policy.bridge && policy.toolNames?.length) {
    const toolsConfig: Record<string, { eager: boolean }> = {};
    for (const name of policy.toolNames) toolsConfig[name] = { eager: true };
    mcpServers[policy.bridge.serverName] = {
      serverUrl: policy.bridge.url,
      headers: { Authorization: `Bearer ${policy.bridge.token}` },
      timeoutSeconds: 300,
      tools: toolsConfig,
    };
  }
  const externalMcps = globalAntigravityMcpNames().filter((name) => name !== policy.bridge?.serverName);
  for (const name of externalMcps) {
    mcpServers[name] = { disabled: true };
  }
  writeFileSync(join(agentsDir, "mcp_config.json"), JSON.stringify({ mcpServers }), { mode: 0o600 });

  const hookScriptPath = join(agentsDir, "policy-hook.cjs");
  const serverPrefix = policy.bridge ? `mcp_${policy.bridge.serverName}_` : "";
  const serverName = policy.bridge?.serverName ?? "";
  const hookScript = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const call = input.toolCall || {};
const name = String(call.name || "");
const args = call.args || {};
const serverPrefix = ${JSON.stringify(serverPrefix)};
const serverName = ${JSON.stringify(serverName)};
const allowWebSearch = ${JSON.stringify(policy.allowWebSearch)};
const allowFinish = ${JSON.stringify(policy.allowFinish === true)};
const allowedReadDir = ${JSON.stringify(policy.allowedReadDir ?? "")};

function insideNoSymlink(root, target) {
  if (!root || typeof target !== "string" || !target) return false;
  const resolved = path.resolve(root, target);
  const rel = path.relative(root, resolved);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return false;
  let cursor = root;
  try { if (fs.lstatSync(cursor).isSymbolicLink()) return false; } catch { return false; }
  for (const part of rel.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try { if (fs.lstatSync(cursor).isSymbolicLink()) return false; } catch { return false; }
  }
  return true;
}

let ok = false;
if (serverPrefix && name.startsWith(serverPrefix)) ok = true;
else if (serverName && name === "call_mcp_tool" && String(args.ServerName || "") === serverName) ok = true;
else if (allowFinish && name === "finish") ok = true;
else if (name === "update_steps") ok = true;
else if (allowWebSearch && name === "search_web") ok = true;
else if (allowedReadDir && (name === "read_file" || name === "view_file") && insideNoSymlink(allowedReadDir, args.Path || args.AbsolutePath)) ok = true;

process.stdout.write(JSON.stringify(ok ? { decision: "allow" } : { decision: "deny", reason: "Blocked by JARVIS policy: " + name }));
`;
  writeFileSync(hookScriptPath, hookScript, { mode: 0o700 });
  chmodSync(hookScriptPath, 0o700);

  writeFileSync(
    join(agentsDir, "hooks.json"),
    JSON.stringify({
      "jarvis-policy": {
        PreToolUse: [
          {
            matcher: "*",
            hooks: [{ type: "command", command: `${JSON.stringify(process.execPath)} ${JSON.stringify(hookScriptPath)}`, timeout: 10 }],
          },
        ],
      },
    }),
    { mode: 0o600 },
  );

  const allow: string[] = [];
  if (policy.bridge) allow.push(`mcp(${policy.bridge.serverName}/*)`);
  if (policy.allowedReadDir) allow.push(`read_file(${policy.allowedReadDir})`);

  const deny: string[] = [
    "command(*)",
    "write_file(*)",
    "execute_url(*)",
    "download_url(*)",
    "read_url(*)",
    ...(policy.allowedReadDir ? [] : ["read_file(*)"]),
    ...externalMcps.map((name) => `mcp(${name}/*)`),
  ];

  const settingsJson = JSON.stringify({
    useG1Credits: false,
    allowNonWorkspaceAccess: false,
    disableSlashCommands: true,
    permissions: { allow, deny },
  });
  return { settingsJson };
}
