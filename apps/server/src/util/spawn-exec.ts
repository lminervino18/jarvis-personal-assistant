import { spawn } from "node:child_process";
import type { Exec } from "../publisher/publisher.js";

const MAX_OUTPUT_CHARS = 64 * 1024;

/** Runs a command without a shell and keeps the tail of its combined output; a timeout ends it with SIGTERM. */
export const spawnExec: Exec = (command, args, options) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-MAX_OUTPUT_CHARS);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => child.kill("SIGTERM"), options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 127, output: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output });
    });
  });

export const jsonLog = {
  info: (data: object, message: string) => void process.stdout.write(`${JSON.stringify({ level: "info", message, ...data })}\n`),
  warn: (data: object, message: string) => console.warn(JSON.stringify({ level: "warn", message, ...data })),
};
