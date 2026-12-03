import { Browsers, proto, type SocketConfig } from "baileys";

export const BRIDGE_BROWSER = Browsers.ubuntu("Chrome");

/**
 * Socket settings chosen to look like one quiet, stable linked device and to ask WhatsApp for as little
 * as possible. Each field is explained in docs/integrations/whatsapp.md (anti-ban measures). Nothing is
 * ignored by Baileys: it would answer statuses, broadcasts and newsletters with a rejection, WhatsApp
 * answers that with a stream error that drops the connection, and the message comes back on the next
 * one. The store ignores them instead (`isIgnoredJid`).
 */
export function conservativeSocketConfig(logger: SocketConfig["logger"]): Partial<SocketConfig> {
  return {
    logger,
    browser: BRIDGE_BROWSER,
    countryCode: "AR",
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: ({ syncType }) =>
      syncType !== proto.HistorySync.HistorySyncType.FULL && syncType !== proto.HistorySync.HistorySyncType.ON_DEMAND,
    shouldIgnoreJid: () => false,
    emitOwnEvents: false,
    generateHighQualityLinkPreview: false,
    getMessage: async () => undefined,
  };
}
