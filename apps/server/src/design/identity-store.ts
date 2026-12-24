import type { Db } from "../db/database.js";

export interface IdentityColors {
  background?: string;
  ink?: string;
  accent?: string;
  support?: string;
  extra?: string[];
}

export interface IdentityData {
  colors?: IdentityColors;
  fonts?: { display?: string; body?: string };
  styles?: string[];
  notes?: string;
  likes?: string[];
  avoid?: string[];
  logoAttachmentId?: string;
  examples?: { title: string; attachmentId?: string; note?: string }[];
}

export type IdentityKind = "marca" | "persona" | "cliente" | "proyecto" | "general";

export interface Identity extends IdentityData {
  id: string;
  name: string;
  kind: IdentityKind;
  updatedAt: string;
}

export interface IdentityChange extends IdentityData {
  name?: string;
  kind?: IdentityKind;
  forget?: string[];
}

interface Row {
  id: string;
  name: string;
  kind: IdentityKind;
  data_json: string;
  updated_at: string;
}

const union = (current: string[] | undefined, added: string[] | undefined, removed: string[] | undefined): string[] | undefined => {
  if (!added && !removed) return current;
  const gone = new Set((removed ?? []).map((item) => item.toLowerCase()));
  const merged = [...new Set([...(current ?? []), ...(added ?? [])])].filter((item) => !gone.has(item.toLowerCase()));
  return merged.length > 0 ? merged : undefined;
};

const toIdentity = (row: Row): Identity => ({ id: row.id, name: row.name, kind: row.kind, updatedAt: row.updated_at, ...(JSON.parse(row.data_json) as IdentityData) });

/** Brands, people, clients and projects the designer keeps apart, plus the owner's general taste. */
export class DesignIdentityStore {
  constructor(private readonly db: Db) {}

  list(): Identity[] {
    return (this.db.prepare("SELECT * FROM design_identities ORDER BY name").all() as Row[]).map(toIdentity);
  }

  get(id: string): Identity | undefined {
    const row = this.db.prepare("SELECT * FROM design_identities WHERE id = ?").get(id) as Row | undefined;
    return row ? toIdentity(row) : undefined;
  }

  save(id: string, change: IdentityChange, now: Date): Identity {
    const current = this.get(id);
    const { name, kind, forget, likes, avoid, colors, fonts, ...rest } = change;
    const data: IdentityData = {
      ...(current?.colors || colors ? { colors: { ...current?.colors, ...colors } } : {}),
      ...(current?.fonts || fonts ? { fonts: { ...current?.fonts, ...fonts } } : {}),
      ...(current?.styles ? { styles: current.styles } : {}),
      ...(current?.notes ? { notes: current.notes } : {}),
      ...(current?.logoAttachmentId ? { logoAttachmentId: current.logoAttachmentId } : {}),
      ...(current?.examples ? { examples: current.examples } : {}),
    };
    Object.assign(data, Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)));
    const nextLikes = union(current?.likes, likes, forget);
    const nextAvoid = union(current?.avoid, avoid, forget);
    if (nextLikes) data.likes = nextLikes;
    if (nextAvoid) data.avoid = nextAvoid;
    const at = now.toISOString();
    this.db
      .prepare(
        `INSERT INTO design_identities (id, name, kind, data_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, data_json = excluded.data_json, updated_at = excluded.updated_at`,
      )
      .run(id, name ?? current?.name ?? id, kind ?? current?.kind ?? "proyecto", JSON.stringify(data), at, at);
    return this.get(id)!;
  }

  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM design_identities WHERE id = ?").run(id).changes > 0;
  }
}
