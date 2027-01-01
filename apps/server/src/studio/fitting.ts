import type { z } from "zod";

const LABELS = ["name", "logline", "query"];

/** What a value should have been, for the limits that can be met without changing what anyone reads; nothing for the rest. */
function within(issue: z.core.$ZodIssue, value: unknown): unknown {
  if (typeof value === "number") {
    if (issue.code === "too_small") return Number(issue.minimum);
    if (issue.code === "too_big") return Number(issue.maximum);
    if (issue.code === "invalid_type" && Number.isFinite(value)) return Math.round(value);
  }
  if (typeof value === "string" && issue.code === "too_big" && LABELS.includes(String(issue.path.at(-1)))) return value.slice(0, Number(issue.maximum)).trim();
  return undefined;
}

/** Parses what a model wrote and moves the numbers that are out of range to the nearest one allowed, instead of refusing it all. */
export function parseFitting<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const first = schema.safeParse(value);
  if (first.success) return first.data;
  const fitted = structuredClone(value);
  for (const issue of first.error.issues) {
    const key = issue.path.at(-1);
    const holder = issue.path.slice(0, -1).reduce<unknown>((item, step) => (item as Record<PropertyKey, unknown> | undefined)?.[step], fitted);
    if (key === undefined || typeof holder !== "object" || holder === null) continue;
    const better = within(issue, (holder as Record<PropertyKey, unknown>)[key]);
    if (better !== undefined) (holder as Record<PropertyKey, unknown>)[key] = better;
  }
  return schema.parse(fitted);
}
