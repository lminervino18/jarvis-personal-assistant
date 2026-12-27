import type { ToolInput } from "./tool-inputs.js";
import type { Exec } from "../videos/video-qa.js";
import type { TransferServices } from "./transfer-tools.js";
import type { DriveServices } from "./drive-tools.js";
import type { ImageService } from "../images/image-service.js";
import type { AiVideoService } from "../ai-videos/ai-video-service.js";
import type { RepoProjects } from "../projects/repo-projects.js";
import type { FileAnalysis, FileToAnalyze } from "../files/file-analysis.js";
import type { FileLinks } from "../files/file-links.js";
import type { WhatsAppFiles } from "../files/whatsapp-files.js";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import type { PageService } from "../pages/page-service.js";
import type { AppService } from "../apps/app-service.js";
import type { Card, IntegrationProvider, ToolName, ToolResult } from "@jarvis/contracts";
import type { Db } from "../db/database.js";
import type { GmailService } from "../integrations/gmail/gmail-service.js";
import type { YoutubeService } from "../integrations/youtube/youtube-service.js";
import type { TaskService } from "../tasks/task-service.js";
import type { VideoStore } from "../videos/video-store.js";
import type { StudioStore } from "../studio/studio-store.js";
import type { EditStore } from "../edits/edit-store.js";
import type { ChatStudies } from "../integrations/whatsapp/chat-study.js";
import type { VoiceNoteMaker } from "../voice/voice-note.js";
import type { PhoneActions } from "../phone/phone-actions.js";
import type { WebServices } from "./web-tools.js";
import type { Invoicing } from "../arca/arca-setup.js";
import type { IosRelease } from "../build-chat/ios-release.js";
import type { DesignReviewQueue } from "../design/review-queue.js";
import type { DesignIdentityStore } from "../design/identity-store.js";

/** Per-turn security state: records whether third-party sources were read in the turn. */
export interface TurnSecurityState {
  tainted: boolean;
  taintSources: Set<string>;
  /** True when the owner wrote this turn; their location is only read for them. */
  ownerAuthored?: boolean;
  authorizeWrite?: (tool: ToolName, input: unknown) => Promise<boolean>;
}

export interface IntegrationStatusItem {
  provider: IntegrationProvider;
  account?: string;
  status: "connected" | "disconnected" | "needs_action" | "error" | "disabled";
  detail: string;
  coverage?: { from?: string; to?: string };
}

export interface IntegrationStatusSource {
  status(): Promise<IntegrationStatusItem[]>;
  /** A card shown only to the owner's client (e.g. a pairing QR); never returned to the model. */
  pairingCard?(): Card | undefined;
}

/** Long-lived services shared by every turn. Integration modules add their clients here. */
export interface ToolServices {
  db: Db;
  timezone: string;
  backupRetentionDays: number;
  statusSources: IntegrationStatusSource[];
  gmail?: GmailService;
  youtube?: YoutubeService;
  tasks?: TaskService;
  /** Prepares GitHub repositories and new projects as targets for delegated tasks. */
  repoProjects?: RepoProjects;
  pages?: PageService;
  /** Web apps an agent builds and the host runs, each under its own secret link. */
  apps?: AppService;
  attachments?: AttachmentStore;
  /** Runs ffmpeg for tools that convert pictures; the real one when absent. */
  exec?: Exec;
  whatsappFiles?: WhatsAppFiles;
  fileLinks?: FileLinks;
  /** Origin of public file links (the pages host). */
  filesBaseUrl?: string;
  /** Reads any file for the model: images, transcripts, text of documents and sheets. */
  analyzeFile?: (file: FileToAnalyze) => Promise<FileAnalysis>;
  videos?: VideoStore;
  studio?: StudioStore;
  /** Videos edited from the owner's raw files. */
  edits?: EditStore;
  /** The owner's Google Drive. */
  drive?: DriveServices;
  /** Files passing between the owner's devices, and the links to upload or share them. */
  transfers?: TransferServices;
  /** Reads any public link: pages, their images and videos. */
  web?: WebServices;
  /** Image generation on the owner's ChatGPT plan, with the OpenAI API as fallback. */
  images?: Pick<ImageService, "start">;
  aiVideos?: Pick<AiVideoService, "start">;
  chatStudies?: ChatStudies;
  /** Speaks a text with JARVIS's voice as a WhatsApp voice note. */
  voiceNotes?: Pick<VoiceNoteMaker, "make">;
  /** WhatsApp chats whose @jarvis answer is being written: the answer goes out by itself, so the send tools refuse to write there. */
  answeringChats?: Set<string>;
  /** The name the videos' spoken intro uses («el asistente personal de …»). */
  ownerName?: string;
  /** What JARVIS asks the owner's iPhone to do: alarms, reminders with a place, the current location. */
  phone?: PhoneActions;
  /** Factura E through ARCA, or the settings it still needs. */
  invoicing?: Invoicing;
  /** Builds the iPhone app on Azure Pipelines or GitHub Actions and sends it to TestFlight. */
  iosRelease?: IosRelease;
  designReviews?: Pick<DesignReviewQueue, "enqueue" | "outcome" | "discard">;
  designIdentities?: Pick<DesignIdentityStore, "list" | "get" | "save" | "remove">;
}

export interface PlayerCommand {
  requestId: string;
  action: "open" | "play" | "pause";
  videoId?: string;
}

export interface ToolContext {
  services: ToolServices;
  conversationId: string;
  turnId: string;
  /** The WhatsApp chat the owner called JARVIS from in this turn, where the results of background work go back. */
  whatsappChatJid?: string;
  now(): Date;
  security: TurnSecurityState;
  emitCard(card: Card): void;
  emitPlayerCommand(command: PlayerCommand): void;
}

export interface ToolDefinition<N extends ToolName> {
  name: N;
  description: string;
  execute(ctx: ToolContext, input: ToolInput<N>): Promise<ToolResult<unknown>>;
  /** True only for failures known to precede every side effect. */
  canRetryFailure?(failure: Extract<ToolResult<unknown>, { ok: false }>): boolean;
  /** Checks or normalizes a call before it runs (for example resolving a recipient). */
  prepare?(ctx: ToolContext, input: ToolInput<N>): PreparedInput<ToolInput<N>>;
  writeEvidence?(ctx: ToolContext, input: ToolInput<N>): Promise<unknown>;
  changesState?(input: ToolInput<N>): boolean;
}

export type PreparedInput<I> = { input: I } | { refused: ToolResult<unknown> };

export type AnyToolDefinition = { [N in ToolName]: ToolDefinition<N> }[ToolName];

export function defineTool<N extends ToolName>(definition: ToolDefinition<N>): ToolDefinition<N> {
  return definition;
}
