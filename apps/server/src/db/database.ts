import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { sql as initSql } from "./migrations/001-init.js";
import { sql as syncCursorsSql } from "./migrations/002-sync-cursors.js";
import { sql as waOutboxSql } from "./migrations/003-wa-outbox.js";
import { sql as turnUsageSql } from "./migrations/004-turn-usage.js";
import { sql as pagesSql } from "./migrations/005-pages.js";
import { sql as attachmentsSql } from "./migrations/006-attachments.js";
import { sql as whatsappMediaSql } from "./migrations/007-whatsapp-media.js";
import { sql as videosSql } from "./migrations/008-videos.js";
import { sql as chatStudiesSql } from "./migrations/009-chat-studies.js";
import { sql as videoSendSql } from "./migrations/010-video-send.js";
import { sql as serviceAccountsSql } from "./migrations/011-service-accounts.js";
import { sql as transfersSql } from "./migrations/012-transfers.js";
import { sql as mediaDownloadsSql } from "./migrations/013-media-downloads.js";
import { sql as mediaJobsSql } from "./migrations/014-media-jobs.js";
import { sql as mediaChoicesSql } from "./migrations/015-media-choices.js";
import { sql as mediaEditsSql } from "./migrations/016-media-edits.js";
import { sql as whatsappWatchSql } from "./migrations/017-whatsapp-watch.js";
import { sql as whatsappQuotesSql } from "./migrations/018-whatsapp-quotes.js";
import { sql as whatsappPeopleSql } from "./migrations/019-whatsapp-people.js";
import { sql as whatsappWakeSql } from "./migrations/020-whatsapp-wake.js";
import { sql as whatsappSendersSql } from "./migrations/021-whatsapp-senders.js";
import { sql as driveUploadsSql } from "./migrations/022-drive-uploads.js";
import { sql as mediaDriveSql } from "./migrations/023-media-drive.js";
import { sql as tricountsSql } from "./migrations/024-tricounts.js";
import { sql as videoEditsSql } from "./migrations/025-video-edits.js";
import { sql as maintenanceSql } from "./migrations/026-maintenance.js";
import { sql as voiceTurnMetricsSql } from "./migrations/027-voice-turn-metrics.js";
import { sql as pageExpirySql } from "./migrations/028-page-expiry.js";
import { sql as studyRangeSql } from "./migrations/029-study-range.js";
import { sql as pendingAiTurnsSql } from "./migrations/030-pending-ai-turns.js";
import { sql as reminderWhatsappSql } from "./migrations/031-reminder-whatsapp.js";
import { sql as transferCreationsSql } from "./migrations/032-transfer-creations.js";
import { sql as conversationChannelSql } from "./migrations/033-conversation-channel.js";
import { sql as leadsSql } from "./migrations/034-leads.js";
import { sql as leadsPipelineSql } from "./migrations/035-leads-pipeline.js";
import { sql as leadEmailsSql } from "./migrations/036-lead-emails.js";
import { sql as leadConversationsSql } from "./migrations/037-lead-conversations.js";
import { sql as voiceCallsSql } from "./migrations/038-voice-calls.js";
import { sql as calendarGoogleSql } from "./migrations/039-calendar-google.js";
import { sql as apnsDevicesSql } from "./migrations/040-apns-devices.js";
import { sql as dropConfirmationsSql } from "./migrations/041-drop-confirmations.js";
import { sql as liveActivitiesSql } from "./migrations/042-live-activities.js";
import { sql as deviceScopesSql } from "./migrations/043-device-scopes.js";
import { sql as phoneActionsSql } from "./migrations/044-phone-actions.js";
import { sql as workActivitiesSql } from "./migrations/045-work-activities.js";
import { sql as pendingShareSql } from "./migrations/046-pending-share.js";
import { sql as dropLeadsSql } from "./migrations/047-drop-leads.js";
import { sql as arcaInvoicesSql } from "./migrations/048-arca-invoices.js";
import { sql as shareRequestsSql } from "./migrations/049-share-requests.js";
import { sql as mediaConversationSql } from "./migrations/050-media-conversation.js";
import { sql as studioSql } from "./migrations/051-studio.js";
import { sql as designReviewsSql } from "./migrations/052-design-reviews.js";
import { sql as designIdentitiesSql } from "./migrations/053-design-identities.js";
import { sql as designReviewSitesSql } from "./migrations/054-design-review-sites.js";
import { sql as mediaReplyChatSql } from "./migrations/055-media-reply-chat.js";
import { sql as googleClientSql } from "./migrations/060-google-client.js";
import { sql as productProvidersSql } from "./migrations/056-product-providers.js";
import { sql as mailProviderSql } from "./migrations/057-mail-provider.js";
import { sql as studioQualitySql } from "./migrations/058-studio-quality.js";
import { sql as whatsappRepliesSql } from "./migrations/059-whatsapp-replies.js";
import { sql as tasksSql } from "./work-migrations/001-tasks.js";
import { sql as plannerSessionSql } from "./work-migrations/002-planner-session.js";
import { sql as taskArchiveSql } from "./work-migrations/004-task-archive.js";
import { sql as publicationsSql } from "./work-migrations/003-publications.js";
import { sql as projectTargetsSql } from "./work-migrations/005-project-targets.js";
import { sql as buildChatSql } from "./work-migrations/006-build-chat.js";
import { sql as appsSql } from "./work-migrations/007-apps.js";
import { sql as appExpirySql } from "./work-migrations/008-app-expiry.js";
import { sql as buildFilesSql } from "./work-migrations/009-build-files.js";
import { sql as buildLiveSql } from "./work-migrations/010-build-live.js";
import { sql as buildSessionsSql } from "./work-migrations/011-build-sessions.js";
import { sql as buildReposSql } from "./work-migrations/012-build-repos.js";
import { sql as taskKindSql } from "./work-migrations/013-task-kind.js";
import { sql as buildSessionReposSql } from "./work-migrations/014-build-session-repos.js";
import { sql as publicationStageSql } from "./work-migrations/015-publication-stage.js";
import { sql as ownerNotesSql } from "./work-migrations/016-owner-notes.js";
import { sql as publicationAuditSql } from "./work-migrations/017-publication-audit.js";
import { sql as productResourcesSql } from "./work-migrations/018-product-resources.js";

export type Db = Database.Database;

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Ordered list of schema migrations. Only append; never edit an applied migration. */
export const migrations: Migration[] = [
  { version: 1, name: "init", sql: initSql },
  { version: 2, name: "sync_cursors", sql: syncCursorsSql },
  { version: 3, name: "wa_outbox", sql: waOutboxSql },
  { version: 4, name: "turn_usage", sql: turnUsageSql },
  { version: 5, name: "pages", sql: pagesSql },
  { version: 6, name: "attachments", sql: attachmentsSql },
  { version: 7, name: "whatsapp_media", sql: whatsappMediaSql },
  { version: 8, name: "videos", sql: videosSql },
  { version: 9, name: "chat_studies", sql: chatStudiesSql },
  { version: 10, name: "video_send", sql: videoSendSql },
  { version: 11, name: "service_accounts", sql: serviceAccountsSql },
  { version: 12, name: "transfers", sql: transfersSql },
  { version: 13, name: "media_downloads", sql: mediaDownloadsSql },
  { version: 14, name: "media_jobs", sql: mediaJobsSql },
  { version: 15, name: "media_choices", sql: mediaChoicesSql },
  { version: 16, name: "media_edits", sql: mediaEditsSql },
  { version: 17, name: "whatsapp_watch", sql: whatsappWatchSql },
  { version: 18, name: "whatsapp_quotes", sql: whatsappQuotesSql },
  { version: 19, name: "whatsapp_people", sql: whatsappPeopleSql },
  { version: 20, name: "whatsapp_wake", sql: whatsappWakeSql },
  { version: 21, name: "whatsapp_senders", sql: whatsappSendersSql },
  { version: 22, name: "drive_uploads", sql: driveUploadsSql },
  { version: 23, name: "media_drive", sql: mediaDriveSql },
  { version: 24, name: "tricounts", sql: tricountsSql },
  { version: 25, name: "video-edits", sql: videoEditsSql },
  { version: 26, name: "maintenance", sql: maintenanceSql },
  { version: 27, name: "voice-turn-metrics", sql: voiceTurnMetricsSql },
  { version: 28, name: "page-expiry", sql: pageExpirySql },
  { version: 29, name: "study-range", sql: studyRangeSql },
  { version: 30, name: "pending-ai-turns", sql: pendingAiTurnsSql },
  { version: 31, name: "reminder-whatsapp", sql: reminderWhatsappSql },
  { version: 32, name: "transfer-creations", sql: transferCreationsSql },
  { version: 33, name: "conversation-channel", sql: conversationChannelSql },
  { version: 34, name: "leads", sql: leadsSql },
  { version: 35, name: "leads-pipeline", sql: leadsPipelineSql },
  { version: 36, name: "lead-emails", sql: leadEmailsSql },
  { version: 37, name: "lead-conversations", sql: leadConversationsSql },
  { version: 38, name: "voice-calls", sql: voiceCallsSql },
  { version: 39, name: "calendar-google", sql: calendarGoogleSql },
  { version: 40, name: "apns-devices", sql: apnsDevicesSql },
  { version: 41, name: "drop-confirmations", sql: dropConfirmationsSql },
  { version: 42, name: "live-activities", sql: liveActivitiesSql },
  { version: 43, name: "device-scopes", sql: deviceScopesSql },
  { version: 44, name: "phone-actions", sql: phoneActionsSql },
  { version: 45, name: "work-activities", sql: workActivitiesSql },
  { version: 46, name: "pending-share", sql: pendingShareSql },
  { version: 47, name: "drop-leads", sql: dropLeadsSql },
  { version: 48, name: "arca-invoices", sql: arcaInvoicesSql },
  { version: 49, name: "share-requests", sql: shareRequestsSql },
  { version: 50, name: "media-conversation", sql: mediaConversationSql },
  { version: 51, name: "studio", sql: studioSql },
  { version: 52, name: "design-reviews", sql: designReviewsSql },
  { version: 53, name: "design-identities", sql: designIdentitiesSql },
  { version: 54, name: "design-review-sites", sql: designReviewSitesSql },
  { version: 55, name: "media-reply-chat", sql: mediaReplyChatSql },
  { version: 56, name: "product-providers", sql: productProvidersSql },
  { version: 57, name: "mail-provider", sql: mailProviderSql },
  { version: 58, name: "studio-quality", sql: studioQualitySql },
  { version: 59, name: "whatsapp-replies", sql: whatsappRepliesSql },
  { version: 60, name: "google-client", sql: googleClientSql },
];

/**
 * Migrations of the work database (delegated tasks). It is a separate file so the agent
 * runner never mounts the personal database.
 */
export const workMigrations: Migration[] = [
  { version: 1, name: "tasks", sql: tasksSql },
  { version: 2, name: "planner_session", sql: plannerSessionSql },
  { version: 3, name: "publications", sql: publicationsSql },
  { version: 4, name: "task_archive", sql: taskArchiveSql },
  { version: 5, name: "project_targets", sql: projectTargetsSql },
  { version: 6, name: "build_chat", sql: buildChatSql },
  { version: 7, name: "apps", sql: appsSql },
  { version: 8, name: "app-expiry", sql: appExpirySql },
  { version: 9, name: "build-files", sql: buildFilesSql },
  { version: 10, name: "build-live", sql: buildLiveSql },
  { version: 11, name: "build-sessions", sql: buildSessionsSql },
  { version: 12, name: "build-repos", sql: buildReposSql },
  { version: 13, name: "task-kind", sql: taskKindSql },
  { version: 14, name: "build-session-repos", sql: buildSessionReposSql },
  { version: 15, name: "publication-stage", sql: publicationStageSql },
  { version: 16, name: "owner-notes", sql: ownerNotesSql },
  { version: 17, name: "publication-audit", sql: publicationAuditSql },
  { version: 18, name: "product-resources", sql: productResourcesSql },
];

/**
 * Opens the SQLite database with the settings every process (server, worker, WhatsApp
 * bridge) must share: WAL for concurrent readers, a busy timeout for writers, and
 * enforced foreign keys.
 */
export function openDatabase(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  return db;
}

export function migrate(db: Db, list: readonly Migration[] = migrations): number[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const isApplied = db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?");
  const newlyApplied: number[] = [];
  for (const migration of list) {
    if (isApplied.get(migration.version)) continue;
    const applied = db.transaction(() => {
      if (isApplied.get(migration.version)) return false;
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
      return true;
    }).immediate();
    if (applied) newlyApplied.push(migration.version);
  }
  return newlyApplied;
}

export function openMigratedDatabase(path: string, list: readonly Migration[] = migrations): Db {
  const db = openDatabase(path);
  migrate(db, list);
  return db;
}
