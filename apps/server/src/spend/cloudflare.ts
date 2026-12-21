import { z } from "zod";

const API = "https://api.cloudflare.com/client/v4";
export const BACKUP_BUCKET = "jarvis-backups";
const FREE_GB = 10;
const USD_PER_GB_MONTH = 0.015;
const GB = 1024 ** 3;

export interface CloudflareCredentials {
  accountId: string;
  token: string;
}

/** What R2 holds in the backups bucket, and what that costs beyond the free 10 GB of storage. */
export interface R2Usage {
  /** Why the size is missing: the token may not see analytics, Cloudflare failed, or the bucket has no data yet. */
  unreadable?: "permission" | "failed" | "empty";
  bytes?: number;
  objects?: number;
  estimatedUsd?: number;
}

export type CloudflareReading = { usage: R2Usage } | { trouble: "key" | "bucket" | "unavailable" };

const Buckets = z.object({ result: z.object({ buckets: z.array(z.object({ name: z.string() })) }) });
const Analytics = z.object({
  errors: z.array(z.object({ message: z.string().optional() })).nullish(),
  data: z
    .object({
      viewer: z.object({
        accounts: z.array(z.object({ r2StorageAdaptiveGroups: z.array(z.object({ max: z.object({ payloadSize: z.number().optional(), metadataSize: z.number().optional(), objectCount: z.number().optional() }) })) })),
      }),
    })
    .nullish(),
});

/** Dollars R2 charges for a month of storage: the first 10 GB are free. */
export function r2StorageUsd(bytes: number): number {
  return Math.round(Math.max(0, bytes / GB - FREE_GB) * USD_PER_GB_MONTH * 100) / 100;
}

export function validAccountId(value: string): boolean {
  return /^[0-9a-f]{32}$/i.test(value);
}

/** Reads the backups bucket with a read-only token: it must exist, and its size comes from Cloudflare's analytics when the token may see them. */
export async function readCloudflare(credentials: CloudflareCredentials, request: typeof fetch = fetch, now: () => Date = () => new Date()): Promise<CloudflareReading> {
  const headers = { Authorization: `Bearer ${credentials.token}`, "Content-Type": "application/json" };
  const call = async (path: string, init?: RequestInit): Promise<Response | undefined> =>
    request(`${API}${path}`, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  const listed = await call(`/accounts/${credentials.accountId}/r2/buckets?name_contains=${BACKUP_BUCKET}&per_page=50`);
  if (!listed) return { trouble: "unavailable" };
  if (listed.status === 401 || listed.status === 403 || listed.status === 404 || listed.status === 400) return { trouble: "key" };
  if (!listed.ok) return { trouble: "unavailable" };
  const buckets = Buckets.safeParse(await listed.json().catch(() => undefined));
  if (!buckets.success) return { trouble: "unavailable" };
  if (!buckets.data.result.buckets.some((bucket) => bucket.name === BACKUP_BUCKET)) return { trouble: "bucket" };
  const to = now();
  const from = new Date(to.getTime() - 2 * 24 * 3600 * 1000);
  const query = `query($account: String!, $bucket: String!, $from: Time!, $to: Time!) { viewer { accounts(filter: { accountTag: $account }) { r2StorageAdaptiveGroups(limit: 1, filter: { bucketName: $bucket, datetime_geq: $from, datetime_leq: $to }, orderBy: [datetime_DESC]) { dimensions { datetime } max { payloadSize metadataSize objectCount } } } } }`;
  const analytics = await call("/graphql", { method: "POST", body: JSON.stringify({ query, variables: { account: credentials.accountId, bucket: BACKUP_BUCKET, from: from.toISOString(), to: to.toISOString() } }) });
  if (!analytics) return { usage: { unreadable: "failed" } };
  if (analytics.status === 401 || analytics.status === 403) return { usage: { unreadable: "permission" } };
  if (!analytics.ok) return { usage: { unreadable: "failed" } };
  const parsed = Analytics.safeParse(await analytics.json().catch(() => undefined));
  if (!parsed.success) return { usage: { unreadable: "failed" } };
  if (parsed.data.errors?.length) {
    const denied = parsed.data.errors.some((error) => /authori[sz]|permission|not allowed|access/i.test(error.message ?? ""));
    return { usage: { unreadable: denied ? "permission" : "failed" } };
  }
  const max = parsed.data.data?.viewer.accounts[0]?.r2StorageAdaptiveGroups[0]?.max;
  if (!max || max.payloadSize === undefined) return { usage: { unreadable: "empty" } };
  const bytes = max.payloadSize + (max.metadataSize ?? 0);
  return { usage: { bytes, ...(max.objectCount !== undefined ? { objects: max.objectCount } : {}), estimatedUsd: r2StorageUsd(bytes) } };
}

export function parseCredentials(stored: string | undefined): CloudflareCredentials | undefined {
  if (!stored) return undefined;
  try {
    const parsed = z.object({ accountId: z.string(), token: z.string() }).safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
