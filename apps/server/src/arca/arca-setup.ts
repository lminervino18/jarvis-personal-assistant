import { readFileSync } from "node:fs";
import { createArcaClient, type ArcaClient } from "facturas";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/database.js";
import { SqliteArcaStore } from "./arca-store.js";
import { InvoiceDraftStore } from "./invoice-drafts.js";
import { InvoiceService } from "./invoice-service.js";

/** The invoice service, or the names of the settings it still needs. */
export type Invoicing = { service: InvoiceService } | { missing: string[] };

function readPem(path: string | undefined, prefix: string): string | undefined {
  if (!path) return undefined;
  try {
    const text = readFileSync(path, "utf8").trim();
    return text.startsWith(prefix) ? text : undefined;
  } catch {
    return undefined;
  }
}

function pointOfSale(value: string | undefined): number | undefined {
  const number = value && /^\d{1,5}$/.test(value) ? Number(value) : 0;
  return number > 0 ? number : undefined;
}

/** Reads the certificate and the key once, at startup; nothing of them is logged or kept outside the SDK. */
export function createInvoicing(config: AppConfig["arca"], db: Db, timezone: string): Invoicing {
  const taxId = config.taxId && /^\d{11}$/.test(config.taxId) ? config.taxId : undefined;
  const salesPoint = pointOfSale(config.pointOfSale);
  const certificatePem = readPem(config.certificateFile, "-----BEGIN CERTIFICATE-----");
  const privateKeyPem = readPem(config.privateKeyFile, "-----BEGIN");
  const missing = [
    ...(taxId ? [] : ["ARCA_TAX_ID"]),
    ...(certificatePem ? [] : ["ARCA_CERTIFICATE_FILE"]),
    ...(privateKeyPem ? [] : ["ARCA_PRIVATE_KEY_FILE"]),
    ...(salesPoint ? [] : ["ARCA_POINT_OF_SALE"]),
  ];
  if (!taxId || !salesPoint || !certificatePem || !privateKeyPem) return { missing };
  const store = new SqliteArcaStore(db);
  let client: ArcaClient;
  try {
    client = createArcaClient({ taxId, certificatePem, privateKeyPem, environment: config.environment, store, logger: { disabled: true } });
  } catch {
    return { missing: ["ARCA_CERTIFICATE_FILE", "ARCA_PRIVATE_KEY_FILE"] };
  }
  const issuer = { ...(config.issuerName ? { name: config.issuerName } : {}), ...(config.issuerAddress ? { address: config.issuerAddress } : {}) };
  return {
    service: new InvoiceService({ arca: client, store, drafts: new InvoiceDraftStore(db), environment: config.environment, taxId, pointOfSale: salesPoint, timezone, issuer }),
  };
}
