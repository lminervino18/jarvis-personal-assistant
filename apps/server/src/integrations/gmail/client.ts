import type { GmailAccountLabel } from "@jarvis/contracts";
import { z } from "zod";
import type { GoogleAccessTokens } from "../google/access-tokens.js";
import { GoogleApiError } from "../google/errors.js";
import {
  RawLabelListSchema,
  RawLabelSchema,
  RawListSchema,
  RawMessageSchema,
  RawThreadSchema,
  rawAttachments,
  toLabel,
  toMessage,
  toSummary,
  type GmailLabel,
  type GmailMessage,
  type GmailMessageSummary,
} from "./parse.js";

const BASE_URL = "https://gmail.googleapis.com/gmail/v1/users/me";
const REQUEST_TIMEOUT_MS = 20_000;
const METADATA_HEADERS = ["From", "To", "Subject", "Date"];
const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded"]);
const MAX_CONCURRENCY = 10;

const AttachmentBody = z.object({ data: z.string() });

export interface GmailSearchPage {
  messages: GmailMessageSummary[];
  nextPageToken?: string;
}

export async function mapBounded<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, items.length) }, worker));
  return results;
}

/** Gmail REST client: reading, sending, labels, thread/message organization and Trash. */
export class GmailClient {
  constructor(
    private readonly tokens: GoogleAccessTokens,
    private readonly timezone: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async search(label: GmailAccountLabel, query: string, maxResults: number, pageToken?: string): Promise<GmailSearchPage> {
    const params = new URLSearchParams({ q: query, maxResults: String(maxResults) });
    if (pageToken) params.set("pageToken", pageToken);
    const list = RawListSchema.parse(await this.get(label, "/messages", params));
    const found = await mapBounded(list.messages ?? [], (message) => this.summary(label, message.id));
    return { messages: found.filter((message): message is GmailMessageSummary => message !== undefined), nextPageToken: list.nextPageToken };
  }

  async getThread(label: GmailAccountLabel, threadId: string): Promise<GmailMessage[]> {
    const thread = RawThreadSchema.parse(await this.get(label, `/threads/${encodeURIComponent(threadId)}`, new URLSearchParams({ format: "full" })));
    return (thread.messages ?? []).map((message) => toMessage(message, this.timezone));
  }

  /** The bytes of one file of a mail, by its position in `GmailMessage.attachments`. */
  async attachment(label: GmailAccountLabel, messageId: string, index: number, maxBytes: number): Promise<{ filename: string; mimeType: string; data: Buffer }> {
    const raw = RawMessageSchema.parse(await this.get(label, `/messages/${encodeURIComponent(messageId)}`, new URLSearchParams({ format: "full" })));
    const file = raw.payload ? rawAttachments(raw.payload)[index] : undefined;
    if (!file) throw new GoogleApiError("not_found", `Ese mail no tiene un archivo número ${index}.`);
    if (file.sizeBytes > maxBytes) throw new GoogleApiError("invalid_input", `«${file.filename}» pesa más de ${Math.round(maxBytes / 1_048_576)} MB.`);
    const encoded = file.data ?? (file.attachmentId ? AttachmentBody.parse(await this.get(label, `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(file.attachmentId)}`, new URLSearchParams())).data : undefined);
    if (!encoded) throw new GoogleApiError("upstream_error", "Gmail no entregó el archivo.", { retryable: true });
    return { filename: file.filename, mimeType: file.mimeType, data: Buffer.from(encoded, "base64url") };
  }

  /** Sends an RFC 2822 message (base64url) and returns its ids. */
  async send(label: GmailAccountLabel, raw: string, threadId?: string): Promise<{ id: string; threadId: string }> {
    const sent = (await this.mutate(label, "POST", "/messages/send", { raw, ...(threadId ? { threadId } : {}) })) as { id?: string; threadId?: string } | undefined;
    return { id: sent?.id ?? "", threadId: sent?.threadId ?? "" };
  }

  async listLabels(label: GmailAccountLabel): Promise<GmailLabel[]> {
    const raw = RawLabelListSchema.parse(await this.get(label, "/labels", new URLSearchParams()));
    return (raw.labels ?? []).map(toLabel);
  }

  async createLabel(label: GmailAccountLabel, name: string): Promise<GmailLabel> {
    const created = await this.mutate(label, "POST", "/labels", {
      name,
      labelListVisibility: "labelShow",
      messageListVisibility: "show",
    });
    return toLabel(RawLabelSchema.parse(created));
  }

  async updateLabel(label: GmailAccountLabel, labelId: string, name: string): Promise<GmailLabel> {
    const updated = await this.mutate(label, "PATCH", `/labels/${encodeURIComponent(labelId)}`, { name });
    return toLabel(RawLabelSchema.parse(updated));
  }

  async deleteLabel(label: GmailAccountLabel, labelId: string): Promise<void> {
    await this.mutate(label, "DELETE", `/labels/${encodeURIComponent(labelId)}`);
  }

  async modifyThread(label: GmailAccountLabel, threadId: string, addLabelIds: string[], removeLabelIds: string[]): Promise<void> {
    await this.mutate(label, "POST", `/threads/${encodeURIComponent(threadId)}/modify`, {
      ...(addLabelIds.length > 0 ? { addLabelIds } : {}),
      ...(removeLabelIds.length > 0 ? { removeLabelIds } : {}),
    });
  }

  async batchModifyMessages(label: GmailAccountLabel, ids: string[], addLabelIds: string[], removeLabelIds: string[]): Promise<void> {
    await this.mutate(label, "POST", "/messages/batchModify", {
      ids,
      ...(addLabelIds.length > 0 ? { addLabelIds } : {}),
      ...(removeLabelIds.length > 0 ? { removeLabelIds } : {}),
    });
  }

  async trashThread(label: GmailAccountLabel, threadId: string, restore = false): Promise<void> {
    await this.mutate(label, "POST", `/threads/${encodeURIComponent(threadId)}/${restore ? "untrash" : "trash"}`);
  }

  async trashMessage(label: GmailAccountLabel, messageId: string, restore = false): Promise<void> {
    await this.mutate(label, "POST", `/messages/${encodeURIComponent(messageId)}/${restore ? "untrash" : "trash"}`);
  }

  async threadSummaries(label: GmailAccountLabel, threadId: string): Promise<GmailMessageSummary[]> {
    const params = new URLSearchParams({ format: "metadata" });
    for (const name of METADATA_HEADERS) params.append("metadataHeaders", name);
    const raw = RawThreadSchema.parse(await this.get(label, `/threads/${encodeURIComponent(threadId)}`, params));
    if (raw.id !== threadId) return [];
    return (raw.messages ?? []).map((message) => toSummary(message, this.timezone));
  }

  async summary(label: GmailAccountLabel, messageId: string): Promise<GmailMessageSummary | undefined> {
    const params = new URLSearchParams({ format: "metadata" });
    for (const name of METADATA_HEADERS) params.append("metadataHeaders", name);
    try {
      return toSummary(RawMessageSchema.parse(await this.get(label, `/messages/${encodeURIComponent(messageId)}`, params)), this.timezone);
    } catch (error) {
      if (error instanceof GoogleApiError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  private async get(label: GmailAccountLabel, path: string, params: URLSearchParams): Promise<unknown> {
    const query = params.toString();
    const url = query ? `${BASE_URL}${path}?${query}` : `${BASE_URL}${path}`;
    let response = await this.request(url, await this.tokens.get(label));
    if (response.status === 401) {
      this.tokens.invalidate(label);
      response = await this.request(url, await this.tokens.get(label));
    }
    if (!response.ok) throw await this.failure(label, response);
    return response.json();
  }

  private async mutate(label: GmailAccountLabel, method: "POST" | "PATCH" | "DELETE", path: string, payload?: unknown): Promise<unknown> {
    const url = `${BASE_URL}${path}`;
    const body = payload !== undefined ? JSON.stringify(payload) : undefined;
    let response = await this.request(url, await this.tokens.get(label), method, body);
    if (response.status === 401) {
      this.tokens.invalidate(label);
      response = await this.request(url, await this.tokens.get(label), method, body);
    }
    if (!response.ok) throw await this.failure(label, response);
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : undefined;
  }

  private async request(url: string, accessToken: string, method: "GET" | "POST" | "PATCH" | "DELETE" = "GET", body?: string): Promise<Response> {
    try {
      return await this.fetchFn(url, {
        method,
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new GoogleApiError("upstream_error", "No se pudo contactar a Gmail.", { retryable: true });
    }
  }

  private async failure(label: GmailAccountLabel, response: Response): Promise<GoogleApiError> {
    if (response.status === 404) return new GoogleApiError("not_found", "Gmail no encontró ese mensaje, hilo o etiqueta.");
    if (response.status === 409) return new GoogleApiError("invalid_input", "Ya existe una etiqueta con ese nombre en Gmail.");
    if (response.status === 400) return new GoogleApiError("invalid_input", "Gmail rechazó los datos de la operación.");
    if (response.status === 429) return new GoogleApiError("rate_limited", "Gmail limitó las consultas; reintentá en un momento.", { retryable: true });
    if (response.status === 401) return new GoogleApiError("auth_expired", `Gmail rechazó el acceso de la cuenta ${label}; hay que reconectarla.`, { account: label });
    if (response.status === 403) {
      const body = (await response.json().catch(() => undefined)) as { error?: { errors?: { reason?: string }[] } } | undefined;
      const reason = body?.error?.errors?.[0]?.reason ?? "";
      return RATE_LIMIT_REASONS.has(reason)
        ? new GoogleApiError("rate_limited", "Gmail limitó las consultas; reintentá en un momento.", { retryable: true })
        : new GoogleApiError("auth_expired", `La cuenta ${label} no tiene los permisos necesarios en Gmail; hay que reconectarla.`, { account: label });
    }
    return new GoogleApiError("upstream_error", "Gmail devolvió un error.", { retryable: response.status >= 500 });
  }
}
