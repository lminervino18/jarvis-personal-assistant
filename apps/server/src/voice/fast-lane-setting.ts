import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";

const Stored = z.object({ enabled: z.boolean() });

/** Whether the owner switched the fast lane on; kept in a file so it survives restarts and applies at the next turn. */
export class FastLaneSetting {
  private value: boolean;

  constructor(private readonly path: string, defaultOn: boolean) {
    let stored: boolean | undefined;
    try {
      stored = Stored.parse(JSON.parse(readFileSync(path, "utf8"))).enabled;
    } catch {
      stored = undefined;
    }
    this.value = stored ?? defaultOn;
  }

  get enabled(): boolean {
    return this.value;
  }

  set(enabled: boolean): void {
    writeFileSync(`${this.path}.tmp`, JSON.stringify({ enabled }), { mode: 0o600 });
    renameSync(`${this.path}.tmp`, this.path);
    this.value = enabled;
  }
}

export function registerFastLaneRoutes(app: FastifyInstance, helpers: RouteHelpers, setting: FastLaneSetting | undefined): void {
  app.get("/api/voice/fast-lane", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return { available: setting !== undefined, enabled: setting?.enabled ?? false };
  });
  app.put("/api/voice/fast-lane", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const body = Stored.safeParse(request.body);
    if (!setting || !body.success) return reply.code(setting ? 400 : 409).send({ error: setting ? "invalid" : "unavailable" });
    setting.set(body.data.enabled);
    return { available: true, enabled: setting.enabled };
  });
}
