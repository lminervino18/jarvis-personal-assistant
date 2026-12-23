import { toolInputs } from "./tool-inputs.js";
import { createHash } from "node:crypto";
import {
  stateChangingTools,
  untrustedContentTools,
  type ToolName,
  type ToolResult,
} from "@jarvis/contracts";
import { z } from "zod";
import { fail } from "./envelope.js";
import type { AnyToolDefinition, PreparedInput, ToolContext } from "./types.js";

const UNCERTAIN_EXECUTION = JSON.stringify({ inProgress: true });

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function idempotencyKey(turnId: string, tool: ToolName, input: unknown): string {
  return createHash("sha256").update(`${turnId}|${tool}|${stableStringify(input)}`).digest("hex");
}

function parseInput(definition: AnyToolDefinition, raw: unknown) {
  return z.object(toolInputs[definition.name]).strict().safeParse(raw ?? {});
}

async function executeOnce(ctx: ToolContext, definition: AnyToolDefinition, input: unknown): Promise<ToolResult<unknown>> {
  const { db } = ctx.services;
  const key = idempotencyKey(ctx.turnId, definition.name, input);
  const cached = db.prepare("SELECT result_json FROM tool_executions WHERE idempotency_key = ?").get(key) as
    | { result_json: string }
    | undefined;
  if (cached) return cached.result_json === UNCERTAIN_EXECUTION
    ? fail("internal", "La acción sigue en curso o quedó sin resultado verificable; no la repitas automáticamente.", true)
    : JSON.parse(cached.result_json) as ToolResult<unknown>;

  // Reserve the effect before calling an external service. A crash between the service
  // mutation and its reply leaves an explicit uncertain record instead of repeating it.
  const claimed = db.prepare("INSERT OR IGNORE INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(key, definition.name, ctx.turnId, UNCERTAIN_EXECUTION, new Date().toISOString());
  if (claimed.changes === 0) return fail("internal", "La acción ya está en curso; no la repitas automáticamente.", true);

  const result = await (definition.execute as (c: ToolContext, i: unknown) => Promise<ToolResult<unknown>>)(ctx, input);
  if (result.ok) {
    db.prepare("UPDATE tool_executions SET result_json = ? WHERE idempotency_key = ? AND result_json = ?")
      .run(JSON.stringify(result), key, UNCERTAIN_EXECUTION);
  } else if (definition.canRetryFailure?.(result)) {
    db.prepare("DELETE FROM tool_executions WHERE idempotency_key = ? AND result_json = ?").run(key, UNCERTAIN_EXECUTION);
  }
  return result;
}

/**
 * Whether a write needs the isolated check against the owner's words: only in turns the owner did not write.
 * His own request authorizes everything it asks for, sending to other people included, also after the turn
 * read third-party content (owner's decisions, 2026-12-18 and 2026-12-23).
 */
function needsVerification(ctx: ToolContext): boolean {
  return ctx.security.ownerAuthored !== true && ctx.security.tainted;
}

function refuseWrite(tool: ToolName): ToolResult<never> {
  console.warn(`tool ${tool} refused by the write check (not owner)`);
  return fail("invalid_input", "No se hizo: este turno no lo escribió el dueño (lo disparó un aviso, un estudio o un mensaje). Contale qué harías y esperá que te lo pida.");
}

/**
 * Runs a tool call with backend-enforced policy: schema validation, idempotent state-changing writes, and source tracking.
 */
export async function runTool(ctx: ToolContext, definition: AnyToolDefinition, raw: unknown): Promise<ToolResult<unknown>> {
  const parsed = parseInput(definition, raw);
  if (!parsed.success) return fail("invalid_input", z.prettifyError(parsed.error));

  try {
    const prepare = definition.prepare as ((c: ToolContext, i: unknown) => PreparedInput<unknown>) | undefined;
    const prepared = prepare ? prepare(ctx, parsed.data) : { input: parsed.data };
    if ("refused" in prepared) return prepared.refused;

    const writes = definition.changesState as ((input: unknown) => boolean) | undefined;
    const changesState = stateChangingTools.has(definition.name) && (writes?.(prepared.input) ?? true);
    if (changesState && needsVerification(ctx)) {
      const denied = () => refuseWrite(definition.name);
      if (!ctx.security.authorizeWrite) return denied();
      const readEvidence = definition.writeEvidence as ((c: ToolContext, i: unknown) => Promise<unknown>) | undefined;
      const evidence = await readEvidence?.(ctx, prepared.input);
      if (readEvidence && evidence === undefined) return fail("not_found", "No pude comprobar qué es ese recurso (no existe o el servicio no respondió), así que no se hizo. Decile al dueño cuál no encontraste.");
      const proposal = { requested: parsed.data, resolved: prepared.input, evidence };
      if (!(await ctx.security.authorizeWrite(definition.name, proposal))) return denied();
    }
    const result = changesState
      ? await executeOnce(ctx, definition, prepared.input)
      : await (definition.execute as (c: ToolContext, i: unknown) => Promise<ToolResult<unknown>>)(ctx, prepared.input);
    if (untrustedContentTools.has(definition.name)) {
      ctx.security.tainted = true;
      ctx.security.taintSources.add(definition.name);
    }
    return result;
  } catch (error) {
    console.error(`tool ${definition.name} failed:`, error instanceof Error ? error.message : "unknown error");
    return fail("internal", "La herramienta falló de forma inesperada.", true);
  }
}
