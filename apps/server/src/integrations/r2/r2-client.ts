import { createHash } from "node:crypto";
import { z } from "zod";
import { ProviderError, providerCall } from "../provider-api.js";

const API = "https://api.cloudflare.com/client/v4";
/** Reads, writes and lists the objects of the buckets a key names, and nothing else. */
const BUCKET_WRITE = "Workers R2 Storage Bucket Item Write";

const Verified = z.object({ result: z.object({ status: z.string() }) });
const Groups = z.object({ result: z.array(z.object({ id: z.string().min(1), name: z.string() })) });
const Token = z.object({ result: z.object({ id: z.string().min(1), value: z.string().min(1) }) });
const Count = z.union([z.string().regex(/^\d+$/), z.number()]);
const BucketUsage = z.object({ result: z.object({ objectCount: Count, payloadSize: Count, metadataSize: Count }) });

export interface FilesUsage {
  objects: number;
  bytes: number;
}

const Objects = z.object({ result: z.array(z.object({ key: z.string().min(1) })) });
const OBJECTS_PAGE = 50;

export interface R2Account {
  accountId: string;
  token: string;
}

/** What a product's S3 client connects with: it opens one bucket only. */
export interface BucketKey {
  /** Cloudflare's id of the key, needed to revoke it. */
  id: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export const validR2Account = (value: string) => /^[0-9a-f]{32}$/i.test(value);
export const r2Endpoint = (accountId: string) => `https://${accountId}.r2.cloudflarestorage.com`;

/** The Cloudflare calls that give each product a bucket of its own in R2 and a key that opens only that bucket. */
export class R2Client {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  /** Whether the key is alive and may manage buckets; R2 has to be turned on in the account. */
  async verify(account: R2Account): Promise<void> {
    const verified = Verified.parse(await this.api(account, "GET", "/tokens/verify"));
    if (verified.result.status !== "active") throw new ProviderError("r2", "unauthorized");
    await this.api(account, "GET", "/r2/buckets?per_page=1");
  }

  async ensureBucket(account: R2Account, name: string): Promise<void> {
    await this.api(account, "POST", "/r2/buckets", { name }).catch((error: unknown) => {
      if (!(error instanceof ProviderError) || error.reason !== "conflict") throw error;
    });
  }

  /** Lets browsers at those origins upload straight to the bucket with an address the product signs. */
  async allowUploads(account: R2Account, bucket: string, origins: readonly string[]): Promise<void> {
    const rules = [{ allowed: { methods: ["GET", "PUT", "HEAD"], origins, headers: ["*"] }, exposeHeaders: ["ETag"], maxAgeSeconds: 3600 }];
    await this.api(account, "PUT", `/r2/buckets/${encodeURIComponent(bucket)}/cors`, { rules });
  }

  async createBucketKey(account: R2Account, bucket: string, name: string): Promise<BucketKey> {
    const groups = Groups.parse(await this.api(account, "GET", "/tokens/permission_groups"));
    const group = groups.result.find((item) => item.name === BUCKET_WRITE);
    if (!group) throw new ProviderError("r2", "rejected");
    const resources = { [`com.cloudflare.edge.r2.bucket.${account.accountId}_default_${bucket}`]: "*" };
    const created = Token.parse(await this.api(account, "POST", "/tokens", { name, policies: [{ effect: "allow", resources, permission_groups: [{ id: group.id }] }] }));
    return { id: created.result.id, accessKeyId: created.result.id, secretAccessKey: createHash("sha256").update(created.result.value).digest("hex") };
  }

  async revokeKey(account: R2Account, id: string): Promise<void> {
    await this.api(account, "DELETE", `/tokens/${encodeURIComponent(id)}`).catch(notFoundIsDone);
  }

  /** How many files the bucket holds and what they weigh. */
  async usage(account: R2Account, name: string): Promise<FilesUsage> {
    const { result } = BucketUsage.parse(await this.api(account, "GET", `/r2/buckets/${encodeURIComponent(name)}/usage`));
    return { objects: Number(result.objectCount), bytes: Number(result.payloadSize) + Number(result.metadataSize) };
  }

  /** Deletes every object of the bucket, a page at a time; Cloudflare refuses the rest once its request limit is reached. */
  async emptyBucket(account: R2Account, name: string): Promise<void> {
    const objects = `/r2/buckets/${encodeURIComponent(name)}/objects`;
    for (;;) {
      const page = await this.api(account, "GET", `${objects}?per_page=${OBJECTS_PAGE}`).catch(notFoundIsDone);
      const keys = page ? Objects.parse(page).result.map((object) => object.key) : [];
      if (keys.length === 0) return;
      await Promise.all(keys.map((key) => this.api(account, "DELETE", `${objects}/${encodeURIComponent(key)}`).catch(notFoundIsDone)));
    }
  }

  /** Cloudflare only deletes a bucket with nothing in it; `conflict` says it still holds objects. */
  async deleteBucket(account: R2Account, name: string): Promise<void> {
    await this.api(account, "DELETE", `/r2/buckets/${encodeURIComponent(name)}`).catch(notFoundIsDone);
  }

  private api(account: R2Account, method: string, path: string, body?: unknown): Promise<unknown> {
    return providerCall(this.fetchFn, { provider: "r2", url: `${API}/accounts/${account.accountId}${path}`, token: account.token, method, ...(body === undefined ? {} : { body }) });
  }
}

function notFoundIsDone(error: unknown): void {
  if (!(error instanceof ProviderError) || error.reason !== "not_found") throw error;
}
