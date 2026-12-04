import { describe, expect, it } from "vitest";
import {
  antigravityPoolsForFamily,
  isForeignModel,
  parseStructuredJson,
  resolveAntigravityModel,
  resolveClaudeModel,
  resolveCodexModel,
} from "./model-profiles.js";

describe("model-profiles", () => {
  it("maps JARVIS responsibilities to Claude Sonnet and Haiku consistently", () => {
    expect(resolveClaudeModel("chat")).toEqual({ model: "claude-sonnet-5-5", effort: "low" });
    expect(resolveClaudeModel("fast")).toEqual({ model: "claude-haiku-5-5", effort: "low" });
    expect(resolveClaudeModel("subagent")).toEqual({ model: "claude-haiku-5-5", effort: "low" });
    expect(resolveClaudeModel("planner")).toEqual({ model: "claude-sonnet-5-5", effort: "medium" });
    expect(resolveClaudeModel("completion")).toEqual({ model: "claude-sonnet-5-5", effort: "medium" });
  });

  it("maps Codex roles to catalog models and role-appropriate reasoning effort", () => {
    const catalog = [
      { model: "gpt-6.2-sol", isDefault: true, supportedEfforts: ["low", "medium", "high"] },
      { model: "gpt-6.2-mini", isDefault: false, supportedEfforts: ["low", "medium"] },
    ];
    expect(resolveCodexModel("chat", catalog)).toEqual({ model: "gpt-6.2-sol", effort: "low" });
    expect(resolveCodexModel("fast", catalog)).toEqual({ model: "gpt-6.2-mini", effort: "low" });
    expect(resolveCodexModel("planner", catalog)).toEqual({ model: "gpt-6.2-sol", effort: "high" });
    expect(resolveCodexModel("executor", catalog)).toEqual({ model: "gpt-6.2-sol", effort: "medium" });
    expect(resolveCodexModel("reviewer", catalog)).toEqual({ model: "gpt-6.2-sol", effort: "high" });
  });

  it("resolves Antigravity models for both Gemini and Claude pools against the live catalog", () => {
    const proCatalog = [
      "gemini-4-neon-medium",
      "gemini-4-carbon-medium",
      "gemini-4-hydrogen-medium",
      "gemini-4-hydrogen-low",
      "claude-opus-5-5-low",
      "claude-sonnet-5-5-low",
      "claude-sonnet-5-5-medium",
      "claude-sonnet-5-5-high",
    ];
    expect(resolveAntigravityModel("chat", "gemini", proCatalog)).toEqual({ model: "gemini-4-hydrogen-medium", pool: "gemini" });
    expect(resolveAntigravityModel("fast", "gemini", proCatalog)).toEqual({ model: "gemini-4-hydrogen-low", pool: "gemini" });
    expect(resolveAntigravityModel("executor", "gemini", proCatalog)).toEqual({ model: "gemini-4-carbon-medium", pool: "gemini" });
    expect(resolveAntigravityModel("planner", "gemini", proCatalog)).toEqual({ model: "gemini-4-neon-medium", pool: "gemini" });
    expect(resolveAntigravityModel("chat", "claude", proCatalog)).toEqual({ model: "claude-sonnet-5-5-low", pool: "claude" });
    expect(resolveAntigravityModel("planner", "claude", proCatalog)).toEqual({ model: "claude-opus-5-5-low", pool: "claude" });
    expect(resolveAntigravityModel("reviewer", "claude", proCatalog)).toEqual({ model: "claude-sonnet-5-5-high", pool: "claude" });
  });

  it("falls back cleanly when an account only has Hydrogen models in Antigravity", () => {
    const freeCatalog = ["gemini-4-hydrogen-high", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-low"];
    expect(resolveAntigravityModel("planner", "gemini", freeCatalog)).toEqual({ model: "gemini-4-hydrogen-high", pool: "gemini" });
    expect(resolveAntigravityModel("executor", "gemini", freeCatalog)).toEqual({ model: "gemini-4-hydrogen-medium", pool: "gemini" });
  });

  it("orders Antigravity pools according to configured model family", () => {
    expect(antigravityPoolsForFamily("auto")).toEqual(["gemini", "claude"]);
    expect(antigravityPoolsForFamily("auto", "claude")).toEqual(["claude", "gemini"]);
    expect(antigravityPoolsForFamily("gemini")).toEqual(["gemini"]);
    expect(antigravityPoolsForFamily("claude")).toEqual(["claude"]);
  });

  it("identifies foreign provider models so failover strips incompatible model overrides", () => {
    expect(isForeignModel("codex", "claude-sonnet-5-5")).toBe(true);
    expect(isForeignModel("antigravity", "claude-haiku-5-5")).toBe(true);
    expect(isForeignModel("antigravity", "gemini-4-neon-medium")).toBe(false);
    expect(isForeignModel("claude", "gpt-6.2-sol")).toBe(true);
    expect(isForeignModel("claude", "claude-sonnet-5-5")).toBe(false);
  });

  it("parses direct and fenced JSON outputs", () => {
    expect(parseStructuredJson('{"ok":true}')).toEqual({ ok: true });
    expect(parseStructuredJson('```json\n{"ok":true}\n```')).toEqual({ ok: true });
    expect(() => parseStructuredJson("not json")).toThrow();
  });
});
