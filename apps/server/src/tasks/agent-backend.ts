import type { z } from "zod";

export type AgentRole = "planner" | "executor" | "reviewer";

export type AgentErrorCode =
  | "budget"
  | "max_turns"
  | "usage_limit"
  | "auth"
  | "unavailable"
  | "cancelled"
  | "plan_reserve"
  | "timeout"
  | "invalid_output"
  | "model_policy"
  /** The stored session could not be continued and the run changed nothing, so a fresh session is safe. */
  | "resume_failed"
  | "internal";

export interface AgentDirs {
  /** Working directory. The executor may write here; the other roles may not. */
  cwd: string;
  /** Extra directories the agent may read but never write. */
  readable: string[];
  /** Root that holds every task; anything under it outside `cwd` and `readable` is off limits. */
  forbiddenRoot: string;
}

export interface AgentRunRequest {
  role: AgentRole;
  taskId: string;
  prompt: string;
  dirs: AgentDirs;
  outputSchema: z.ZodType;
  resumeSessionId?: string;
  signal: AbortSignal;
  /** A deep search: more time and turns, researcher subagents and a reader that renders pages. */
  research?: boolean;
  /** Workflow-specific JARVIS tools; implementations may ignore these only when unused. */
  dynamicTools?: AgentDynamicTool[];
}

export interface AgentDynamicTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** `recoverable` marks a refusal the tool answered on purpose: nothing changed and the turn can go on. */
  invoke(args: unknown): Promise<{ success: boolean; contentItems: ({ type: "inputText"; text: string } | { type: "inputImage"; imageUrl: string })[]; exitCode?: number; recoverable?: boolean }>;
}

export interface AgentRunResult {
  output?: unknown;
  sessionId?: string;
  costUsd: number;
  turns: number;
  models: string[];
  /** Highest plan usage reported during the session, as a fraction of the window, and when that window resets (epoch ms). Only subscription logins report it. */
  plan?: { utilization: number; resetsAt?: number };
  error?: { code: AgentErrorCode; message: string; retryAfterMs?: number };
}

/**
 * Runs one agent session for one phase of a task. Implementations own the model, tools
 * and sandbox; the runner owns state, limits and retries.
 */
export interface AgentBackend {
  readonly name: string;
  /** Whether agents can execute commands (tests, builds) in this deployment. */
  readonly runsCommands: boolean;
  run(request: AgentRunRequest): Promise<AgentRunResult>;
}

export const retryableAgentErrors: ReadonlySet<AgentErrorCode> = new Set<AgentErrorCode>(["unavailable", "timeout", "internal", "resume_failed"]);

/** Failures of the provider itself, not of the work: the next provider may take over. */
export const providerFailoverErrors: ReadonlySet<AgentErrorCode> = new Set<AgentErrorCode>(["usage_limit", "auth", "unavailable", "timeout"]);
