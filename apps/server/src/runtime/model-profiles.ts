import type { ModelProviderId, ModelRole, RuntimeErrorCode } from "@jarvis/contracts";

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";
export type AntigravityModelFamily = "auto" | "gemini" | "claude";
export type AntigravityQuotaPool = "gemini" | "claude";

export interface ResolvedModel {
  model?: string;
  effort?: ReasoningEffort;
  pool?: AntigravityQuotaPool;
}

export interface CodexCatalogEntry {
  model: string;
  isDefault?: boolean;
  defaultEffort?: string;
  supportedEfforts?: string[];
}

export const ALL_PROVIDERS: readonly ModelProviderId[] = ["claude", "codex", "antigravity"];

export const PROVIDER_LABELS: Record<ModelProviderId, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
};

export class RuntimeCompletionError extends Error {
  constructor(
    readonly code: RuntimeErrorCode,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "RuntimeCompletionError";
  }
}

export const ROLE_EFFORT: Record<ModelRole, ReasoningEffort> = {
  chat: "low",
  fast: "low",
  completion: "medium",
  planner: "medium",
  executor: "medium",
  reviewer: "medium",
  subagent: "low",
};

const CODEX_ROLE_EFFORT: Record<ModelRole, ReasoningEffort> = {
  chat: "low",
  fast: "low",
  completion: "medium",
  planner: "high",
  executor: "medium",
  reviewer: "high",
  subagent: "low",
};

const ANTIGRAVITY_GEMINI_PREFERENCES: Record<ModelRole, readonly string[]> = {
  chat: ["gemini-4-hydrogen-medium", "gemini-4-carbon-medium", "gemini-4-neon-medium", "gemini-4-hydrogen-low"],
  fast: ["gemini-4-hydrogen-low", "gemini-4-hydrogen-medium", "gemini-4-carbon-low"],
  completion: ["gemini-4-carbon-medium", "gemini-4-neon-medium", "gemini-4-hydrogen-medium"],
  planner: ["gemini-4-neon-medium", "gemini-4-neon-high", "gemini-4-carbon-high", "gemini-4-hydrogen-high"],
  executor: ["gemini-4-carbon-medium", "gemini-4-neon-medium", "gemini-4-hydrogen-medium"],
  reviewer: ["gemini-4-neon-medium", "gemini-4-carbon-high", "gemini-4-hydrogen-high"],
  subagent: ["gemini-4-hydrogen-low", "gemini-4-hydrogen-medium"],
};

const ANTIGRAVITY_CLAUDE_PREFERENCES: Record<ModelRole, readonly string[]> = {
  chat: ["claude-sonnet-5-5-low", "claude-sonnet-5-5-medium"],
  fast: ["claude-sonnet-5-5-low", "claude-sonnet-5-5-medium"],
  completion: ["claude-sonnet-5-5-medium", "claude-sonnet-5-5-low"],
  planner: ["claude-opus-5-5-low", "claude-sonnet-5-5-high", "claude-sonnet-5-5-medium"],
  executor: ["claude-sonnet-5-5-medium", "claude-sonnet-5-5-high", "claude-sonnet-5-5-low"],
  reviewer: ["claude-sonnet-5-5-high", "claude-opus-5-5-low", "claude-sonnet-5-5-medium"],
  subagent: ["claude-sonnet-5-5-low", "claude-sonnet-5-5-medium"],
};

export function isForeignModel(provider: ModelProviderId, model: string | undefined): boolean {
  if (!model) return false;
  const lower = model.toLowerCase();
  if (provider === "claude") return lower.startsWith("gpt-") || lower.startsWith("gemini-") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4");
  if (provider === "codex") return lower.startsWith("claude-") || lower.startsWith("gemini-") || lower === "sonnet" || lower === "haiku" || lower === "opus";
  return lower.startsWith("gpt-") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4") || lower === "claude-haiku-5-5" || lower === "claude-sonnet-5-5" || lower === "sonnet" || lower === "haiku";
}

export function resolveClaudeModel(
  role: ModelRole,
  options: { model?: string; summaryModel?: string; effort?: ReasoningEffort; explicitModel?: string; explicitEffort?: ReasoningEffort } = {},
): ResolvedModel {
  if (options.explicitModel) {
    return { model: options.explicitModel, effort: options.explicitEffort ?? ROLE_EFFORT[role] };
  }
  const fast = role === "fast" || role === "subagent";
  const model = fast ? (options.summaryModel ?? "claude-haiku-5-5") : (options.model ?? "claude-sonnet-5-5");
  const effort = options.explicitEffort ?? (role === "chat" && options.effort ? options.effort : ROLE_EFFORT[role]);
  return { model, effort };
}

export function resolveCodexModel(
  role: ModelRole,
  catalog: readonly CodexCatalogEntry[] = [],
  overrides: Partial<Record<ModelRole | "default" | "agent", string>> = {},
): ResolvedModel {
  const isAgent = role === "planner" || role === "executor" || role === "reviewer" || role === "subagent";
  const explicit = overrides[role] ?? (isAgent ? overrides.agent : undefined) ?? overrides.default;
  const defaultEntry = catalog.find((entry) => entry.isDefault) ?? catalog[0];
  const fastEntry = role === "fast" || role === "subagent"
    ? catalog.find((entry) => /(?:mini|fast|nano|lite|haiku)/i.test(entry.model)) ?? defaultEntry
    : defaultEntry;
  const chosenEntry = explicit ? catalog.find((entry) => entry.model === explicit) : fastEntry;
  const model = explicit ?? chosenEntry?.model;
  const desired = CODEX_ROLE_EFFORT[role];
  const supported = chosenEntry?.supportedEfforts;
  const effort = supported?.length
    ? (supported.includes(desired) ? desired : (supported.includes("medium") ? "medium" : supported[0] as ReasoningEffort))
    : desired;
  return { ...(model ? { model } : {}), effort };
}

export function antigravityPoolForModel(model: string): AntigravityQuotaPool {
  return model.toLowerCase().startsWith("claude-") ? "claude" : "gemini";
}

export function antigravityPoolsForFamily(family: AntigravityModelFamily, preferredPool?: AntigravityQuotaPool): AntigravityQuotaPool[] {
  if (family === "gemini") return ["gemini"];
  if (family === "claude") return ["claude"];
  return preferredPool === "claude" ? ["claude", "gemini"] : ["gemini", "claude"];
}

export function resolveAntigravityModel(
  role: ModelRole,
  pool: AntigravityQuotaPool,
  availableModels: readonly string[] = [],
  overrides: Partial<Record<ModelRole | "default" | "agent", string>> = {},
): ResolvedModel {
  const isAgent = role === "planner" || role === "executor" || role === "reviewer" || role === "subagent";
  const explicit = overrides[role] ?? (isAgent ? overrides.agent : undefined) ?? overrides.default;
  if (explicit && (!availableModels.length || availableModels.includes(explicit))) {
    return { model: explicit, pool: antigravityPoolForModel(explicit) };
  }
  const preferences = pool === "claude" ? ANTIGRAVITY_CLAUDE_PREFERENCES[role] : ANTIGRAVITY_GEMINI_PREFERENCES[role];
  if (availableModels.length > 0) {
    const match = preferences.find((candidate) => availableModels.includes(candidate));
    if (match) return { model: match, pool };
    const familyFallback = availableModels.find((candidate) => antigravityPoolForModel(candidate) === pool);
    if (familyFallback) return { model: familyFallback, pool };
  }
  return { model: preferences[0], pool };
}

/** Parses direct JSON output or a single fenced JSON block returned by a coding agent. */
export function parseStructuredJson(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i);
    if (fenced?.[1]) return JSON.parse(fenced[1].trim());
    throw new Error("invalid structured json");
  }
}
