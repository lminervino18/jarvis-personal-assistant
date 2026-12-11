import { z } from "zod";
import { runPendingOps, ServerOps } from "./ops/server-ops.js";
import { GithubActions, githubRepo } from "./publisher/ci.js";
import { Publisher } from "./publisher/publisher.js";
import { jsonLog as log, spawnExec as exec } from "./util/spawn-exec.js";

const Env = z.object({
  PUBLISH_DIR: z.string().min(1),
  PUBLISH_SIGNING_KEY: z.string().min(32),
  PUBLISH_FETCH_URL: z.string().min(1),
  PUBLISH_PUSH_URL: z.string().min(1),
  PUBLISH_SSH_KEY: z.string().min(1),
  PUBLISH_KNOWN_HOSTS: z.string().min(1),
  PUBLISH_AUTHOR_NAME: z.string().min(1),
  PUBLISH_AUTHOR_EMAIL: z.string().min(3),
  JARVIS_DIR: z.string().min(1).default("/opt/jarvis"),
  PUBLISH_CHECK_TIMEOUT_MINUTES: z.coerce.number().int().min(1).max(120).default(30),
  PUBLISH_DEPLOY_TIMEOUT_MINUTES: z.coerce.number().int().min(1).max(120).default(45),
});

const env = Env.parse(process.env);
const publisher = new Publisher(
  {
    dir: env.PUBLISH_DIR,
    signingKey: env.PUBLISH_SIGNING_KEY,
    fetchUrl: env.PUBLISH_FETCH_URL,
    pushUrl: env.PUBLISH_PUSH_URL,
    sshKey: env.PUBLISH_SSH_KEY,
    knownHosts: env.PUBLISH_KNOWN_HOSTS,
    authorName: env.PUBLISH_AUTHOR_NAME,
    authorEmail: env.PUBLISH_AUTHOR_EMAIL,
    jarvisDir: env.JARVIS_DIR,
    checkTimeoutMs: env.PUBLISH_CHECK_TIMEOUT_MINUTES * 60_000,
    deployTimeoutMs: env.PUBLISH_DEPLOY_TIMEOUT_MINUTES * 60_000,
  },
  exec,
  new GithubActions(githubRepo(env.PUBLISH_FETCH_URL)),
  log,
);
const ops = new ServerOps({ jarvisDir: env.JARVIS_DIR, spoolDir: env.PUBLISH_DIR }, exec);
await publisher.runPending(() => runPendingOps(env.PUBLISH_DIR, ops, log));
