import { z } from "zod";
import { MediaFormat } from "./media.js";
import { PublicationStatus, ReviewVerdict, TaskBlocker, TaskPhase, TaskStatus, TaskTarget } from "./tasks.js";
import { StudioCard } from "./studio.js";
import { VideoFile, VideoFormat, VideoSendState, VideoStatus } from "./videos.js";

const IsoDateTime = z.iso.datetime({ offset: true });

export const YoutubeCard = z.object({
  kind: z.literal("youtube"),
  requestId: z.string(),
  videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
  title: z.string(),
  channel: z.string().optional(),
  url: z.url(),
  thumbnailUrl: z.url().optional(),
  autoplay: z.boolean(),
});

export const SourcesCard = z.object({
  kind: z.literal("sources"),
  items: z.array(z.object({ title: z.string(), url: z.url().optional(), source: z.string(), date: z.string().optional() })),
});

export const ReminderCard = z.object({
  kind: z.literal("reminder"),
  reminderId: z.string(),
  text: z.string(),
  dueAt: IsoDateTime,
  timezone: z.string(),
  status: z.enum(["scheduled", "fired", "cancelled", "missed"]),
});

export const EventCard = z.object({
  kind: z.literal("event"),
  eventId: z.string(),
  title: z.string(),
  start: IsoDateTime,
  end: IsoDateTime.optional(),
  timezone: z.string(),
  location: z.string().optional(),
});

export const IntegrationProvider = z.enum(["claude", "gmail", "whatsapp", "calendar", "reminders", "youtube", "push", "voice", "agents", "github", "vercel", "drive"]);
export type IntegrationProvider = z.infer<typeof IntegrationProvider>;

export const IntegrationCard = z.object({
  kind: z.literal("integration"),
  provider: IntegrationProvider,
  account: z.string().optional(),
  status: z.enum(["connected", "disconnected", "needs_action", "error", "disabled"]),
  message: z.string(),
  actionUrl: z.string().optional(),
  actionLabel: z.string().optional(),
});

export const PairingCard = z.object({
  kind: z.literal("pairing"),
  provider: z.literal("whatsapp"),
  qr: z.string().optional(),
  code: z.string().optional(),
  expiresAt: IsoDateTime,
});

export const PushPermissionCard = z.object({
  kind: z.literal("push_permission"),
  reason: z.string(),
});

export const LinkCard = z.object({
  kind: z.literal("link"),
  url: z.url(),
  title: z.string(),
  description: z.string().optional(),
});

/** A file the owner attached to a message (a photo, a PDF), shown in their bubble. */
export const AttachmentCard = z.object({
  kind: z.literal("attachment"),
  attachmentId: z.uuid(),
  name: z.string().max(200),
  mediaType: z.string().max(100),
  size: z.number().int().nonnegative(),
});

/** A delegated task as the owner sees it in the chat. Built by the server from the task store. */
export const TaskCard = z.object({
  kind: z.literal("task"),
  taskId: z.uuid(),
  ref: z.number().int().positive(),
  title: z.string(),
  status: TaskStatus,
  phase: TaskPhase.nullable(),
  paused: z.boolean(),
  iteration: z.number().int().nonnegative(),
  summary: z.string().optional(),
  blocker: TaskBlocker.optional(),
  review: z
    .object({ verdict: ReviewVerdict, passed: z.number().int().nonnegative(), total: z.number().int().nonnegative() })
    .optional(),
  deliverables: z.array(z.object({ path: z.string(), description: z.string() })).max(20).optional(),
  costUsd: z.number().nonnegative(),
  budgetUsd: z.number().nonnegative(),
  /** A change to JARVIS itself, which the owner can publish. */
  build: z.boolean().optional(),
  /** A repository or new project the owner can ship the result to. */
  target: TaskTarget.optional(),
  /** The owner removed it from build mode. */
  archived: z.boolean().optional(),
  publication: z
    .object({
      status: PublicationStatus,
      step: z.string().max(40).optional(),
      commit: z.string().max(40).optional(),
      message: z.string().max(600).optional(),
      /** The pull request or the published site. */
      url: z.string().max(500).optional(),
    })
    .optional(),
  updatedAt: IsoDateTime,
});

/** A narrated video JARVIS makes, as the owner sees it in the chat: progress, preview and the files to share. */
export const VideoCard = z.object({
  kind: z.literal("video"),
  videoId: z.uuid(),
  version: z.number().int().positive(),
  title: z.string().max(80),
  format: VideoFormat,
  status: VideoStatus,
  progress: z.number().min(0).max(1),
  durationMs: z.number().int().nonnegative().optional(),
  files: z.object({
    full: VideoFile.optional(),
    light: VideoFile.optional(),
    thumbnail: z.uuid().optional(),
    srt: z.uuid().optional(),
    vtt: z.uuid().optional(),
  }),
  error: z.string().max(300).optional(),
  /** The send the owner asked for together with the video; their tap on the card sends it. */
  send: VideoSendState.optional(),
  updatedAt: IsoDateTime,
});
export type VideoCard = z.infer<typeof VideoCard>;

export const ChartKind = z.enum(["bar", "line", "area", "pie", "progress"]);
export type ChartKind = z.infer<typeof ChartKind>;

/** Data for a chart the assistant shows in the chat. Every series has one value per label; "progress" reads values as percentages. */
export const ChartShape = {
  title: z.string().min(1).max(80),
  chart: ChartKind,
  labels: z.array(z.string().min(1).max(40)).min(1).max(120),
  series: z
    .array(z.object({ name: z.string().min(1).max(40), values: z.array(z.number().finite()).min(1).max(120) }))
    .min(1)
    .max(10),
  unit: z.string().max(12).optional(),
  note: z.string().max(200).optional(),
};

export const ChartCard = z.object({ kind: z.literal("chart"), ...ChartShape });

/** A small table the assistant shows in the chat; cells are plain text. */
export const TableShape = {
  title: z.string().min(1).max(80),
  columns: z.array(z.string().min(1).max(40)).min(1).max(16),
  rows: z.array(z.array(z.string().max(200)).max(16)).max(300),
  note: z.string().max(200).optional(),
};

export const TableCard = z.object({ kind: z.literal("table"), ...TableShape });

/** A text the owner asked for (a message, a script, an email), shown in its own panel to read and copy. */
export const DocumentShape = {
  title: z.string().min(1).max(100),
  /** Markdown or plain text; what «Copiar» puts on the clipboard. */
  text: z.string().min(1).max(30_000),
};

export const DocumentCard = z.object({ kind: z.literal("document"), ...DocumentShape });

/** Up to three YouTube videos that may be what the owner asked for; tapping one downloads it. */
export const MediaChoiceCard = z.object({
  kind: z.literal("media_choice"),
  choiceId: z.uuid(),
  format: MediaFormat,
  /** Who gets the file once it is downloaded, as the owner calls them. */
  sendTo: z.string().optional(),
  options: z
    .array(
      z.object({
        videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
        title: z.string(),
        channel: z.string().optional(),
        /** Seconds. */
        duration: z.number().int().nonnegative().optional(),
        thumbnailUrl: z.url(),
      }),
    )
    .min(1)
    .max(3),
  chosen: z.number().int().min(0).max(2).optional(),
  expiresAt: IsoDateTime,
});

/** Up to three people the owner may mean by a name; tapping one tells Jarvis which. */
export const PersonChoiceCard = z.object({
  kind: z.literal("person_choice"),
  /** The name the owner said. */
  query: z.string().max(120),
  options: z
    .array(
      z.object({
        /** Their WhatsApp chat id: the phone one, or the hidden one (…@lid) while the number is unknown. */
        chatId: z.string().regex(/^\d{6,20}@(s\.whatsapp\.net|lid)$/),
        name: z.string().max(120),
        /** What tells them apart: their number, when they last talked, a group where they write. */
        detail: z.string().max(200),
      }),
    )
    .min(2)
    .max(3),
});

/** A web app JARVIS builds and runs, as the owner sees it in the chat: live progress while it is built, then its links. */
export const AppCard = z.object({
  kind: z.literal("app"),
  appId: z.number().int().positive(),
  title: z.string(),
  status: z.enum(["queued", "building", "built", "deploying", "live", "failed", "stopping", "stopped"]),
  activity: z.string().optional(),
  steps: z.array(z.object({ text: z.string(), status: z.enum(["pending", "in_progress", "completed"]) })).max(30),
  /** Only while the app is live: the secret link and the role links. */
  url: z.string().optional(),
  links: z.array(z.object({ label: z.string(), url: z.string() })).max(20),
  summary: z.string().optional(),
  error: z.string().optional(),
  /** Changes the owner asked for that will be built after the current version. */
  pendingChanges: z.boolean().optional(),
  updatedAt: IsoDateTime,
});

/** A video or song JARVIS downloads into Archivos from a link the owner sent: its progress, then the file. */
export const DownloadCard = z.object({
  kind: z.literal("download"),
  jobId: z.uuid(),
  /** YouTube, X, Instagram or Beelup. */
  site: z.string().max(40),
  url: z.url(),
  format: MediaFormat,
  status: z.enum(["queued", "running", "done", "failed", "cancelled"]),
  progress: z.number().min(0).max(1),
  /** What a long job is doing now («Bajando»). */
  stage: z.string().max(60).optional(),
  /** When a download the site blocked is tried again. */
  retryAt: IsoDateTime.optional(),
  /** The file in Archivos, while it is still there. */
  file: z.object({ transferId: z.uuid(), name: z.string().max(200), size: z.number().int().nonnegative() }).optional(),
  error: z.string().max(300).optional(),
});
export type DownloadCard = z.infer<typeof DownloadCard>;

export const EditStatus = z.enum(["queued", "analyze", "plan", "prepare", "render", "verify", "ready", "failed", "cancelled"]);
export type EditStatus = z.infer<typeof EditStatus>;

/** A video JARVIS edits from the owner's raw files: progress, then a light copy to watch and the full file to download. */
export const EditCard = z.object({
  kind: z.literal("edit"),
  editId: z.uuid(),
  version: z.number().int().positive(),
  title: z.string().max(80),
  status: EditStatus,
  progress: z.number().min(0).max(1),
  portrait: z.boolean(),
  durationMs: z.number().int().nonnegative().optional(),
  preview: z.uuid().optional(),
  thumbnail: z.uuid().optional(),
  size: z.number().int().nonnegative().optional(),
  notes: z.array(z.string().max(300)).max(8).default([]),
  warnings: z.array(z.string().max(300)).max(10).default([]),
  error: z.string().max(400).optional(),
  updatedAt: IsoDateTime,
});
export type EditCard = z.infer<typeof EditCard>;

const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const InvoiceStatus = z.enum(["previewed", "issuing", "authorized", "rejected", "indeterminate", "conflict"]);
export type InvoiceStatus = z.infer<typeof InvoiceStatus>;

/**
 * A Factura E (export of services) JARVIS prepares for ARCA: first the preview the owner approves,
 * then the authorized voucher or ARCA's answer. Money is in cents of `currency`.
 */
export const InvoiceCard = z.object({
  kind: z.literal("invoice"),
  draftId: z.uuid(),
  /** Binds the owner's OK to this exact data: issuing with another hash is refused. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  status: InvoiceStatus,
  environment: z.enum(["test", "production"]),
  issuerTaxId: z.string().max(11),
  pointOfSale: z.number().int().positive(),
  number: z.number().int().positive().optional(),
  client: z.object({
    name: z.string().max(200),
    address: z.string().max(300),
    taxId: z.string().max(50).optional(),
    countryTaxId: z.string().max(11).optional(),
  }),
  country: z.string().max(100),
  concept: z.string().max(200),
  period: z.string().max(100).optional(),
  date: IsoDay,
  paymentDate: IsoDay,
  paymentTerms: z.string().max(50),
  language: z.enum(["es", "en", "pt"]),
  /** ISO code when ARCA's one is known (USD, EUR, ARS), otherwise ARCA's. */
  currency: z.string().max(3),
  exchangeRate: z.string().max(24),
  exchangeRateDate: IsoDay.optional(),
  items: z
    .array(z.object({ description: z.string().max(4000), quantity: z.string().max(24), unitPrice: z.string().max(24), amount: z.number().int() }))
    .min(1)
    .max(50),
  total: z.number().int(),
  cae: z.string().max(14).optional(),
  caeDueDate: IsoDay.optional(),
  /** Only once authorized. */
  pdfUrl: z.string().max(200).optional(),
  /** ARCA's words when it rejected or observed it, or why the outcome is not known yet. */
  message: z.string().max(1000).optional(),
  updatedAt: IsoDateTime,
});
export type InvoiceCard = z.infer<typeof InvoiceCard>;
/** Where a place came from: the owner's own device (`iphone`, `browser`), a search JARVIS made, or an address the owner gave. */
export const PlaceSource = z.enum(["iphone", "browser", "search", "owner"]);
export type PlaceSource = z.infer<typeof PlaceSource>;

/**
 * A place on a map: where the owner is, or one JARVIS found. Coordinates are WGS84 degrees; a place
 * has coordinates, an address or at least a name. `distanceMeters` only comes with a recent reading of
 * where the owner is.
 */
export const PlaceCard = z.object({
  kind: z.literal("place"),
  name: z.string().min(1).max(120).optional(),
  address: z.string().min(1).max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  /** A Google Maps place id, only when a search gave one. */
  placeId: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/).optional(),
  accuracyMeters: z.number().nonnegative().max(1_000_000).optional(),
  capturedAt: IsoDateTime.optional(),
  distanceMeters: z.number().nonnegative().optional(),
  source: PlaceSource,
});
export type PlaceCard = z.infer<typeof PlaceCard>;

export const ProductCondition = z.enum(["new", "used", "refurbished"]);
export type ProductCondition = z.infer<typeof ProductCondition>;

/**
 * One publication to buy, as JARVIS read it. `verified` is true only when its own page was read at
 * `checkedAt`; otherwise the data is what the search listing showed. Shipping and installments only
 * appear when the page confirmed them.
 */
export const ProductOption = z.object({
  title: z.string().min(1).max(200),
  url: z.url().max(500),
  image: z.url().max(500).optional(),
  price: z.number().nonnegative().optional(),
  currency: z.enum(["ARS", "USD"]).optional(),
  condition: ProductCondition.optional(),
  /** The chosen variant in words: «Color: Negro · 128 GB». */
  variant: z.string().max(160).optional(),
  seller: z.string().max(120).optional(),
  shipping: z.string().max(80).optional(),
  installments: z.string().max(120).optional(),
  verified: z.boolean(),
  checkedAt: IsoDateTime,
  /** Why JARVIS picked it, in a few words. */
  reason: z.string().max(160).optional(),
});
export type ProductOption = z.infer<typeof ProductOption>;

/** Up to four publications side by side to compare and open; built by the server from what it read. */
export const ProductCard = z.object({
  kind: z.literal("product"),
  title: z.string().min(1).max(80).optional(),
  source: z.literal("mercadolibre"),
  options: z.array(ProductOption).min(1).max(4),
});
export type ProductCard = z.infer<typeof ProductCard>;

export const Card = z.discriminatedUnion("kind", [
  YoutubeCard,
  SourcesCard,
  ReminderCard,
  EventCard,
  IntegrationCard,
  PairingCard,
  PushPermissionCard,
  LinkCard,
  TaskCard,
  ChartCard,
  TableCard,
  DocumentCard,
  AttachmentCard,
  VideoCard,
  StudioCard,
  EditCard,
  DownloadCard,
  MediaChoiceCard,
  PersonChoiceCard,
  AppCard,
  InvoiceCard,
  PlaceCard,
  ProductCard,
]);
export type Card = z.infer<typeof Card>;
