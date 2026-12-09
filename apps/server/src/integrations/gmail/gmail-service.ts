import type { GmailAccountLabel } from "@jarvis/contracts";
import type { IntegrationStatusItem, IntegrationStatusSource } from "../../tools/types.js";
import type { GoogleAccount, GoogleAccountStore } from "../google/account-store.js";
import { GoogleApiError, type GoogleApiErrorCode } from "../google/errors.js";
import { GMAIL_MODIFY_SCOPE, GMAIL_SEND_SCOPE } from "../google/oauth-client.js";
import { mapBounded, type GmailClient } from "./client.js";
import { buildRawMail, type OutgoingMail } from "./mime.js";
import type { GmailLabel, GmailMessage, GmailMessageSummary } from "./parse.js";

const ALL_LABELS: GmailAccountLabel[] = ["personal", "work"];
const CURSOR_PREFIX = "all.";
const MAX_SEEN_SUMMARIES = 500;
export const MAX_THREAD_MESSAGES = 15;

const RESERVED_USER_LABELS = new Set([
  "inbox",
  "unread",
  "starred",
  "important",
  "spam",
  "trash",
  "papelera",
  "sent",
  "draft",
  "drafts",
  "chat",
  "category_personal",
  "category_social",
  "category_promotions",
  "category_updates",
  "category_forums",
]);

const IMMUTABLE_MODIFY_LABELS = new Set(["SENT", "DRAFT", "DRAFTS", "CHAT"]);
const TRASH_ALIASES = new Set(["TRASH", "PAPELERA"]);

export interface TaggedMessage extends GmailMessageSummary {
  account: GmailAccountLabel;
  accountEmail: string;
}

export interface TaggedLabel extends GmailLabel {
  account: GmailAccountLabel;
  accountEmail: string;
}

export interface UnavailableAccount {
  account: GmailAccountLabel;
  code: GoogleApiErrorCode;
  message: string;
  retryable: boolean;
}

export interface GmailSearchOutcome {
  items: TaggedMessage[];
  nextCursor?: string;
  unavailable: UnavailableAccount[];
}

export interface GmailLabelsOutcome {
  items: TaggedLabel[];
  unavailable: UnavailableAccount[];
}

export interface GmailThreadOutcome {
  account: GmailAccountLabel;
  accountEmail: string;
  messages: GmailMessage[];
  omittedOlder: number;
}

export interface GmailOrganizeInput {
  threadIds?: readonly string[];
  messageIds?: readonly string[];
  addLabels?: readonly string[];
  removeLabels?: readonly string[];
  archive?: boolean;
  markRead?: boolean;
  star?: boolean;
  important?: boolean;
  spam?: boolean;
}

export interface GmailOrganizeOutcome {
  accountEmail: string;
  threadsModified: number;
  messagesModified: number;
  addedLabels: string[];
  removedLabels: string[];
  createdLabels: string[];
  ignoredLabels: string[];
}

const labelName = (label: GmailAccountLabel) => (label === "work" ? "de trabajo" : "personal");

function asApiError(error: unknown): GoogleApiError {
  return error instanceof GoogleApiError ? error : new GoogleApiError("upstream_error", "Gmail devolvió una respuesta inesperada.");
}

function decodeCursor(cursor: string | undefined): Partial<Record<GmailAccountLabel, string>> {
  if (!cursor) return {};
  try {
    if (!cursor.startsWith(CURSOR_PREFIX)) throw new Error("bad cursor");
    const parsed = JSON.parse(Buffer.from(cursor.slice(CURSOR_PREFIX.length), "base64url").toString("utf8")) as Record<string, unknown>;
    return Object.fromEntries(ALL_LABELS.filter((label) => typeof parsed[label] === "string").map((label) => [label, parsed[label] as string]));
  } catch {
    throw new GoogleApiError("invalid_input", "El cursor de paginación no es válido.");
  }
}

function encodeCursor(next: Partial<Record<GmailAccountLabel, string>>): string | undefined {
  return Object.keys(next).length === 0 ? undefined : `${CURSOR_PREFIX}${Buffer.from(JSON.stringify(next)).toString("base64url")}`;
}

function failureFor(unavailable: UnavailableAccount[]): GoogleApiError {
  const real = unavailable.find((entry) => entry.code !== "not_connected");
  if (real) return new GoogleApiError(real.code, real.message, { account: real.account, retryable: real.retryable });
  const only = unavailable.length === 1 ? unavailable[0] : undefined;
  return new GoogleApiError("not_connected", only?.message ?? "No hay cuentas de Gmail conectadas.", { account: only?.account });
}

export function validateUserLabelName(raw: string): string | undefined {
  const name = raw.trim();
  if (!name) return "El nombre de la etiqueta no puede estar vacío.";
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//")) {
    return "El nombre de la etiqueta no puede empezar ni terminar con «/».";
  }
  if (RESERVED_USER_LABELS.has(name.toLowerCase())) {
    return `«${name}» es una etiqueta del sistema de Gmail y no se puede crear ni usar como etiqueta propia.`;
  }
  return undefined;
}

export function validateOrganizeInput(input: GmailOrganizeInput): string | undefined {
  const targets = (input.threadIds?.length ?? 0) + (input.messageIds?.length ?? 0);
  if (targets === 0) return "Indicá al menos un hilo (threadIds) o un mensaje (messageIds).";

  const add = [...new Set((input.addLabels ?? []).map((item) => item.trim()).filter(Boolean))];
  const remove = [...new Set((input.removeLabels ?? []).map((item) => item.trim()).filter(Boolean))];
  const hasFlag =
    input.archive !== undefined ||
    input.markRead !== undefined ||
    input.star !== undefined ||
    input.important !== undefined ||
    input.spam !== undefined;
  if (add.length === 0 && remove.length === 0 && !hasFlag) {
    return "Indicá qué cambio hacer (etiquetas, archivar, leído, estrella, importante o spam).";
  }

  for (const candidate of [...add, ...remove]) {
    const upper = candidate.toUpperCase();
    if (TRASH_ALIASES.has(upper)) return "Para mandar correos a la papelera o recuperarlos usá gmail_trash.";
    if (IMMUTABLE_MODIFY_LABELS.has(upper)) return `La etiqueta del sistema ${upper} no se puede modificar.`;
  }
  for (const candidate of add) {
    if (candidate.startsWith("/") || candidate.endsWith("/") || candidate.includes("//")) {
      return "El nombre de la etiqueta no puede empezar ni terminar con «/».";
    }
  }
  const addLower = new Set(add.map((item) => item.toLowerCase()));
  const overlap = remove.find((item) => addLower.has(item.toLowerCase()));
  if (overlap) return `No se puede agregar y sacar la etiqueta «${overlap}» al mismo tiempo.`;
  return undefined;
}

function findLabel(labels: readonly GmailLabel[], candidate: string): GmailLabel | undefined {
  const trimmed = candidate.trim();
  const lower = trimmed.toLowerCase();
  const upper = trimmed.toUpperCase();
  return (
    labels.find((item) => item.id === trimmed) ??
    labels.find((item) => item.type === "system" && item.id === upper) ??
    labels.find((item) => item.name.toLowerCase() === lower)
  );
}

function shortSender(from: string): string {
  const clean = from.replace(/<[^>]*>/g, "").replace(/"/g, "").trim();
  return (clean || from).slice(0, 40);
}

function formatSummaryLine(message: Pick<GmailMessageSummary, "subject" | "from">): string {
  const subject = (message.subject || "(sin asunto)").slice(0, 70);
  const sender = message.from ? shortSender(message.from) : "";
  return sender ? `${subject} (${sender})` : subject;
}

/** Gmail access across the labeled accounts: reading, sending, labels, organizing and Trash. */
export class GmailService implements IntegrationStatusSource {
  private readonly seen = new Map<string, string>();

  constructor(
    private readonly accounts: GoogleAccountStore,
    private readonly client: GmailClient,
  ) {}

  async search(account: GmailAccountLabel | "all", query: string, maxResults: number, cursor?: string): Promise<GmailSearchOutcome> {
    const pageTokens = account === "all" ? decodeCursor(cursor) : { [account]: cursor };
    const labels = account === "all" ? ALL_LABELS.filter((label) => !cursor || label in pageTokens) : [account];
    const settled = await Promise.allSettled(labels.map((label) => this.searchAccount(label, query, maxResults, pageTokens[label])));

    const items: TaggedMessage[] = [];
    const unavailable: UnavailableAccount[] = [];
    const next: Partial<Record<GmailAccountLabel, string>> = {};
    settled.forEach((outcome, index) => {
      const label = labels[index] as GmailAccountLabel;
      if (outcome.status === "rejected") {
        const error = asApiError(outcome.reason);
        unavailable.push({ account: label, code: error.code, message: error.message, retryable: error.retryable });
        return;
      }
      items.push(...outcome.value.items);
      if (outcome.value.nextPageToken) next[label] = outcome.value.nextPageToken;
    });
    if (unavailable.length === labels.length) throw failureFor(unavailable);

    const nextCursor = account === "all" ? encodeCursor(next) : next[account];
    return { items, nextCursor, unavailable };
  }

  async getThread(label: GmailAccountLabel, threadId: string): Promise<GmailThreadOutcome> {
    const account = this.requireAccount(label);
    try {
      const messages = await this.client.getThread(label, threadId);
      for (const message of messages) this.remember(label, message);
      const omittedOlder = Math.max(0, messages.length - MAX_THREAD_MESSAGES);
      return { account: label, accountEmail: account.email, messages: messages.slice(-MAX_THREAD_MESSAGES), omittedOlder };
    } catch (error) {
      throw asApiError(error);
    }
  }

  async getAttachment(label: GmailAccountLabel, messageId: string, index: number, maxBytes: number): Promise<{ accountEmail: string; filename: string; mimeType: string; data: Buffer }> {
    const account = this.requireAccount(label);
    try {
      return { accountEmail: account.email, ...(await this.client.attachment(label, messageId, index, maxBytes)) };
    } catch (error) {
      throw asApiError(error);
    }
  }

  async listLabels(account: GmailAccountLabel | "all"): Promise<GmailLabelsOutcome> {
    const labels = account === "all" ? ALL_LABELS : [account];
    const settled = await Promise.allSettled(
      labels.map(async (label) => {
        const stored = this.requireAccount(label);
        const found = await this.client.listLabels(label);
        const sorted = [...found].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, "es") : a.type === "user" ? -1 : 1));
        return sorted.map((item) => ({ ...item, account: label, accountEmail: stored.email }));
      }),
    );

    const items: TaggedLabel[] = [];
    const unavailable: UnavailableAccount[] = [];
    settled.forEach((outcome, index) => {
      const label = labels[index] as GmailAccountLabel;
      if (outcome.status === "rejected") {
        const error = asApiError(outcome.reason);
        unavailable.push({ account: label, code: error.code, message: error.message, retryable: error.retryable });
        return;
      }
      items.push(...outcome.value);
    });
    if (unavailable.length === labels.length) throw failureFor(unavailable);
    return { items, unavailable };
  }

  isConnected(label: GmailAccountLabel): boolean {
    return this.accounts.get(label)?.status === "connected";
  }

  /** Why an account cannot send right now, or undefined when it can. */
  cannotSend(label: GmailAccountLabel): string | undefined {
    const account = this.accounts.get(label);
    if (!account || account.status !== "connected") return `La cuenta ${labelName(label)} de Gmail no está conectada. Decí «conectá mi Gmail».`;
    if (!account.scopes.includes(GMAIL_SEND_SCOPE) && !account.scopes.includes(GMAIL_MODIFY_SCOPE)) {
      return `La cuenta ${labelName(label)} se conectó sin permiso para enviar: reconectala y aceptá enviar correos.`;
    }
    return undefined;
  }

  /** Why an account cannot label, archive or trash mail right now, or undefined when it can. */
  cannotManage(label: GmailAccountLabel): string | undefined {
    const account = this.accounts.get(label);
    if (!account || account.status !== "connected") return `La cuenta ${labelName(label)} de Gmail no está conectada. Decí «conectá mi Gmail» o conectala en Configuración.`;
    if (!account.scopes.includes(GMAIL_MODIFY_SCOPE)) {
      return `La cuenta ${labelName(label)} se conectó sin permiso para etiquetar, ordenar y borrar correos: reconectala desde Configuración o la tarjeta.`;
    }
    return undefined;
  }

  async send(label: GmailAccountLabel, mail: Omit<OutgoingMail, "from">): Promise<{ id: string; threadId: string; from: string }> {
    const account = this.requireAccount(label);
    const problem = this.cannotSend(label);
    if (problem) throw new GoogleApiError("not_connected", problem, { account: label });
    try {
      const sent = await this.client.send(label, buildRawMail({ ...mail, from: account.email }), mail.threadId);
      return { ...sent, from: account.email };
    } catch (error) {
      throw asApiError(error);
    }
  }

  async createLabel(label: GmailAccountLabel, rawName: string): Promise<{ accountEmail: string; id: string; name: string; created: boolean }> {
    const account = this.requireManage(label);
    const name = rawName.trim();
    const invalid = validateUserLabelName(name);
    if (invalid) throw new GoogleApiError("invalid_input", invalid);
    try {
      const existing = findLabel(await this.client.listLabels(label), name);
      if (existing) {
        if (existing.type === "system") throw new GoogleApiError("invalid_input", `«${existing.name}» es una etiqueta del sistema.`);
        return { accountEmail: account.email, id: existing.id, name: existing.name, created: false };
      }
      const created = await this.createUserLabel(label, name);
      return { accountEmail: account.email, id: created.id, name: created.name, created: created.created };
    } catch (error) {
      throw asApiError(error);
    }
  }

  async updateLabel(
    label: GmailAccountLabel,
    target: string,
    change: { newName?: string; delete?: boolean },
  ): Promise<{ accountEmail: string; id: string; name: string; previousName?: string; deleted: boolean }> {
    const account = this.requireManage(label);
    const nextName = (change.newName ?? "").trim();
    if (Boolean(change.delete) === Boolean(nextName)) {
      throw new GoogleApiError("invalid_input", "Indicá newName para renombrar la etiqueta o delete: true para borrarla, no ambos.");
    }
    try {
      const labels = await this.client.listLabels(label);
      const found = findLabel(labels, target);
      if (!found) throw new GoogleApiError("not_found", `No encontré la etiqueta «${target.trim()}».`);
      if (found.type === "system") throw new GoogleApiError("invalid_input", "Las etiquetas del sistema de Gmail no se pueden renombrar ni borrar.");
      if (change.delete) {
        try {
          await this.client.deleteLabel(label, found.id);
        } catch (error) {
          if (!(error instanceof GoogleApiError && error.code === "not_found")) throw error;
        }
        return { accountEmail: account.email, id: found.id, name: found.name, deleted: true };
      }
      const invalid = validateUserLabelName(nextName);
      if (invalid) throw new GoogleApiError("invalid_input", invalid);
      const conflict = findLabel(labels, nextName);
      if (conflict && conflict.id !== found.id) throw new GoogleApiError("invalid_input", `Ya existe la etiqueta «${conflict.name}».`);
      if (found.name === nextName) return { accountEmail: account.email, id: found.id, previousName: found.name, name: found.name, deleted: false };
      const updated = await this.client.updateLabel(label, found.id, nextName);
      return { accountEmail: account.email, id: updated.id, previousName: found.name, name: updated.name, deleted: false };
    } catch (error) {
      throw asApiError(error);
    }
  }

  async organize(label: GmailAccountLabel, input: GmailOrganizeInput): Promise<GmailOrganizeOutcome> {
    const account = this.requireManage(label);
    const invalidInput = validateOrganizeInput(input);
    if (invalidInput) throw new GoogleApiError("invalid_input", invalidInput);
    const threadIds = [...new Set(input.threadIds ?? [])];
    const messageIds = [...new Set(input.messageIds ?? [])];
    const addIds = new Map<string, string>();
    const removeIds = new Map<string, string>();
    const createdLabels: string[] = [];
    const ignoredLabels: string[] = [];

    const addSystem = (id: string, display: string) => {
      removeIds.delete(id);
      addIds.set(id, display);
    };
    const removeSystem = (id: string, display: string) => {
      addIds.delete(id);
      removeIds.set(id, display);
    };

    if (input.archive === true) removeSystem("INBOX", "INBOX");
    if (input.archive === false) addSystem("INBOX", "INBOX");
    if (input.markRead === true) removeSystem("UNREAD", "UNREAD");
    if (input.markRead === false) addSystem("UNREAD", "UNREAD");
    if (input.star === true) addSystem("STARRED", "STARRED");
    if (input.star === false) removeSystem("STARRED", "STARRED");
    if (input.important === true) addSystem("IMPORTANT", "IMPORTANT");
    if (input.important === false) removeSystem("IMPORTANT", "IMPORTANT");
    if (input.spam === true) {
      addSystem("SPAM", "SPAM");
      removeSystem("INBOX", "INBOX");
    }
    if (input.spam === false) {
      removeSystem("SPAM", "SPAM");
      if (input.archive !== true) addSystem("INBOX", "INBOX");
    }

    try {
      const requestedAdd = [...new Set((input.addLabels ?? []).map((item) => item.trim()).filter(Boolean))];
      const requestedRemove = [...new Set((input.removeLabels ?? []).map((item) => item.trim()).filter(Boolean))];

      if (requestedAdd.length > 0 || requestedRemove.length > 0) {
        const catalog = await this.client.listLabels(label);
        for (const candidate of requestedAdd) {
          const found = findLabel(catalog, candidate);
          if (found) {
            if (removeIds.has(found.id)) {
              throw new GoogleApiError("invalid_input", `No se puede agregar y sacar la etiqueta «${found.name}» al mismo tiempo.`);
            }
            addIds.set(found.id, found.name);
            continue;
          }
          const invalid = validateUserLabelName(candidate);
          if (invalid) throw new GoogleApiError("invalid_input", invalid);
          const created = await this.createUserLabel(label, candidate);
          catalog.push({ id: created.id, name: created.name, type: "user" });
          if (created.created) createdLabels.push(created.name);
          addIds.set(created.id, created.name);
        }
        for (const candidate of requestedRemove) {
          const found = findLabel(catalog, candidate);
          if (!found) {
            ignoredLabels.push(candidate);
            continue;
          }
          if (addIds.has(found.id)) {
            throw new GoogleApiError("invalid_input", `No se puede agregar y sacar la etiqueta «${found.name}» al mismo tiempo.`);
          }
          removeIds.set(found.id, found.name);
        }
      }

      const addLabelIds = [...addIds.keys()];
      const removeLabelIds = [...removeIds.keys()];
      if (addLabelIds.length > 0 || removeLabelIds.length > 0) {
        if (threadIds.length > 0) {
          await mapBounded(threadIds, (threadId) => this.client.modifyThread(label, threadId, addLabelIds, removeLabelIds));
        }
        if (messageIds.length > 0) {
          await this.client.batchModifyMessages(label, messageIds, addLabelIds, removeLabelIds);
        }
      }
      return {
        accountEmail: account.email,
        threadsModified: addLabelIds.length > 0 || removeLabelIds.length > 0 ? threadIds.length : 0,
        messagesModified: addLabelIds.length > 0 || removeLabelIds.length > 0 ? messageIds.length : 0,
        addedLabels: [...addIds.values()],
        removedLabels: [...removeIds.values()],
        createdLabels,
        ignoredLabels,
      };
    } catch (error) {
      throw asApiError(error);
    }
  }

  async trash(
    label: GmailAccountLabel,
    input: { threadIds?: readonly string[]; messageIds?: readonly string[]; restore?: boolean },
  ): Promise<{ accountEmail: string; threadsCount: number; messagesCount: number; restored: boolean }> {
    const account = this.requireManage(label);
    const threadIds = [...new Set(input.threadIds ?? [])];
    const messageIds = [...new Set(input.messageIds ?? [])];
    if (threadIds.length === 0 && messageIds.length === 0) {
      throw new GoogleApiError("invalid_input", "Indicá al menos un hilo (threadIds) o un mensaje (messageIds).");
    }
    const restore = Boolean(input.restore);
    try {
      if (threadIds.length > 0) await mapBounded(threadIds, (threadId) => this.client.trashThread(label, threadId, restore));
      if (messageIds.length > 0) await mapBounded(messageIds, (messageId) => this.client.trashMessage(label, messageId, restore));
      return { accountEmail: account.email, threadsCount: threadIds.length, messagesCount: messageIds.length, restored: restore };
    } catch (error) {
      throw asApiError(error);
    }
  }

  private async createUserLabel(label: GmailAccountLabel, name: string): Promise<{ id: string; name: string; created: boolean }> {
    try {
      const created = await this.client.createLabel(label, name);
      return { id: created.id, name: created.name, created: true };
    } catch (error) {
      if (error instanceof GoogleApiError && error.code === "invalid_input") {
        const raced = findLabel(await this.client.listLabels(label), name);
        if (raced && raced.type === "user") return { id: raced.id, name: raced.name, created: false };
      }
      throw error;
    }
  }

  /** Known subject/sender descriptions from messages read in this process, for confirmation cards. */
  describeTargets(label: GmailAccountLabel, threadIds: readonly string[] = [], messageIds: readonly string[] = []): string[] {
    const lines: string[] = [];
    for (const id of threadIds) lines.push(this.seen.get(`${label}:thread:${id}`) ?? `Hilo ${id}`);
    for (const id of messageIds) lines.push(this.seen.get(`${label}:msg:${id}`) ?? `Mensaje ${id}`);
    return lines;
  }

  emailFor(label: GmailAccountLabel): string | undefined {
    return this.accounts.get(label)?.email;
  }

  async status(): Promise<IntegrationStatusItem[]> {
    return ALL_LABELS.map((label) => this.statusFor(label, this.accounts.get(label)));
  }

  private async searchAccount(label: GmailAccountLabel, query: string, maxResults: number, pageToken?: string) {
    const account = this.requireAccount(label);
    const page = await this.client.search(label, query, maxResults, pageToken);
    const items = page.messages.map((message) => {
      this.remember(label, message);
      return { ...message, account: label, accountEmail: account.email };
    });
    return { items, nextPageToken: page.nextPageToken };
  }

  private remember(label: GmailAccountLabel, message: GmailMessageSummary): void {
    const text = formatSummaryLine(message);
    this.setSeen(`${label}:thread:${message.threadId}`, text);
    this.setSeen(`${label}:msg:${message.messageId}`, text);
  }

  private setSeen(key: string, value: string): void {
    if (this.seen.has(key)) this.seen.delete(key);
    this.seen.set(key, value);
    if (this.seen.size > MAX_SEEN_SUMMARIES) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
  }

  private requireAccount(label: GmailAccountLabel): GoogleAccount {
    const account = this.accounts.get(label);
    if (!account) throw new GoogleApiError("not_connected", `La cuenta ${labelName(label)} de Gmail no está conectada.`, { account: label });
    return account;
  }

  private requireManage(label: GmailAccountLabel): GoogleAccount {
    const account = this.requireAccount(label);
    const problem = this.cannotManage(label);
    if (problem) throw new GoogleApiError("not_connected", problem, { account: label });
    return account;
  }

  private statusFor(label: GmailAccountLabel, account: GoogleAccount | undefined): IntegrationStatusItem {
    const name = `Cuenta ${labelName(label)}`;
    if (!account) return { provider: "gmail", account: label, status: "disconnected", detail: `${name}: no conectada.` };
    switch (account.status) {
      case "connected": {
        const capabilities = account.scopes.includes(GMAIL_MODIFY_SCOPE)
          ? "lectura, envío, etiquetas y limpieza"
          : account.scopes.includes(GMAIL_SEND_SCOPE)
            ? "lectura y envío con confirmación; reconectala en Configuración para etiquetar y borrar"
            : "solo lectura";
        return {
          provider: "gmail",
          account: account.email,
          status: "connected",
          detail: `${name} conectada (${capabilities}).`,
        };
      }
      case "expired":
        return { provider: "gmail", account: account.email, status: "needs_action", detail: `${name}: la autorización venció; hay que reconectarla.` };
      case "revoked":
        return { provider: "gmail", account: account.email, status: "disconnected", detail: `${name}: acceso revocado.` };
      default:
        return { provider: "gmail", account: account.email, status: "error", detail: `${name}: falló la autorización; hay que reconectarla.` };
    }
  }
}
