import { describe, expect, it } from "vitest";
import { agentEnvironment } from "./claude-agent-backend.js";

const config = { baseEnv: { PATH: "/usr/bin", SECRET: "x" }, subagentModel: "claude-haiku-5-5", oauthToken: "agent-token" };

describe("the environment of a Claude Code process", () => {
  it("keeps the token out of the commands of a confined agent", () => {
    expect(agentEnvironment(config)).toMatchObject({ PATH: "/usr/bin", CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1", CLAUDE_CODE_OAUTH_TOKEN: "agent-token" });
    expect(agentEnvironment(config)).not.toHaveProperty("SECRET");
    expect(agentEnvironment(config)).toMatchObject({ DO_NOT_TRACK: "1", ASTRO_TELEMETRY_DISABLED: "1" });
  });

  it("leaves Construir unconfined", () => {
    expect(agentEnvironment(config, false)).not.toHaveProperty("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB");
  });
});
