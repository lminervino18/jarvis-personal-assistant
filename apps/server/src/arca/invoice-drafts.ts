import type { InvoiceStatus } from "@jarvis/contracts";
import type { Db } from "../db/database.js";
import type { ArcaEnvironment, InvoiceData, InvoiceFields } from "./invoice-data.js";

export type DraftStatus = "draft" | InvoiceStatus;

/** What ARCA answered for an authorized voucher. */
export interface StoredVoucher {
  number: number;
  cae: string;
  caeExpiry: string;
  requestId?: number;
}

/** One invoice from the first words of the owner to ARCA's answer. */
export interface InvoiceDraft {
  id: string;
  environment: ArcaEnvironment;
  fields: InvoiceFields;
  /** Set once previewed; never changes after a send. */
  data?: InvoiceData;
  hash?: string;
  /** The turn that showed the preview: an OK typed in that same turn is not the owner's answer to it. */
  previewTurn?: string;
  status: DraftStatus;
  voucher?: StoredVoucher;
  message?: string;
  createdAt: string;
  updatedAt: string;
}

interface Row {
  id: string;
  environment: ArcaEnvironment;
  data_json: string;
  hash: string | null;
  status: DraftStatus;
  voucher_json: string | null;
  message: string | null;
  created_at: string;
  updated_at: string;
}

function fromRow(row: Row): InvoiceDraft {
  const stored = JSON.parse(row.data_json) as { fields: InvoiceFields; data?: InvoiceData; previewTurn?: string };
  return {
    id: row.id,
    environment: row.environment,
    fields: stored.fields,
    ...(stored.data ? { data: stored.data } : {}),
    ...(stored.previewTurn ? { previewTurn: stored.previewTurn } : {}),
    ...(row.hash ? { hash: row.hash } : {}),
    status: row.status,
    ...(row.voucher_json ? { voucher: JSON.parse(row.voucher_json) as StoredVoucher } : {}),
    ...(row.message ? { message: row.message } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const RECENT = 50;

/** Invoice drafts and their outcomes, in the server database. */
export class InvoiceDraftStore {
  constructor(private readonly db: Db) {}

  get(id: string): InvoiceDraft | undefined {
    const row = this.db.prepare("SELECT * FROM invoice_drafts WHERE id = ?").get(id) as Row | undefined;
    return row ? fromRow(row) : undefined;
  }

  save(draft: InvoiceDraft): void {
    this.db
      .prepare(
        `INSERT INTO invoice_drafts (id, environment, data_json, hash, status, point_of_sale, number, cae, voucher_json, message, created_at, updated_at)
         VALUES (@id, @environment, @data_json, @hash, @status, @point_of_sale, @number, @cae, @voucher_json, @message, @created_at, @updated_at)
         ON CONFLICT (id) DO UPDATE SET data_json = excluded.data_json, hash = excluded.hash, status = excluded.status, point_of_sale = excluded.point_of_sale,
           number = excluded.number, cae = excluded.cae, voucher_json = excluded.voucher_json, message = excluded.message, updated_at = excluded.updated_at`,
      )
      .run({
        id: draft.id,
        environment: draft.environment,
        data_json: JSON.stringify({ fields: draft.fields, ...(draft.data ? { data: draft.data } : {}), ...(draft.previewTurn ? { previewTurn: draft.previewTurn } : {}) }),
        hash: draft.hash ?? null,
        status: draft.status,
        point_of_sale: draft.data?.pointOfSale ?? null,
        number: draft.voucher?.number ?? null,
        cae: draft.voucher?.cae ?? null,
        voucher_json: draft.voucher ? JSON.stringify(draft.voucher) : null,
        message: draft.message ?? null,
        created_at: draft.createdAt,
        updated_at: draft.updatedAt,
      });
  }

  authorized(environment: ArcaEnvironment, pointOfSale: number, number: number): InvoiceDraft | undefined {
    const row = this.db
      .prepare("SELECT * FROM invoice_drafts WHERE status = 'authorized' AND environment = ? AND point_of_sale = ? AND number = ?")
      .get(environment, pointOfSale, number) as Row | undefined;
    return row ? fromRow(row) : undefined;
  }

  /** The latest authorized invoices, newest first, in any environment: their client data are the owner's. */
  recentAuthorized(): InvoiceDraft[] {
    const rows = this.db.prepare("SELECT * FROM invoice_drafts WHERE status = 'authorized' ORDER BY updated_at DESC LIMIT ?").all(RECENT) as Row[];
    return rows.map(fromRow);
  }

  /** Sends cut by a restart: nobody is waiting for them, so they become unknown until ARCA is asked. */
  settleInterrupted(message: string, now: Date): number {
    return this.db
      .prepare("UPDATE invoice_drafts SET status = 'indeterminate', message = ?, updated_at = ? WHERE status = 'issuing'")
      .run(message, now.toISOString()).changes;
  }
}
