import type { CompletionRequest, ModelProviderId, ModelRuntime, ProviderEnabledKey, RuntimeEvent, RuntimeTurnInput, ToolName } from "@jarvis/contracts";
import { MODEL_PROVIDERS, providerEnabledKey, stateChangingTools } from "@jarvis/contracts";
import { z } from "zod";
import { ALL_PROVIDERS, isForeignModel, type AntigravityModelFamily } from "./model-profiles.js";

export type ProviderId = ModelProviderId;
export type ProviderMode = "automatic" | ProviderId;
/** Talking (chat, voice, WhatsApp, summaries) and creating (Construir, apps, tasks, pages) can prefer different providers. */
export type Workload = "conversation" | "creation";

type EnabledFlags = Record<ProviderEnabledKey, boolean>;

export interface ProviderSettings extends Partial<EnabledFlags> {
  mode: ProviderMode;
  primary: ProviderId;
  antigravityFamily?: AntigravityModelFamily;
  fallbackOrder?: ProviderId[];
  creationOrder?: ProviderId[];
}

export interface NormalizedProviderSettings extends EnabledFlags {
  mode: ProviderMode;
  primary: ProviderId;
  antigravityFamily: AntigravityModelFamily;
  fallbackOrder: ProviderId[];
  creationOrder: ProviderId[];
}

export interface ProviderStatus {
  id: ProviderId;
  installed: boolean;
  enabled: boolean;
  available: boolean;
  retryAt?: string;
  lastError?: string;
  turns: number;
  averageResponseMs?: number;
  capabilities: ProviderCapabilities;
}

export interface ProviderCapabilities {
  streaming: boolean;
  sessions: boolean;
  jarvisTools: boolean;
  attachments: boolean;
  codeExecution: boolean;
}

export interface ProviderHealth {
  retryAt: number;
  lastError?: string;
  turns: number;
  totalMs: number;
}

export interface RouterState {
  switches: number;
  lastSwitch?: { from: ProviderId; to: ProviderId; reason: string; at: string };
  active?: ProviderId;
  activeModel?: string;
  health: Partial<Record<ProviderId, ProviderHealth>>;
  history: { provider: ProviderId; event: string; at: string }[];
}

export const DEFAULT_PROVIDER_SETTINGS: NormalizedProviderSettings = {
  mode: "automatic",
  primary: "claude",
  claudeEnabled: true,
  codexEnabled: false,
  antigravityEnabled: false,
  antigravityFamily: "auto",
  fallbackOrder: [...ALL_PROVIDERS],
  creationOrder: [...ALL_PROVIDERS],
};

const ProviderEnum = z.enum(MODEL_PROVIDERS);

/** The owner's provider settings as stored and sent by the web; missing switches take their defaults. */
export const ProviderSettingsSchema = z.object({
  mode: z.union([z.literal("automatic"), ProviderEnum]),
  primary: ProviderEnum,
  ...(Object.fromEntries(MODEL_PROVIDERS.map((id) => [providerEnabledKey(id), z.boolean().optional()])) as Record<ProviderEnabledKey, z.ZodOptional<z.ZodBoolean>>),
  antigravityFamily: z.enum(["auto", "gemini", "claude"]).optional(),
  fallbackOrder: z.array(ProviderEnum).optional(),
  creationOrder: z.array(ProviderEnum).optional(),
});

/** Parses stored or posted settings; anything invalid is `undefined`, never a partial guess. */
export function parseProviderSettings(value: unknown): NormalizedProviderSettings | undefined {
  const parsed = ProviderSettingsSchema.safeParse(value);
  return parsed.success ? normalizeProviderSettings(parsed.data) : undefined;
}

export function normalizeProviderOrder(primary: ProviderId, fallbackOrder?: readonly ProviderId[]): ProviderId[] {
  return [...new Set([primary, ...(fallbackOrder ?? []).filter((id) => ALL_PROVIDERS.includes(id)), ...ALL_PROVIDERS])];
}

export function normalizeProviderSettings(settings?: Partial<ProviderSettings>): NormalizedProviderSettings {
  const mode = settings?.mode && (settings.mode === "automatic" || ALL_PROVIDERS.includes(settings.mode))
    ? settings.mode
    : DEFAULT_PROVIDER_SETTINGS.mode;
  const primary = settings?.primary && ALL_PROVIDERS.includes(settings.primary)
    ? settings.primary
    : DEFAULT_PROVIDER_SETTINGS.primary;
  const family = settings?.antigravityFamily === "gemini" || settings?.antigravityFamily === "claude" || settings?.antigravityFamily === "auto"
    ? settings.antigravityFamily
    : DEFAULT_PROVIDER_SETTINGS.antigravityFamily;
  const enabled = Object.fromEntries(ALL_PROVIDERS.map((id) => [providerEnabledKey(id), isProviderEnabled(settings ?? {}, id)])) as EnabledFlags;
  const fallbackOrder = normalizeProviderOrder(primary, settings?.fallbackOrder);
  return { mode, primary, ...enabled, antigravityFamily: family, fallbackOrder, creationOrder: creationOrder(settings ?? {}) ?? fallbackOrder };
}

function creationOrder(settings: Partial<ProviderSettings>): ProviderId[] | undefined {
  const known = settings.creationOrder?.filter((id) => ALL_PROVIDERS.includes(id));
  return known?.length ? normalizeProviderOrder(known[0]!, known) : undefined;
}

export function isProviderEnabled(settings: Partial<EnabledFlags>, id: ProviderId): boolean {
  const key = providerEnabledKey(id);
  return settings[key] ?? DEFAULT_PROVIDER_SETTINGS[key];
}

/** The owner's order for one kind of work; creation follows conversation until the owner sets its own. */
export function providerOrder(settings: ProviderSettings, workload: Workload = "conversation"): ProviderId[] {
  if (settings.mode !== "automatic") return [settings.mode];
  return (workload === "creation" && creationOrder(settings)) || normalizeProviderOrder(settings.primary, settings.fallbackOrder);
}

/** The providers to try, in the owner's order: switched on and, when asked, accepted by `usable`. */
export function enabledProviders(settings: ProviderSettings, usable: (id: ProviderId) => boolean = () => true, workload: Workload = "conversation"): ProviderId[] {
  return providerOrder(settings, workload).filter((id) => isProviderEnabled(settings, id) && usable(id));
}

/** Claude's native session ids predate the other providers and stay unprefixed. */
const UNPREFIXED: ProviderId = "claude";

export function sessionOwner(sessionId: string | undefined): ProviderId | undefined {
  if (!sessionId) return undefined;
  return ALL_PROVIDERS.find((id) => id !== UNPREFIXED && sessionId.startsWith(`${id}:`)) ?? UNPREFIXED;
}

export function stripSessionPrefix(sessionId: string | undefined): string | undefined {
  const owner = sessionOwner(sessionId);
  return owner && owner !== UNPREFIXED ? sessionId!.slice(owner.length + 1) : sessionId;
}

export function prefixSessionId(provider: ProviderId, sessionId: string): string {
  return provider === UNPREFIXED ? sessionId : `${provider}:${sessionId}`;
}

const FAILOVER_ERRORS = new Set(["quota_exceeded", "auth_failed", "unavailable"]);
type FailoverCode = "quota_exceeded" | "auth_failed" | "unavailable";

/** Why a model could not answer when it is the provider's fault (quota, login, outage); undefined when the request itself failed. */
export function completionFailure(error: unknown): { code: FailoverCode; retryAfterMs?: number } | undefined {
  if (!error || typeof error !== "object") return undefined;
  const value = error as { code?: unknown; status?: unknown; message?: unknown; retryAfterMs?: unknown };
  const code = typeof value.code === "string" ? value.code.toLowerCase() : "";
  const message = typeof value.message === "string" ? value.message.toLowerCase() : "";
  const retryAfterMs = typeof value.retryAfterMs === "number" && Number.isFinite(value.retryAfterMs) && value.retryAfterMs > 0 ? value.retryAfterMs : undefined;
  const classified = code === "quota_exceeded" || /(?:usage[_ .-]limit|quota[_ .-]exceeded|quota exhausted)/.test(message) ? "quota_exceeded"
    : code === "auth_failed" || value.status === 401 || value.status === 403 || /(?:authentication failed|authentication required|not logged in|requires chatgpt subscription login)/.test(message) ? "auth_failed"
    : code === "unavailable" || value.status === 429 || typeof value.status === "number" && value.status >= 500 || /(?:provider unavailable|runtime unavailable|connection closed|timeout|rate[_ .-]limit)/.test(message) ? "unavailable"
    : undefined;
  return classified ? { code: classified, ...(retryAfterMs ? { retryAfterMs } : {}) } : undefined;
}

function continuation(previous: string, next: string): string {
  const limit = Math.min(previous.length, next.length, 4_000);
  for (let length = limit; length > 0; length--) {
    if (previous.endsWith(next.slice(0, length))) return next.slice(length);
  }
  return next;
}

const CAPABILITIES: Record<ProviderId, ProviderCapabilities> = {
  claude: { streaming: true, sessions: true, jarvisTools: true, attachments: true, codeExecution: false },
  codex: { streaming: true, sessions: true, jarvisTools: true, attachments: true, codeExecution: false },
  antigravity: { streaming: true, sessions: true, jarvisTools: true, attachments: true, codeExecution: false },
};

/** Routes only at a safe turn boundary. A partial answer or tool execution is never replayed. */
export class ProviderRouter implements ModelRuntime {
  readonly name = "provider-router";
  private settings: NormalizedProviderSettings;
  private readonly health = new Map<ProviderId, ProviderHealth>();
  private switches = 0;
  private lastSwitch?: { from: ProviderId; to: ProviderId; reason: string; at: string };
  private active?: ProviderId;
  private activeModel?: string;
  private history: RouterState["history"] = [];

  constructor(
    private readonly providers: Partial<Record<ProviderId, ModelRuntime>>,
    private readonly seed: (conversationId: string, turnId: string) => string | undefined,
    settings?: Partial<ProviderSettings>,
    private readonly now: () => number = Date.now,
    initial?: RouterState,
    private readonly persist?: (state: RouterState) => void,
    private readonly checkpoint?: (turnId: string) => string | undefined,
  ) {
    this.settings = normalizeProviderSettings(settings);
    for (const id of ALL_PROVIDERS) {
      this.health.set(id, initial?.health?.[id] ? { ...initial.health[id]! } : { retryAt: 0, turns: 0, totalMs: 0 });
    }
    this.switches = initial?.switches ?? 0;
    this.lastSwitch = initial?.lastSwitch;
    this.active = initial?.active;
    this.activeModel = initial?.activeModel;
    this.history = Array.isArray(initial?.history) ? initial.history : [];
  }

  state(): RouterState {
    return {
      switches: this.switches,
      ...(this.lastSwitch ? { lastSwitch: this.lastSwitch } : {}),
      ...(this.active ? { active: this.active } : {}),
      ...(this.activeModel ? { activeModel: this.activeModel } : {}),
      health: Object.fromEntries(ALL_PROVIDERS.map((id) => [id, { ...this.health.get(id)! }])),
      history: this.history.slice(-100),
    };
  }

  private record(id: ProviderId, event: string): void {
    this.history.push({ provider: id, event, at: new Date(this.now()).toISOString() });
    this.history = this.history.slice(-100);
    this.saveState();
  }

  private saveState(): void {
    try { this.persist?.(this.state()); } catch { /* metrics never fail a user turn */ }
  }

  /** Lets a resting provider be tried again now, as when the owner adds a Claude account while the others rest. */
  clearCooldown(id: ProviderId): void {
    const state = this.health.get(id)!;
    if (state.retryAt <= this.now()) return;
    state.retryAt = 0;
    state.lastError = undefined;
    this.saveState();
  }

  configure(settings: ProviderSettings): void {
    const parsed = parseProviderSettings(settings);
    if (!parsed) throw new Error("invalid provider settings");
    this.settings = parsed;
  }

  async summarize(prompt: string, signal: AbortSignal): Promise<string> {
    const ids = enabledProviders(this.settings, (id) => this.health.get(id)!.retryAt <= this.now());
    let lastError: unknown;
    for (const id of ids) {
      const provider = this.providers[id];
      if (!provider) continue;
      try {
        if (provider.summarize) return await provider.summarize(prompt, signal);
        if (provider.complete) return await provider.complete({ system: "Resumís conversaciones. Respondés solo con el resumen pedido, sin usar herramientas.", prompt, role: "fast", effort: "low" }, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        const failure = completionFailure(error);
        if (!failure) throw error;
        this.cooldown(id, failure);
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    throw new Error("summary runtime unavailable");
  }

  async complete(request: CompletionRequest, signal: AbortSignal): Promise<string> {
    const workload: Workload = request.role === "completion" ? "creation" : "conversation";
    const ids = enabledProviders(this.settings, (candidate) => !!this.providers[candidate]?.complete && this.health.get(candidate)!.retryAt <= this.now() && (!request.files?.length || CAPABILITIES[candidate].attachments), workload);
    if (!ids.length) throw new Error("completion runtime unavailable");
    let lastError: unknown;
    for (const id of ids) {
      const started = this.now();
      try {
        const adapted = isForeignModel(id, request.model) ? { ...request, model: undefined } : request;
        const result = await this.providers[id]!.complete!(adapted, signal);
        const state = this.health.get(id)!;
        state.retryAt = 0;
        state.lastError = undefined;
        state.turns++;
        state.totalMs += this.now() - started;
        this.saveState();
        return result;
      } catch (error) {
        if (signal.aborted) throw error;
        const failure = completionFailure(error);
        if (!failure) throw error;
        this.cooldown(id, failure);
        lastError = error;
      }
    }
    throw lastError;
  }

  warm(turnId: string, signal: AbortSignal): Promise<void> {
    return this.order()[0] === "claude" && this.settings.claudeEnabled && this.health.get("claude")!.retryAt <= this.now()
      ? this.providers.claude?.warm?.(turnId, signal) ?? Promise.resolve()
      : Promise.resolve();
  }

  prepare(turnId: string, resumeSessionId: string | undefined): void {
    if (this.order()[0] === "claude" && this.settings.claudeEnabled && this.health.get("claude")!.retryAt <= this.now()) {
      this.providers.claude?.prepare?.(turnId, sessionOwner(resumeSessionId) === "claude" ? resumeSessionId : undefined);
    }
  }

  discard(turnId: string): void { this.providers.claude?.discard?.(turnId); }

  snapshot() {
    const status = ALL_PROVIDERS.map((id): ProviderStatus => {
      const state = this.health.get(id)!;
      return {
        id,
        installed: !!this.providers[id],
        enabled: this.enabled(id),
        available: !!this.providers[id] && this.enabled(id) && state.retryAt <= this.now(),
        ...(state.retryAt > this.now() ? { retryAt: new Date(state.retryAt).toISOString() } : {}),
        ...(state.lastError ? { lastError: state.lastError } : {}),
        turns: state.turns,
        ...(state.turns ? { averageResponseMs: Math.round(state.totalMs / state.turns) } : {}),
        capabilities: CAPABILITIES[id],
      };
    });
    return { settings: this.settings, active: this.active, activeModel: this.activeModel, switches: this.switches, lastSwitch: this.lastSwitch, providers: status, history: this.history.slice(-20) };
  }

  private enabled(id: ProviderId): boolean {
    return isProviderEnabled(this.settings, id);
  }

  private order(): ProviderId[] {
    return providerOrder(this.settings);
  }

  /** When every eligible provider is cooling down, the first one back decides when to retry, never the last one tried. */
  private exhausted(eligible: readonly ProviderId[]): Extract<RuntimeEvent, { type: "error" }> | undefined {
    const now = this.now();
    const states = eligible.map((id) => this.health.get(id)!);
    if (!states.length || states.some((state) => state.retryAt <= now)) return undefined;
    const retryAfterMs = Math.min(...states.map((state) => state.retryAt)) - now;
    if (!states.every((state) => state.lastError === "quota_exceeded")) return { type: "error", code: "unavailable", message: "No AI provider is currently available", retryAfterMs };
    return { type: "error", code: "quota_exceeded", message: eligible.length > 1 ? "All enabled AI providers have exhausted quota" : "Selected AI provider has exhausted quota", retryAfterMs };
  }

  private cooldown(id: ProviderId, failure: { code: FailoverCode; retryAfterMs?: number }): void {
    const state = this.health.get(id)!;
    state.retryAt = this.now() + (failure.retryAfterMs !== undefined ? Math.max(5_000, failure.retryAfterMs) : failure.code === "quota_exceeded" ? 30 * 60_000 : failure.code === "auth_failed" ? 5 * 60_000 : 60_000);
    state.lastError = failure.code;
    this.record(id, failure.code);
  }

  async *runTurn(input: RuntimeTurnInput): AsyncIterable<RuntimeEvent> {
    const eligible = enabledProviders(this.settings, (id) => !!this.providers[id] && (!input.files?.length || CAPABILITIES[id].attachments));
    const candidates = eligible.filter((id) => this.health.get(id)!.retryAt <= this.now());
    if (!candidates.length) {
      yield this.exhausted(eligible) ?? { type: "error", code: input.files?.length ? "internal" : "unavailable", message: input.files?.length ? "No enabled AI provider can process attachments" : "No AI provider is currently available" };
      return;
    }
    let priorText = "";
    let priorCheckpoint = "";
    let handoffRecorded = false;
    for (const [index, id] of candidates.entries()) {
      const provider = this.providers[id]!;
      const originalProvider = sessionOwner(input.resumeSessionId);
      const resumeSessionId = originalProvider === id ? stripSessionPrefix(input.resumeSessionId) : undefined;
      const baseSeed = resumeSessionId ? input.seedContext : (input.seedContext ?? this.seed(input.conversationId, input.turnId));
      const seedContext = [baseSeed, priorCheckpoint].filter(Boolean).join("\n\n") || undefined;
      const providerInput = priorText || priorCheckpoint
        ? { ...input, text: `${input.text}${priorText ? `\n\n[JARVIS: el proveedor anterior agotó su cuota después de emitir este texto. Continuá desde ese punto sin repetirlo.]\n${priorText.slice(-4_000)}\n[Fin del texto ya emitido]` : ""}${priorCheckpoint ? "\n\n[JARVIS: ya hubo herramientas completadas; usá el checkpoint verificado del contexto y no repitas efectos.]" : ""}`, resumeSessionId, seedContext }
        : { ...input, resumeSessionId, seedContext };
      const started = this.now();
      let visible = false;
      let failedTool = false;
      const openTools = new Set<string>();
      let completedEffects = false;
      let emittedText = "";
      let bufferedText = "";
      let completed = false;
      let failure: Extract<RuntimeEvent, { type: "error" }> | undefined;
      try {
        for await (const event of provider.runTurn(providerInput)) {
          if (event.type === "error") { failure = event; continue; }
          if (event.type === "result") completed = true;
          if (event.type === "text_delta") {
            if (priorText) bufferedText += event.text;
            else { visible = true; emittedText += event.text; yield event; }
            continue;
          }
          if (event.type === "tool_start") { visible = true; if (event.name !== "web_search" && event.name !== "WebSearch" && event.name !== "search_web") openTools.add(event.toolUseId); }
          if (event.type === "tool_run") visible = true;
          if (event.type === "tool_end") {
            visible = true;
            openTools.delete(event.toolUseId);
            if (event.isError) failedTool = true;
            if (stateChangingTools.has(event.name.replace(/^(?:mcp__jarvis__|mcp_jarvis_)/, "") as ToolName)) completedEffects = true;
          }
          if (event.type === "session" || event.type === "result") {
            const sessionId = prefixSessionId(id, event.sessionId);
            if (event.type === "session") this.activeModel = event.model;
            if (event.type === "result" && priorText) {
              const addition = continuation(priorText, bufferedText || event.text);
              if (addition) yield { type: "text_delta", text: addition };
              yield { ...event, sessionId, text: priorText + addition };
            } else yield { ...event, sessionId };
          } else yield event;
        }
      } catch {
        // An unexpected exception may be a JARVIS defect; never replay its side effects on another model.
        failure = { type: "error", code: input.signal.aborted ? "cancelled" : "internal", message: `${id} runtime failed unexpectedly` };
      }
      if (!failure && !completed) failure = { type: "error", code: "unavailable", message: `${id} runtime ended without result` };
      if (!failure) {
        const state = this.health.get(id)!;
        const recovered = !!state.lastError;
        state.lastError = undefined;
        state.retryAt = 0;
        state.turns++;
        state.totalMs += this.now() - started;
        if (this.active && this.active !== id && !handoffRecorded) {
          this.switches++;
          this.lastSwitch = { from: this.active, to: id, reason: "provider available at turn boundary", at: new Date(this.now()).toISOString() };
        }
        this.active = id;
        if (recovered) {
          this.record(id, "recovered");
          yield { type: "provider_recovered", provider: id };
        } else this.saveState();
        return;
      }
      if (FAILOVER_ERRORS.has(failure.code)) {
        this.cooldown(id, failure as { code: FailoverCode; retryAfterMs?: number });
      }
      let verified: string | undefined;
      if (completedEffects) {
        try { verified = this.checkpoint?.(input.turnId); } catch { /* an unverifiable effect must never be replayed */ }
      }
      if (failedTool || openTools.size > 0 || completedEffects && !verified || !FAILOVER_ERRORS.has(failure.code) || input.signal.aborted) {
        yield failure;
        return;
      }
      if (index === candidates.length - 1) {
        yield (eligible.length > 1 && this.exhausted(eligible)) || failure;
        return;
      }
      if (visible) priorText += emittedText;
      if (verified) priorCheckpoint = verified;
      const next = candidates[index + 1]!;
      this.switches++;
      handoffRecorded = true;
      this.lastSwitch = { from: id, to: next, reason: failure.code, at: new Date(this.now()).toISOString() };
      this.record(next, `failover_from_${id}`);
      yield { type: "retry", attempt: 1, maxRetries: 1, delayMs: 0, reason: `${id} → ${next}: ${failure.code}` };
    }
  }
}
