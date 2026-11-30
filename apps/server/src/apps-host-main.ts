import { z } from "zod";
import { AppHost } from "./apps/app-host.js";
import { jsonLog as log, spawnExec as exec } from "./util/spawn-exec.js";

const Env = z.object({
  APPS_SPOOL_DIR: z.string().min(1).default("/srv/jarvis-publish/apps"),
  APPS_RUNTIME_DIR: z.string().min(1).default("/srv/jarvis-apps"),
  PUBLISH_SIGNING_KEY: z.string().min(32),
  APPS_IMAGE: z.string().min(1).default("node:24-trixie-slim"),
  APPS_NETWORK: z.string().min(1).default("jarvis_apps"),
  APPS_MEMORY: z.string().regex(/^\d+[mg]$/).default("256m"),
  APPS_CPUS: z.string().regex(/^\d+(\.\d+)?$/).default("0.5"),
});

const env = Env.parse(process.env);
const user = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
const host = new AppHost(
  {
    spoolDir: env.APPS_SPOOL_DIR,
    runtimeDir: env.APPS_RUNTIME_DIR,
    signingKey: env.PUBLISH_SIGNING_KEY,
    image: env.APPS_IMAGE,
    network: env.APPS_NETWORK,
    memory: env.APPS_MEMORY,
    cpus: env.APPS_CPUS,
    user,
  },
  exec,
  log,
);
await host.runPending();
