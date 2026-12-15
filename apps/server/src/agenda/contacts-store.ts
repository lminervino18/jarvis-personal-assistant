import { randomUUID } from "node:crypto";
import type { Db } from "../db/database.js";
import { normalizeText } from "./normalize.js";

const NICKNAMES: Record<string, string[]> = {
  pepe: ["jose"],
  paco: ["francisco"],
  pancho: ["francisco"],
  nacho: ["ignacio"],
  lucho: ["luis"],
  juancho: ["juan"],
  juani: ["juan", "juana"],
  fede: ["federico"],
  santi: ["santiago"],
  guille: ["guillermo"],
  mati: ["matias"],
  seba: ["sebastian"],
  nico: ["nicolas"],
  ale: ["alejandro", "alejandra"],
  flor: ["florencia"],
  vicky: ["victoria"],
  caro: ["carolina"],
  tomi: ["tomas"],
  facu: ["facundo"],
  agus: ["agustin", "agustina"],
  gaby: ["gabriel", "gabriela"],
  dani: ["daniel", "daniela"],
  sofi: ["sofia"],
  cami: ["camila"],
  manu: ["manuel", "manuela"],
};

export type AliasSource = "owner" | "whatsapp" | "gmail" | "import";
export type IdentityKind = "whatsapp_jid" | "email" | "phone";
export type ContactMatchKind = "exact" | "partial" | "nickname";

export interface Contact {
  id: string;
  displayName: string;
  aliases: string[];
  identities: { kind: IdentityKind; value: string }[];
}

export interface ContactMatch extends Contact {
  match: ContactMatchKind;
}

export interface NewContact {
  displayName: string;
  notes?: string;
  aliases?: string[];
  aliasSource?: AliasSource;
  identities?: { kind: IdentityKind; value: string }[];
}

/** A person as the owner has them saved in the iPhone. */
export interface ImportedContact {
  name: string;
  nickname?: string;
  phones: string[];
  emails: string[];
}

export interface ImportResult {
  created: number;
  updated: number;
  skipped: number;
}

const PHONE_KEY_DIGITS = 10;

/** The last ten digits, so «+54 9 11 5555-6666», «11 5555-6666» and a WhatsApp number meet. */
function phoneKey(phone: string): string | undefined {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-PHONE_KEY_DIGITS) : undefined;
}

function identityKey(kind: IdentityKind, value: string): string | undefined {
  if (kind === "email") return `email:${value.trim().toLowerCase()}`;
  if (kind === "whatsapp_jid" && !value.endsWith("@s.whatsapp.net")) return undefined;
  const key = phoneKey(kind === "whatsapp_jid" ? value.split("@")[0] ?? "" : value);
  return key ? `phone:${key}` : undefined;
}

interface CandidateRow {
  id: string;
  display_name: string;
  alias_normalized: string | null;
}

const MATCH_ORDER: ContactMatchKind[] = ["exact", "partial", "nickname"];

function containsWords(name: string, words: string): boolean {
  return ` ${name} `.includes(` ${words} `);
}

function matchKind(names: string[], query: string): ContactMatchKind | undefined {
  if (names.includes(query)) return "exact";
  if (names.some((name) => containsWords(name, query))) return "partial";
  const formalNames = NICKNAMES[query] ?? [];
  if (formalNames.some((formal) => names.some((name) => containsWords(name, formal)))) return "nickname";
  return undefined;
}

/** People the owner talks about, with aliases and identities. People are never merged automatically. */
export class ContactStore {
  constructor(private readonly db: Db) {}

  create(input: NewContact, now = new Date()): Contact {
    const id = randomUUID();
    const at = now.toISOString();
    this.db.transaction(() => {
      this.db
        .prepare("INSERT INTO contacts (id, display_name, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, input.displayName, input.notes ?? null, at, at);
      const addAlias = this.db.prepare(
        "INSERT OR IGNORE INTO contact_aliases (contact_id, alias, alias_normalized, source) VALUES (?, ?, ?, ?)",
      );
      for (const alias of input.aliases ?? []) addAlias.run(id, alias, normalizeText(alias), input.aliasSource ?? "owner");
      const addIdentity = this.db.prepare("INSERT INTO contact_identities (contact_id, kind, value) VALUES (?, ?, ?)");
      for (const identity of input.identities ?? []) addIdentity.run(id, identity.kind, identity.value);
    })();
    return this.get(id) as Contact;
  }

  get(id: string): Contact | undefined {
    const row = this.db.prepare("SELECT id, display_name FROM contacts WHERE id = ?").get(id) as
      | { id: string; display_name: string }
      | undefined;
    if (!row) return undefined;
    const aliases = this.db.prepare("SELECT alias FROM contact_aliases WHERE contact_id = ? ORDER BY alias").all(id) as { alias: string }[];
    const identities = this.db
      .prepare("SELECT kind, value FROM contact_identities WHERE contact_id = ? ORDER BY kind, value")
      .all(id) as Contact["identities"];
    return { id: row.id, displayName: row.display_name, aliases: aliases.map((a) => a.alias), identities };
  }

  missingIds(ids: readonly string[]): string[] {
    const exists = this.db.prepare("SELECT 1 FROM contacts WHERE id = ?");
    return ids.filter((id) => !exists.get(id));
  }

  /**
   * Finds every plausible person for a name, alias or nickname, ignoring case and accents.
   * Only the strongest match tier is returned (exact, then partial words, then nicknames).
   */
  resolve(name: string, limit = 10): ContactMatch[] {
    const query = normalizeText(name);
    if (!query) return [];
    const matches = [...this.candidateNames()].flatMap(([id, names]) => {
      const match = matchKind(names, query);
      return match ? [{ id, match }] : [];
    });
    const best = MATCH_ORDER.find((kind) => matches.some((m) => m.match === kind));
    return matches
      .filter((m) => m.match === best)
      .map((m) => ({ ...(this.get(m.id) as Contact), match: m.match }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, "es"))
      .slice(0, limit);
  }

  /**
   * Adds people from the owner's iPhone. Someone already known by a phone or an email gets the
   * iPhone's name as an alias and the ways to reach them that were missing; anyone else becomes a
   * new person. People are never merged: a contact that matches several is skipped, and so is one
   * with neither a phone nor an email. Importing the same contacts again changes nothing.
   */
  importContacts(contacts: readonly ImportedContact[], now = new Date()): ImportResult {
    const result: ImportResult = { created: 0, updated: 0, skipped: 0 };
    const at = now.toISOString();
    this.db.transaction(() => {
      const known = this.identityIndex();
      for (const contact of contacts) {
        const identities = [
          ...contact.phones.flatMap((phone) => (phoneKey(phone) ? [{ kind: "phone" as const, value: phone.replace(/[^\d+]/g, "") }] : [])),
          ...contact.emails.map((email) => ({ kind: "email" as const, value: email.trim().toLowerCase() })),
        ];
        const keys = identities.flatMap(({ kind, value }) => identityKey(kind, value) ?? []);
        const matches = new Set(keys.flatMap((key) => [...(known.get(key) ?? [])]));
        if (identities.length === 0 || matches.size > 1) {
          result.skipped += 1;
          continue;
        }
        const [existing] = matches;
        const id = existing ?? randomUUID();
        if (!existing) {
          this.db.prepare("INSERT INTO contacts (id, display_name, notes, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)").run(id, contact.name, at, at);
        }
        this.addImported(id, contact, identities);
        for (const key of keys) known.set(key, new Set([...(known.get(key) ?? []), id]));
        result[existing ? "updated" : "created"] += 1;
      }
    })();
    return result;
  }

  private addImported(id: string, contact: ImportedContact, identities: { kind: IdentityKind; value: string }[]): void {
    const addAlias = this.db.prepare("INSERT OR IGNORE INTO contact_aliases (contact_id, alias, alias_normalized, source) VALUES (?, ?, ?, 'import')");
    for (const alias of [contact.name, contact.nickname]) if (alias?.trim()) addAlias.run(id, alias.trim(), normalizeText(alias));
    const addIdentity = this.db.prepare("INSERT OR IGNORE INTO contact_identities (contact_id, kind, value) VALUES (?, ?, ?)");
    for (const identity of identities) addIdentity.run(id, identity.kind, identity.value);
  }

  private identityIndex(): Map<string, Set<string>> {
    const rows = this.db.prepare("SELECT contact_id, kind, value FROM contact_identities").all() as { contact_id: string; kind: IdentityKind; value: string }[];
    const index = new Map<string, Set<string>>();
    for (const row of rows) {
      const key = identityKey(row.kind, row.value);
      if (key) index.set(key, new Set([...(index.get(key) ?? []), row.contact_id]));
    }
    return index;
  }

  private candidateNames(): Map<string, string[]> {
    const rows = this.db
      .prepare("SELECT c.id, c.display_name, a.alias_normalized FROM contacts c LEFT JOIN contact_aliases a ON a.contact_id = c.id")
      .all() as CandidateRow[];
    const names = new Map<string, string[]>();
    for (const row of rows) {
      const list = names.get(row.id) ?? [normalizeText(row.display_name)];
      if (row.alias_normalized) list.push(row.alias_normalized);
      names.set(row.id, list);
    }
    return names;
  }
}
