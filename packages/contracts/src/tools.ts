import { z } from "zod";
import { ChartShape, DocumentShape, TableShape } from "./cards.js";
import { MediaFormat } from "./media.js";
import { StudioBrand, StudioPlan, StudioRequest } from "./studio.js";
import { VideoBrief, VideoSendRequest } from "./videos.js";

const isoDateTimeWithOffset = z.iso.datetime({ offset: true });
const IsoWithOffset = z
  .string()
  .refine((value) => isoDateTimeWithOffset.safeParse(value).success, "Fecha ISO 8601 con offset inválida")
  .describe("ISO 8601 con offset");
const EntityId = z.string().min(1).max(64);
const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha AAAA-MM-DD inválida");
const TaskRef = z.number().int().positive();
export const ProjectSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export const PageSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{2,60}$/);

export const MemoryCategory = z.enum(["preference", "fact", "person", "routine", "work", "other"]);
export type MemoryCategory = z.infer<typeof MemoryCategory>;

export const GmailAccountLabel = z.enum(["personal", "work"]);

const SplitPerson = z.string().trim().min(1).max(40);
const SplitAmount = z.number().positive().max(1_000_000_000);

/** Who gets a file once it is ready: a WhatsApp chat or an email address. */
export const SendFileTo = z.object({
  channel: z.enum(["whatsapp", "email"]),
  to: z.string().trim().min(1).max(254).describe("WhatsApp: id, número o nombre del chat, o «me» para el propio dueño. Email: la dirección"),
  text: z.string().trim().max(1500).optional().describe("Texto corto que acompaña al archivo; omitilo si el dueño no dijo nada"),
  subject: z.string().trim().min(1).max(200).optional(),
  account: GmailAccountLabel.optional(),
  /** A link to download it in original quality instead of the file; only when the owner asks for the link or for no quality loss. */
  asLink: z.boolean().optional(),
});
export type SendFileTo = z.infer<typeof SendFileTo>;

/** One piece of a PDF, in reading order. */
export const PdfBlock = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text: z.string().trim().min(1).max(160) }),
  z.object({ type: z.literal("text"), text: z.string().trim().min(1).max(4000) }),
  z.object({ type: z.literal("list"), items: z.array(z.string().trim().min(1).max(500)).min(1).max(200), ordered: z.boolean().optional() }),
  z.object({
    type: z.literal("table"),
    columns: z.array(z.string().trim().max(60)).min(1).max(16),
    rows: z.array(z.array(z.string().trim().max(300)).min(1).max(16)).min(1).max(1000),
    caption: z.string().trim().max(200).optional(),
  }),
  z.object({
    type: z.literal("chart"),
    kind: z.enum(["bar", "line", "pie"]),
    title: z.string().trim().max(120).optional(),
    labels: z.array(z.string().trim().min(1).max(40)).min(1).max(100),
    series: z.array(z.object({ name: z.string().trim().min(1).max(40), values: z.array(z.number().finite()).min(1).max(100) })).min(1).max(10),
    /** Shown next to the values («US$», «%», «km»). */
    unit: z.string().trim().max(12).optional(),
  }),
  /** A photo from the chat (JPEG or PNG). */
  z.object({ type: z.literal("image"), attachmentId: z.uuid(), caption: z.string().trim().max(200).optional() }),
  /** A highlighted box for what matters most. */
  z.object({ type: z.literal("note"), text: z.string().trim().min(1).max(1000) }),
  z.object({ type: z.literal("link"), text: z.string().trim().min(1).max(160), url: z.url().max(500).regex(/^https?:\/\//) }),
  z.object({ type: z.literal("pagebreak") }),
]);
export type PdfBlock = z.infer<typeof PdfBlock>;

/** A piece of a PDF made from files that already exist: pages of a PDF, or one photo. */
export const PdfPart = z.object({
  attachmentId: z.uuid(),
  pages: z.string().trim().max(120).optional().describe("Páginas a tomar, contando desde 1: «1-3,5», «2-» (de la 2 al final), «-2» (las dos primeras), «último». Todas si falta"),
  without: z.string().trim().max(120).optional().describe("Páginas a sacar con la misma forma («1» saca la primera, «último» la última)"),
  rotate: z.union([z.literal(90), z.literal(180), z.literal(270)]).optional().describe("Grados a girar las páginas en sentido horario"),
});
export type PdfPart = z.infer<typeof PdfPart>;
export type GmailAccountLabel = z.infer<typeof GmailAccountLabel>;

/**
 * Input shapes for every assistant tool, as zod raw shapes (the format the Agent SDK
 * `tool()` helper expects). The server validates again before executing.
 */
const EditFile = z.union([z.object({ attachmentId: z.uuid() }).strict(), z.object({ transferId: z.uuid() }).strict()]);

const Percent = z.number().min(0).max(100);
const Tolerance = z.number().min(0).max(100).optional().describe("Qué tan parecido al color tiene que ser, de 0 a 100 (12 por defecto; fondos lisos 8 a 15, fondos con degradé o sombras 20 a 35)");
const Rect = { x: Percent.describe("Izquierda, en % del ancho"), y: Percent.describe("Arriba, en % del alto"), w: Percent.describe("Ancho, en % del ancho"), h: Percent.describe("Alto, en % del alto") };

/** One step of a PNG edit; the steps run in order on the original picture. */
export const PngOp = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("remove_background"),
    tolerance: Tolerance,
    mode: z.enum(["edges", "everywhere"]).optional().describe("«edges» (por defecto) saca solo el fondo conectado al borde de la imagen y deja el mismo color si está adentro del dibujo (entre los brazos, dentro de una letra); «everywhere» saca ese color en toda la imagen, también adentro"),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Color del fondo, si no querés que lo detecte solo por el borde"),
    soft: z.number().int().min(0).max(1).optional().describe("1 (por defecto) suaviza el borde; 0 lo deja filoso"),
  }),
  z.object({ op: z.literal("remove_at"), x: Percent, y: Percent, tolerance: Tolerance, soft: z.number().int().min(0).max(1).optional() }).describe("Borra la zona de color parecido que toca ese punto: sirve para el fondo que quedó encerrado adentro del dibujo"),
  z.object({ op: z.literal("restore_at"), x: Percent, y: Percent, tolerance: Tolerance }).describe("Devuelve, tal cual la original, la zona de color parecido que toca ese punto: sirve cuando se borró parte del dibujo"),
  z.object({ op: z.literal("erase_rect"), ...Rect }).describe("Borra un rectángulo"),
  z.object({ op: z.literal("restore_rect"), ...Rect }).describe("Devuelve un rectángulo como estaba en la original"),
  z.object({ op: z.literal("defringe"), pixels: z.number().int().min(1).max(4).optional() }).describe("Come píxeles del borde para sacar el halo del fondo viejo"),
  z.object({ op: z.literal("crop"), ...Rect }).describe("Recorta a un rectángulo"),
  z.object({ op: z.literal("trim"), padding: z.number().int().min(0).max(200).optional() }).describe("Recorta a lo que quedó visible, con un margen opcional en píxeles"),
  z.object({ op: z.literal("resize"), maxSide: z.number().int().min(16).max(4096) }).describe("Achica para que el lado más largo mida como máximo esto"),
]);
export type PngOp = z.infer<typeof PngOp>;

export const DESIGN_TOPICS = ["creative-direction", "color", "tipografia", "formatos", "anti-generico", "referencias", "identidades", "motion", "flyers", "pdf-comercial", "presentacion-interactiva", "dispositivos", "control-visual"] as const;

export const DESIGN_STYLE_IDS = [
  "minimalista",
  "editorial",
  "corporativa",
  "institucional",
  "premium",
  "elegante",
  "tecnologica",
  "deportiva",
  "juvenil",
  "disruptiva",
  "gastronomica",
  "comercial",
  "retro",
  "vintage",
  "cinematografica",
  "festiva",
  "urbana",
  "brutalista",
  "swiss",
  "artistica",
  "academica",
  "informal",
  "fotografica",
  "experimental",
] as const;

const DesignHex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** The look a piece must keep, only when the request or a saved profile brings one; without it the piece is free. */
const DesignBrandInput = z.object({
  background: DesignHex.optional(),
  ink: DesignHex.optional().describe("Color del texto"),
  accent: DesignHex.optional(),
  support: DesignHex.optional().describe("Color de apoyo para tarjetas y fondos suaves"),
  extra: z.array(DesignHex).max(8).optional(),
  displayFont: z.string().trim().min(2).max(40).optional().describe("Tipografía de los títulos, de design_fonts"),
  bodyFont: z.string().trim().min(2).max(40).optional().describe("Tipografía de los textos, de design_fonts"),
});

export const toolInputs = {
  memory_search: {
    query: z.string().min(1).max(200),
    category: MemoryCategory.optional(),
    limit: z.number().int().min(1).max(20).optional(),
  },
  memory_update: {
    content: z.string().min(3).max(500),
    category: MemoryCategory,
    replacesMemoryId: EntityId.optional(),
  },
  memory_forget: {
    memoryId: EntityId,
    reason: z.string().max(200).optional(),
  },
  contacts_resolve: {
    name: z.string().min(1).max(80),
  },
  gmail_search: {
    account: z.enum(["personal", "work", "all"]),
    query: z.string().min(1).max(300),
    maxResults: z.number().int().min(1).max(50).optional(),
    pageToken: z.string().max(200).optional(),
  },
  gmail_get_thread: {
    account: GmailAccountLabel,
    threadId: z.string().min(1).max(64),
    lastMessages: z.number().int().min(1).max(30).optional(),
    bodyChars: z.number().int().min(200).max(60_000).optional(),
  },
  gmail_get_attachment: {
    account: GmailAccountLabel,
    messageId: z.string().min(1).max(64),
    index: z.number().int().min(0).max(200).describe("Posición del archivo en la lista de attachments del mensaje"),
  },
  gmail_labels: {
    account: z.enum(["personal", "work", "all"]).optional(),
  },
  gmail_create_label: {
    account: GmailAccountLabel.optional(),
    name: z.string().trim().min(1).max(100).describe("Nombre de la etiqueta; usá «/» para subetiquetas, por ejemplo «Pagos/Servicios»"),
  },
  gmail_update_label: {
    account: GmailAccountLabel.optional(),
    label: z.string().trim().min(1).max(100).describe("Nombre o id de la etiqueta del dueño a renombrar o borrar"),
    newName: z.string().trim().min(1).max(100).optional().describe("Nuevo nombre cuando se renombra la etiqueta"),
    delete: z.boolean().optional().describe("True para borrar la etiqueta (no borra los correos que la tienen)"),
  },
  gmail_organize: {
    account: GmailAccountLabel.optional(),
    threadIds: z.array(z.string().trim().min(1).max(64)).min(1).max(100).optional().describe("Hilos a ordenar (de gmail_search); modifica toda la conversación"),
    messageIds: z.array(z.string().trim().min(1).max(64)).min(1).max(100).optional().describe("Mensajes puntuales a ordenar cuando no se quiere tocar el hilo entero"),
    addLabels: z.array(z.string().trim().min(1).max(100)).min(1).max(20).optional().describe("Etiquetas a poner (por nombre o id; si una etiqueta de usuario no existe, se crea sola)"),
    removeLabels: z.array(z.string().trim().min(1).max(100)).min(1).max(20).optional().describe("Etiquetas a sacar (por nombre o id)"),
    archive: z.boolean().optional().describe("True para archivar (sacar de Recibidos); false para volver a Recibidos"),
    markRead: z.boolean().optional().describe("True para marcar como leído; false para marcar como no leído"),
    star: z.boolean().optional().describe("True para destacar con estrella; false para quitar la estrella"),
    important: z.boolean().optional().describe("True para marcar importante; false para quitar importante"),
    spam: z.boolean().optional().describe("True para mandar a spam; false para sacar de spam y volver a Recibidos"),
  },
  gmail_trash: {
    account: GmailAccountLabel.optional(),
    threadIds: z.array(z.string().trim().min(1).max(64)).min(1).max(100).optional().describe("Hilos a mandar a la papelera (o recuperar)"),
    messageIds: z.array(z.string().trim().min(1).max(64)).min(1).max(100).optional().describe("Mensajes puntuales a mandar a la papelera (o recuperar)"),
    restore: z.boolean().optional().describe("True para recuperar de la papelera en vez de borrar"),
  },
  whatsapp_search: {
    query: z.string().min(1).max(200),
    chatId: z.string().max(128).optional(),
    contactId: EntityId.optional(),
    since: IsoWithOffset.optional(),
    until: IsoWithOffset.optional(),
    limit: z.number().int().min(1).max(30).optional(),
    cursor: z.string().max(200).optional(),
  },
  whatsapp_get_messages: {
    chatId: z.string().min(1).max(128),
    before: IsoWithOffset.optional(),
    after: IsoWithOffset.optional(),
    limit: z.number().int().min(1).max(50).optional(),
    fullText: z.boolean().optional(),
  },
  whatsapp_send: {
    chatId: z.string().min(1).max(128),
    text: z.string().trim().min(1).max(2000),
    attachmentId: z.uuid().optional(),
    replyTo: z.string().min(1).max(128).optional().describe("messageId de un mensaje de ese mismo chat (de whatsapp_search o whatsapp_get_messages) para responderlo citado; solo si el dueño pide responder o citar un mensaje"),
  },
  calendar_list: {
    from: IsoWithOffset,
    to: IsoWithOffset,
  },
  calendar_create: {
    title: z.string().min(1).max(200),
    start: IsoWithOffset,
    end: IsoWithOffset.optional(),
    allDay: z.boolean().optional(),
    location: z.string().max(200).optional(),
    notes: z.string().max(1000).optional(),
    recurrence: z.string().max(200).optional(),
  },
  calendar_update: {
    eventId: EntityId,
    title: z.string().min(1).max(200).optional(),
    start: IsoWithOffset.optional(),
    end: IsoWithOffset.optional(),
    location: z.string().max(200).optional(),
    notes: z.string().max(1000).optional(),
    status: z.enum(["confirmed", "cancelled"]).optional(),
  },
  agreements_list: {
    status: z.enum(["proposed", "confirmed", "cancelled"]).optional(),
    contactId: EntityId.optional(),
    from: IsoWithOffset.optional(),
    to: IsoWithOffset.optional(),
  },
  agreements_propose: {
    title: z.string().min(1).max(200),
    details: z.string().max(1000).optional(),
    counterpartContactIds: z.array(EntityId).max(10).optional(),
    when: IsoWithOffset.optional(),
    sourceType: z.enum(["conversation", "whatsapp", "gmail"]),
    sourceRef: z.string().max(200).optional(),
  },
  agreements_confirm: {
    agreementId: EntityId,
    when: IsoWithOffset.optional(),
  },
  agreements_cancel: {
    agreementId: EntityId,
    reason: z.string().max(200).optional(),
  },
  reminders_create: {
    text: z.string().min(1).max(300),
    dueAt: IsoWithOffset,
    recurrence: z.string().max(200).optional(),
    sensitive: z.boolean().optional(),
    whatsappChatId: z.string().min(1).max(128).optional().describe("chat de WhatsApp (grupo o persona, id o nombre) al que se manda el texto del recordatorio a la hora indicada"),
  },
  reminders_list: {
    status: z.enum(["scheduled", "fired", "cancelled", "missed"]).optional(),
    from: IsoWithOffset.optional(),
    to: IsoWithOffset.optional(),
    limit: z.number().int().min(1).max(50).optional(),
  },
  reminders_update: {
    reminderId: EntityId,
    text: z.string().min(1).max(300).optional(),
    dueAt: IsoWithOffset.optional(),
    recurrence: z.string().max(200).nullable().optional(),
  },
  reminders_cancel: {
    reminderId: EntityId,
  },
  phone_alarm_set: {
    at: IsoWithOffset.optional().describe("hora a la que suena la alarma; para despertarse o una hora fija"),
    minutes: z.number().positive().max(1440).optional().describe("temporizador: suena dentro de estos minutos"),
    label: z.string().trim().min(1).max(60).optional(),
  },
  phone_alarm_list: {},
  phone_alarm_cancel: {
    alarmId: EntityId,
  },
  phone_reminder_place: {
    text: z.string().trim().min(1).max(200),
    on: z.enum(["arrive", "leave"]).describe("al llegar o al salir del lugar"),
    address: z.string().trim().min(3).max(300).optional().describe("dirección del lugar, completa para encontrarla en el mapa"),
    here: z.boolean().optional().describe("true para el lugar donde está el iPhone ahora"),
  },
  phone_location: {},
  youtube_search: {
    query: z.string().min(1).max(200),
    maxResults: z.number().int().min(1).max(5).optional(),
  },
  youtube_open: {
    videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
    autoplay: z.boolean().optional(),
  },
  youtube_play: {
    videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/).optional(),
  },
  youtube_pause: {},
  integrations_status: {},
  whatsapp_link_qr: {},
  show_chart: ChartShape,
  show_table: TableShape,
  show_document: DocumentShape,
  show_place: {
    name: z.string().trim().min(1).max(120).optional().describe("Nombre del lugar («Farmacia del Pueblo»)"),
    address: z.string().trim().min(3).max(300).optional().describe("Dirección completa, como la encontraste"),
    lat: z.number().min(-90).max(90).optional().describe("Latitud, solo si la trajo una fuente; nunca la inventes"),
    lng: z.number().min(-180).max(180).optional().describe("Longitud, junto con lat"),
    placeId: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/).optional().describe("Place ID de Google, solo si lo trajo una búsqueda"),
    source: z.enum(["search", "owner"]).optional().describe("«search» si lo encontraste vos (por defecto), «owner» si es una dirección que dio el dueño"),
  },
  show_products: {
    title: z.string().trim().min(1).max(80).optional().describe("Título corto de la comparación"),
    items: z
      .array(
        z.object({
          url: z.string().trim().min(8).max(500).describe("El url de la publicación tal como vino en web_read"),
          reason: z.string().trim().min(1).max(160).optional().describe("Por qué la elegiste, en pocas palabras"),
        }),
      )
      .min(1)
      .max(4),
  },
  task_create: {
    title: z.string().min(3).max(80),
    request: z.string().min(10).max(8000),
    project: ProjectSlug.optional(),
    /** An existing GitHub repository, as `owner/name` or its URL. */
    repo: z.string().min(3).max(200).optional(),
    /** A new project with its own repository and site, named with a short slug. */
    newProject: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/).optional(),
    attachmentIds: z.array(z.uuid()).max(10).optional(),
    /** A deep web search: many sources, parallel researchers, hours instead of minutes. Used alone, without repo, project or newProject. */
    research: z.boolean().optional(),
  },
  task_projects: {},
  task_list: {
    filter: z.enum(["active", "finished", "all"]).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  },
  task_status: {
    ref: TaskRef,
  },
  task_result: {
    ref: TaskRef,
  },
  task_feedback: {
    ref: TaskRef,
    message: z.string().min(1).max(4000),
  },
  task_control: {
    ref: TaskRef,
    action: z.enum(["pause", "resume", "cancel", "retry"]),
    addBudgetUsd: z.number().positive().max(20).optional(),
  },
  gmail_send: {
    account: GmailAccountLabel.optional(),
    to: z.array(z.email().max(254)).min(1).max(10),
    cc: z.array(z.email().max(254)).max(10).optional(),
    subject: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(20000),
    attachmentIds: z.array(z.uuid()).max(20).optional(),
  },
  whatsapp_voice_note: {
    chatId: z.string().min(1).max(128).describe("Id, número o nombre del chat; «me» para el propio dueño"),
    text: z.string().trim().min(1).max(700).describe("Lo que dice Jarvis, empezando por presentarse: «Hola Carme, soy Jarvis, el asistente de Loren…»"),
    replyTo: z.string().min(1).max(128).optional().describe("messageId de un mensaje de ese mismo chat (de whatsapp_search o whatsapp_get_messages) para responderlo citado; solo si el dueño pide responder o citar un mensaje"),
  },
  whatsapp_to_me: {
    text: z.string().trim().min(1).max(2000),
    attachmentId: z.uuid().optional(),
  },
  whatsapp_study: {
    chatIds: z.array(z.string().min(1).max(128)).min(1).max(8).describe("Chats a leer enteros: id, número o nombre"),
    focus: z.string().trim().max(300).optional().describe("La pregunta o consigna del dueño sobre el chat, tal cual la dijo («cuántos partidos no fue Mica», «qué se decidió del asado»): la lectura la responde con datos exactos"),
    since: z.string().trim().max(40).optional().describe("Leer desde esta fecha (2026-08-24 o con hora); sin eso, desde el principio"),
    until: z.string().trim().max(40).optional().describe("Leer hasta esta fecha; sin eso, hasta ahora"),
  },
  whatsapp_study_result: {
    batchId: z.uuid().optional(),
  },
  whatsapp_get_file: {
    chatId: z.string().min(1).max(128),
    messageId: z.string().min(1).max(128),
  },
  file_share_link: {
    attachmentId: z.uuid(),
  },
  video_create: {
    brief: VideoBrief,
    sendTo: VideoSendRequest.optional().describe("Solo si el dueño ya dijo a quién mandarlo: se envía apenas está listo"),
  },
  video_status: {
    videoId: z.uuid().optional(),
  },
  video_revise: {
    videoId: z.uuid(),
    brief: VideoBrief,
  },
  video_send: {
    videoId: z.uuid(),
    channel: z.enum(["whatsapp", "email"]),
    to: z.string().trim().min(1).max(254).describe("WhatsApp: id, número o nombre del chat. Email: la dirección"),
    text: z.string().trim().max(1500).optional().describe("Texto corto que acompaña al video; omitilo si el dueño lo quiere sin texto"),
    subject: z.string().trim().min(1).max(200).optional(),
    account: GmailAccountLabel.optional(),
  },
  video_page: {
    videoId: z.uuid(),
  },
  video_edit: {
    instructions: z.string().trim().min(1).max(4000).describe("El pedido del dueño completo y con sus palabras: qué video, para quién, estilo, duración, formato, música, textos, datos"),
    files: z.array(EditFile).min(1).max(30).describe("El material crudo: adjuntos del chat, archivos de WhatsApp (whatsapp_get_file) o de Archivos; la música va acá también"),
    title: z.string().trim().min(1).max(80).optional(),
  },
  video_edit_status: {
    editId: z.uuid().optional(),
  },
  video_edit_revise: {
    editId: z.uuid(),
    changes: z.string().trim().min(1).max(4000).describe("Lo que el dueño quiere cambiar, con sus palabras"),
    files: z.array(EditFile).max(20).optional().describe("Material nuevo para esta versión, si lo hay"),
  },
  video_edit_file: {
    editId: z.uuid(),
  },
  studio_create: {
    ...StudioRequest.shape,
    plan: StudioPlan.optional().describe("Solo si ya escribiste el plan completo; sin él, el estudio lo planifica a partir del pedido"),
  },
  studio_revise: {
    studioId: z.uuid(),
    instruction: z.string().trim().min(1).max(3000).describe("El cambio pedido con las palabras del dueño: «cambiá el cierre», «hacelo más corto», «pasalo a horizontal»"),
    keepScenes: z.array(z.string().max(24)).max(30).optional().describe("Ids de las escenas que no deben cambiar; el estudio las reutiliza tal cual, sin volver a renderizarlas"),
    reviewFirst: z.boolean().optional(),
    plan: StudioPlan.optional().describe("Solo si ya escribiste el plan completo de la versión nueva"),
  },
  studio_status: {
    studioId: z.uuid().optional(),
    includePlan: z.boolean().optional().describe("Devolver el plan completo (guion y línea de tiempo) para mostrarlo o corregirlo"),
  },
  studio_approve: {
    studioId: z.uuid(),
  },
  studio_control: {
    studioId: z.uuid(),
    action: z.enum(["cancel", "retry"]),
  },
  studio_brand: {
    action: z.enum(["get", "set"]),
    brand: StudioBrand.partial().optional().describe("Con set: los campos a guardar; los que no mandes quedan como estaban"),
  },
  studio_samples: {
    which: z.array(z.enum(["logo", "eclipse", "product", "edit", "pizzeria", "padel"])).max(6).optional().describe("Las pruebas de aceptación del estudio; sin lista, las cuatro"),
  },
  page_create: {
    title: z.string().trim().min(1).max(80),
    brief: z.string().trim().min(1).max(4000),
    attachmentIds: z.array(z.uuid()).max(20).optional(),
  },
  page_update: {
    slug: PageSlug,
    change: z.string().trim().min(1).max(4000),
    attachmentIds: z.array(z.uuid()).max(20).optional(),
  },
  drive_search: {
    /** Words in the file name; without it, the folder's contents (the Jarvis folder by default). */
    query: z.string().trim().max(200).optional(),
    /** A folder id or Drive link to list. */
    folderId: z.string().trim().max(500).optional(),
    account: GmailAccountLabel.optional(),
  },
  drive_create_folder: {
    name: z.string().trim().min(1).max(120),
    /** Parent folder id or link; the Jarvis folder by default. */
    parentId: z.string().trim().max(500).optional(),
    account: GmailAccountLabel.optional(),
  },
  drive_upload: {
    attachmentIds: z.array(z.uuid()).max(20).optional().describe("Archivos del chat: fotos, adjuntos, imágenes generadas, archivos de WhatsApp"),
    transferIds: z.array(z.uuid()).max(20).optional().describe("Elementos de Archivos (transfer_list), de cualquier tamaño: suben en segundo plano"),
    folderId: z.string().trim().max(500).optional().describe("Carpeta de destino (id o link); la carpeta Jarvis si no se indica"),
    folderPath: z.string().trim().max(300).optional().describe("Subcarpetas dentro del destino separadas por /, por ejemplo «Solares/Fecha 3»; las que faltan se crean"),
    name: z.string().trim().min(1).max(200).optional().describe("Nombre en Drive, cuando se sube un solo archivo"),
    account: GmailAccountLabel.optional(),
  },
  drive_upload_status: {
    uploadId: z.uuid().optional(),
  },
  drive_update: {
    fileId: z.string().trim().min(1).max(500),
    name: z.string().trim().min(1).max(200).optional(),
    folderId: z.string().trim().max(500).optional(),
    account: GmailAccountLabel.optional(),
  },
  drive_share: {
    fileId: z.string().trim().min(1).max(500),
    /** Anyone with the link can view. */
    anyone: z.boolean().optional(),
    email: z.email().optional(),
    role: z.enum(["reader", "writer"]).optional(),
    account: GmailAccountLabel.optional(),
  },
  drive_download: {
    /** A Drive or Docs link (file or folder), or a file id. */
    link: z.string().trim().min(5).max(500),
    account: GmailAccountLabel.optional(),
  },
  drive_trash: {
    fileId: z.string().trim().min(1).max(500),
    account: GmailAccountLabel.optional(),
  },
  transfer_list: {},
  transfer_upload_link: {
    /** Who will use the link, as the owner calls them («Marti»); it names what arrives. */
    label: z.string().trim().min(1).max(60).optional(),
  },
  transfer_share_link: {
    transferId: z.uuid(),
  },
  transfer_from_link: {
    /** A YouTube, X or Instagram link. */
    url: z.string().trim().url().max(500).optional(),
    /** Words to search on YouTube when the owner names a song or video without a link; the first result is downloaded. */
    search: z.string().trim().min(2).max(200).optional(),
    format: MediaFormat.optional(),
    sendTo: SendFileTo.optional(),
    driveTo: z
      .object({
        folderPath: z.string().trim().max(300).optional().describe("Subcarpetas dentro de la carpeta Jarvis, por ejemplo «Solares/Semifinales»"),
        name: z.string().trim().min(1).max(200).optional().describe("Nombre del archivo en Drive"),
      })
      .optional()
      .describe("Si el dueño pidió subirlo a Google Drive: se sube solo apenas termina de bajar"),
  },
  pdf_create: {
    title: z.string().trim().min(1).max(120),
    subtitle: z.string().trim().max(200).optional(),
    blocks: z.array(PdfBlock).min(1).max(400),
    /** The file name without extension; the title by default. */
    fileName: z.string().trim().min(1).max(80).optional(),
    branded: z.boolean().optional().describe("Solo true si el dueño pide la marca de Jarvis (cabecera, pie y firma). Por defecto el PDF sale sin ninguna marca"),
    showTitle: z.boolean().optional().describe("false si el dueño no quiere título, subtítulo ni fecha arriba: el PDF empieza directo con los bloques"),
  },
  pdf_edit: {
    parts: z
      .array(PdfPart)
      .min(1)
      .max(60)
      .describe("Lo que va en el PDF nuevo, en orden: páginas de PDFs que ya están en el chat o fotos (una por página). Para unir, poné varios; para recortar, usá pages; para sacar páginas, usá without"),
    fileName: z.string().trim().min(1).max(80).optional().describe("Nombre del archivo sin extensión"),
  },
  chat_files: {
    attachmentId: z.uuid().optional().describe("Un archivo puntual: devuelve lo que tiene adentro (las fotos para que las mires y el texto de PDFs, Word, Excel)"),
    limit: z.number().int().min(1).max(30).optional().describe("Cuántos archivos recientes listar; 10 por defecto"),
    search: z.string().trim().max(80).optional().describe("Parte del nombre («DNI», «Escaneo»)"),
  },
  transfer_suggest: {
    /** What the owner asked for, as words to search on YouTube («crimen cerati en vivo»). */
    query: z.string().trim().min(2).max(200),
    format: MediaFormat.optional(),
    sendTo: SendFileTo.optional(),
  },
  transfer_edit: {
    /** A YouTube, X or Instagram link to cut. */
    url: z.string().trim().url().max(500).optional(),
    /** Words to search on YouTube; the first result is cut. */
    search: z.string().trim().min(2).max(200).optional(),
    /** A video or song already in Archivos. */
    transferId: z.uuid().optional(),
    /** What to keep, in the owner's words; Jarvis finds it by listening and looking («el gol de Paredes de penal», «todos los goles»). */
    find: z.string().trim().min(3).max(300).optional(),
    /** Exact parts to keep, in seconds from the start, when the owner gave the times. */
    segments: z
      .array(z.object({ start: z.number().min(0), end: z.number().positive() }))
      .min(1)
      .max(50)
      .optional(),
    /** Seconds kept before and after each moment found; 2 by default. */
    padding: z.number().min(0).max(30).optional(),
    /** Cropped to 9:16 for stories or reels. */
    vertical: z.boolean().optional(),
    /** «iphone» (default) keeps the video; «mp3» only the audio of the parts. */
    format: z.enum(["iphone", "mp3"]).optional(),
    /** Also keep the whole video in Archivos. By default only the cut stays (a file already in Archivos is kept). */
    keepSource: z.boolean().optional(),
    sendTo: SendFileTo.optional(),
  },
  transfer_convert: {
    transferId: z.uuid(),
    format: MediaFormat.exclude(["max"]),
    sendTo: SendFileTo.optional(),
  },
  transfer_send: {
    transferId: z.uuid(),
    ...SendFileTo.shape,
  },
  design_guide: {
    topic: z.enum(DESIGN_TOPICS).describe("La guía de producción a leer antes de diseñar"),
  },
  design_devices: {},
  design_style: {
    ids: z.array(z.enum(DESIGN_STYLE_IDS)).max(4).optional().describe("Los estilos a leer completos; sin ids devuelve el índice de los 24 con cuándo sirve cada uno"),
    search: z.string().trim().max(80).optional().describe("Palabras del pedido (por ejemplo «cumpleaños», «deporte») para ver qué estilos encajan"),
  },
  design_fonts: {
    family: z.string().trim().max(40).optional().describe("Una tipografía: sus pesos, usos y con qué combina"),
    category: z.string().trim().max(30).optional().describe("sans-neutral, sans-geometric, sans-grotesk, sans-humanist, sans-rounded, condensed, display-impact, display-geometric, serif-editorial, serif-didone, serif-classic, slab, mono, handwritten"),
    use: z.string().trim().max(60).optional().describe("Para qué se necesita: «bodas», «deporte», «tecnología», «cuerpo de texto»…"),
    text: z.string().max(300).optional().describe("Un texto para comprobar que la tipografía lo puede escribir (acentos, ñ, signos)"),
  },
  design_identity: {
    action: z.enum(["list", "get", "save", "remove"]),
    id: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,40}$/).optional().describe("Identificador en minúsculas con guiones (ovante, general, panaderia-ana)"),
    name: z.string().trim().min(1).max(60).optional(),
    kind: z.enum(["marca", "persona", "cliente", "proyecto", "general"]).optional(),
    colors: z.object({ background: DesignHex.optional(), ink: DesignHex.optional(), accent: DesignHex.optional(), support: DesignHex.optional(), extra: z.array(DesignHex).max(8).optional() }).optional(),
    fonts: z.object({ display: z.string().trim().min(2).max(40).optional(), body: z.string().trim().min(2).max(40).optional() }).optional(),
    styles: z.array(z.enum(DESIGN_STYLE_IDS)).max(4).optional().describe("Estilos de design_style que la definen; reemplaza los guardados"),
    notes: z.string().trim().max(800).optional().describe("El tono y la idea de la identidad en palabras"),
    likes: z.array(z.string().trim().min(2).max(160)).max(12).optional().describe("Cosas a mantener; se suman a las guardadas"),
    avoid: z.array(z.string().trim().min(2).max(160)).max(12).optional().describe("Cosas a evitar; se suman a las guardadas"),
    forget: z.array(z.string().trim().min(2).max(160)).max(12).optional().describe("Reglas de likes o avoid a quitar, con el mismo texto"),
    logoAttachmentId: z.uuid().optional(),
    examples: z.array(z.object({ title: z.string().trim().min(1).max(80), attachmentId: z.uuid().optional(), note: z.string().trim().max(300).optional() })).max(8).optional().describe("Piezas aprobadas como ejemplo; reemplaza las guardadas"),
  },
  design_reference: {
    attachmentId: z.uuid().optional().describe("La imagen de referencia en el chat"),
    transferId: z.uuid().optional().describe("O una imagen de Archivos o Creaciones"),
    colors: z.number().int().min(3).max(10).default(6),
  },
  flyer_render: {
    name: z.string().trim().min(2).max(60).describe("Nombre del archivo, sin extensión"),
    format: z.enum(["post-4x5", "cuadrado", "historia", "a4", "horizontal", "personalizado"]).default("post-4x5"),
    width: z.number().int().min(200).max(4000).optional().describe("Solo con format personalizado"),
    height: z.number().int().min(200).max(4000).optional().describe("Solo con format personalizado"),
    svg: z.string().min(20).max(300_000).describe("El SVG de la pieza: texto real en <text>, fotos con href=\"attach:ID\" (foto del chat) o href=\"transfer:ID\" (Archivos o Creaciones), dispositivos con <device>"),
    brand: DesignBrandInput.optional(),
    scale: z.union([z.literal(1), z.literal(2)]).default(2),
    final: z.boolean().default(false).describe("false: borrador que solo ves vos. true: guarda el PNG en alta y el SVG editable"),
  },
  document_render: {
    name: z.string().trim().min(2).max(60).describe("Nombre del archivo, sin extensión"),
    typst: z.string().min(10).max(400_000).describe("El documento en Typst; empieza con #import \"estudio.typ\": * y #show: estudio"),
    brand: DesignBrandInput.optional(),
    attachmentIds: z.array(z.uuid()).max(8).optional().describe("Fotos del chat para el documento: entran como imagen-1, imagen-2… (con su extensión) en el orden que las pases"),
    transferIds: z.array(z.uuid()).max(8).optional().describe("Fotos de Archivos o Creaciones: siguen la numeración de attachmentIds"),
    final: z.boolean().default(false).describe("false: borrador que solo ves vos. true: guarda el PDF"),
  },
  page_review: {
    html: z.string().min(50).max(2_000_000).describe("El HTML autocontenido de la página o presentación, tal como se va a entregar (acepta <device>)"),
    screen: z.enum(["celular", "computadora", "ambas"]).default("ambas"),
    mode: z.enum(["slides", "scroll"]).default("scroll").describe("slides avanza con la flecha derecha; scroll baja por la página"),
    name: z.string().trim().min(2).max(60).optional().describe("Nombre del archivo al entregar, sin extensión"),
    final: z.boolean().default(false).describe("false: solo revisa. true: además guarda el HTML y lo deja en el chat y en Creaciones"),
  },
  design_edit: {
    attachmentId: z.uuid().optional().describe("El .svg o .html del chat a retocar"),
    transferId: z.uuid().optional().describe("O un .svg o .html de Archivos o Creaciones"),
    changes: z.array(z.object({ find: z.string().min(1).max(4000), replace: z.string().max(4000) })).min(1).max(30).describe("Fragmentos a cambiar; cada find tiene que aparecer una sola vez"),
    name: z.string().trim().min(2).max(60).optional().describe("Nombre del archivo nuevo, sin extensión"),
  },
  png_edit: {
    attachmentId: z.uuid().optional().describe("La imagen en el chat (foto que mandó el dueño o imagen generada)"),
    transferId: z.uuid().optional().describe("O una imagen de Archivos o Creaciones (transfer_list)"),
    ops: z.array(PngOp).max(30).describe("Los pasos, en orden, sobre la imagen original. Vacío para ver la original con su grilla"),
    final: z.boolean().optional().describe("false (por defecto): borrador, solo lo ves vos. true: guarda el PNG y se lo muestra al dueño"),
    name: z.string().trim().min(1).max(80).optional().describe("Nombre del archivo final, sin extensión"),
    previewBackground: z.enum(["checker", "magenta", "white", "black"]).optional().describe("Fondo para mirar la transparencia; cambialo si el sujeto se confunde con los cuadritos (magenta es el que mejor marca los restos de fondo)"),
  },
  image_create: {
    prompt: z.string().trim().min(3).max(4000),
    /** Images to edit or build on: photos from the chat, WhatsApp (whatsapp_get_file), Drive (drive_download) or earlier generated images. */
    attachmentIds: z.array(z.uuid()).max(4).optional(),
    /** Or images from Archivos or Creaciones (transfer_list). */
    transferIds: z.array(z.uuid()).max(4).optional(),
    quality: z.enum(["low", "medium", "high"]).optional(),
    format: z.enum(["square", "portrait", "landscape"]).optional(),
    /** A WhatsApp chat (id, number or name, or "me") that gets the image as soon as it is ready. */
    sendTo: z.object({ to: z.string().trim().min(1).max(120), text: z.string().trim().max(1000).optional() }).optional(),
    sticker: z
      .object({
        text: z.string().trim().min(1).max(60).optional().describe("Texto que se escribe sobre el sticker (si la imagen ya lo lleva dibujado, no lo repitas)"),
        textPosition: z.enum(["top", "center", "bottom"]).optional(),
        removeBackground: z.boolean().optional().describe("Saca el fondo (por defecto sí): pedí en el prompt un solo sujeto sobre fondo liso"),
      })
      .optional()
      .describe("En vez de la imagen, entrega un sticker de WhatsApp WebP armado solo con ella al terminar y, con sendTo, lo manda como sticker. Es el camino para «creá un sticker de…»: no uses then para eso"),
    /** What to do with the image once it is ready, complete with ids: JARVIS carries on with it by itself. */
    then: z.string().trim().min(3).max(1000).optional(),
  },
  sticker_make: {
    attachmentIds: z.array(z.uuid()).max(4).optional().describe("Imágenes del chat (fotos del dueño, de WhatsApp con whatsapp_get_file, generadas o el PNG de png_edit), hasta 4. Sin imágenes, el sticker es solo texto"),
    transferIds: z.array(z.uuid()).max(4).optional().describe("O imágenes de Archivos o Creaciones (transfer_list)"),
    removeBackground: z.boolean().optional().describe("true saca el fondo de cada imagen automáticamente (fondo parejo del borde). Para un recorte difícil hacelo antes con png_edit y pasá ese PNG"),
    layout: z.enum(["auto", "row", "column", "grid"]).optional().describe("Cómo se juntan varias imágenes: auto (2 en fila, 3 o 4 en grilla), row, column o grid"),
    text: z.string().trim().min(1).max(60).optional().describe("Texto del sticker, corto: se parte en renglones y se achica solo para entrar"),
    textPosition: z.enum(["top", "center", "bottom"]).optional().describe("Dónde va el texto (por defecto bottom). Elegilo para que no tape la cara"),
    textY: Percent.optional().describe("Alto exacto del centro del texto, en % del sticker de arriba a abajo; pisa a textPosition"),
    textFont: z.enum(["Anton", "Bebas Neue", "Lilita One", "Bungee", "Archivo Black", "Caveat", "Righteous", "Montserrat"]).optional().describe("Letra (Anton por defecto, la clásica de sticker)"),
    textColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Color del texto (blanco por defecto)"),
    outlineColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Color del contorno del texto (negro por defecto)"),
    background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Fondo liso detrás de todo; sin esto el sticker queda transparente"),
    final: z.boolean().optional().describe("false (por defecto): borrador, solo lo ves vos. true: guarda el sticker WebP, se lo muestra al dueño y lo manda si hay sendTo"),
    name: z.string().trim().min(1).max(80).optional().describe("Nombre del archivo, sin extensión"),
    sendTo: z.object({ to: z.string().trim().min(1).max(120) }).optional().describe("Chat de WhatsApp (id, número o nombre, o «me») que recibe el sticker; solo con final: true y si el dueño dijo a quién"),
  },
  ai_video_create: {
    /** What happens in the video, in English and in detail: action, camera, light, style and sound. */
    prompt: z.string().trim().min(3).max(2000),
    /** Photos the owner sent (chat or WhatsApp), up to 4. */
    attachmentIds: z.array(z.uuid()).max(4).optional(),
    /** animate: the one photo comes alive as the first frame. references: the video takes the people and things in the photos into a new scene. */
    photos: z.enum(["animate", "references"]).optional(),
    level: z.enum(["economico", "normal", "premium"]).optional(),
    seconds: z.number().int().min(1).max(15).optional(),
    format: z.enum(["portrait", "landscape"]).optional(),
    /** A WhatsApp chat (id, number or name, or "me") that gets the video as soon as it is ready. */
    sendTo: z.object({ to: z.string().trim().min(1).max(120), text: z.string().trim().max(1000).optional() }).optional(),
  },
  tricount: {
    name: z.string().trim().min(1).max(80).describe("Nombre del reparto, para retomarlo después: «Asado del sábado», «Viaje a Bariloche»"),
    people: z.array(SplitPerson).max(40).optional().describe("Todos los que entran en el reparto; si lo pasás, reemplaza la lista guardada"),
    expenses: z
      .array(
        z.object({
          concept: z.string().trim().min(1).max(80),
          amount: SplitAmount.describe("En pesos"),
          paidBy: SplitPerson,
          participants: z.array(SplitPerson).max(40).optional().describe("Quiénes lo consumieron; todos si se omite"),
          shares: z.record(z.string().max(40), z.number().positive().max(100)).optional().describe("Partes desiguales: nombre → peso (2 = el doble)"),
        }),
      )
      .max(100)
      .optional()
      .describe("Gastos nuevos; se suman a los guardados"),
    removeExpenses: z.array(z.string().trim().min(1).max(80)).max(50).optional().describe("Conceptos de gastos guardados a sacar"),
    payments: z.array(z.object({ from: SplitPerson, to: SplitPerson, amount: SplitAmount })).max(100).optional().describe("Transferencias que ya se hicieron para saldar"),
    aliases: z.record(z.string().max(40), z.string().trim().min(1).max(60)).optional().describe("Alias bancarios: nombre → alias; quedan guardados para los próximos repartos"),
  },
  app_create: {
    title: z.string().trim().min(1).max(60).describe("Nombre corto de la app, por ejemplo «Cumple de Juli»"),
    brief: z.string().trim().min(1).max(8000).describe("Todo lo que el dueño pidió, con sus palabras: qué es, para quién, qué tiene que hacer, estilo y detalles"),
    attachmentIds: z.array(z.uuid()).max(50).optional().describe("Adjuntos del chat o archivos bajados de WhatsApp (whatsapp_get_file) que la app tiene que usar"),
    transferIds: z.array(z.uuid()).max(50).optional().describe("Elementos de Archivos (transfer_list) que la app tiene que usar, en calidad original"),
  },
  app_update: {
    app: z.string().trim().min(1).max(60).describe("El slug o el número de la app (app_list)"),
    change: z.string().trim().min(1).max(8000).describe("Qué cambiar, con las palabras del dueño"),
    attachmentIds: z.array(z.uuid()).max(50).optional(),
    transferIds: z.array(z.uuid()).max(50).optional(),
  },
  app_list: {},
  app_stop: {
    app: z.string().trim().min(1).max(60).describe("El slug o el número de la app (app_list)"),
  },
  ios_release: {
    action: z.enum(["request", "status", "logs", "cancel", "usage", "provider"]).describe("request: pide una versión nueva de la app iPhone para TestFlight; status: estado y etapas; logs: el final del log; cancel: cancela la ejecución en curso; usage: minutos usados este mes en Azure; provider: ver o cambiar el proveedor por defecto"),
    provider: z.enum(["azure", "github"]).optional().describe("Qué proveedor compila: azure (Azure Pipelines) o github (GitHub Actions, el respaldo). En request y cancel, el que el dueño eligió para esta versión; en provider, el nuevo por defecto. Si el dueño no lo dijo, no lo inventes: usá el por defecto"),
    run: z.number().int().positive().optional().describe("Número de la ejecución; si falta, la última (o la que está en curso para cancel)"),
    step: z.string().trim().min(1).max(80).optional().describe("Etapa o paso cuyo log se quiere; por defecto el que falló"),
  },
  web_read: {
    mercadoLibre: z.string().trim().min(1).max(100).optional().describe("Búsqueda en Mercado Libre Argentina. Usá la URL https://listado.mercadolibre.com.ar/ y poné acá el producto"),
    maxPesos: z.number().int().positive().max(9999999999).optional().describe("Precio máximo en pesos para mercadoLibre"),
    cheapestFirst: z.boolean().optional().describe("Ordenar mercadoLibre por menor precio"),
    condition: z.enum(["new", "used"]).optional().describe("Solo publicaciones nuevas o usadas en mercadoLibre, si el dueño lo pidió"),
    scroll: z.number().int().min(0).max(3).optional().describe("Pantallas a bajar en Mercado Libre en el iPhone"),
    url: z.string().trim().min(8).max(2000).describe("Link de la página (http o https)"),
    render: z.boolean().optional().describe("true para forzar la lectura con navegador del lado de Jina cuando la lectura rápida salió incompleta"),
    maxChars: z.number().int().min(500).max(40_000).optional().describe("Largo máximo del texto devuelto; 12000 por defecto"),
    offset: z.number().int().min(0).max(2_000_000).optional().describe("Desde qué caracter seguir leyendo una página larga"),
  },
  web_images: {
    urls: z.array(z.string().trim().min(8).max(2000)).min(1).max(4).describe("Links directos a imágenes (los de 'images' de web_read o uno que dio el dueño), hasta 4"),
  },
  web_images_save: {
    urls: z.array(z.string().trim().min(8).max(2000)).min(1).max(20).describe("Links directos a las imágenes que el dueño quiere guardar en Archivos"),
  },
  web_video: {
    url: z.string().trim().min(8).max(2000).describe("Link de un video de YouTube, X o Instagram"),
    language: z.string().trim().min(2).max(8).optional().describe("Idioma de los subtítulos, por ejemplo «es» o «en»; el del video por defecto"),
    maxChars: z.number().int().min(500).max(40_000).optional().describe("Largo máximo de los subtítulos devueltos; 15000 por defecto"),
    offset: z.number().int().min(0).max(2_000_000).optional().describe("Desde qué caracter seguir leyendo unos subtítulos largos"),
  },
  page_list: {},
  page_responses: {
    slug: PageSlug,
    limit: z.number().int().min(1).max(100).optional(),
  },
  arca_invoice_prepare: {
    draftId: z.uuid().optional().describe("El borrador a corregir (de una vista previa o de un intento anterior); sin esto arma uno nuevo"),
    clientName: z.string().trim().min(1).max(200).optional().describe("Razón social del cliente del exterior"),
    clientAddress: z.string().trim().min(1).max(300).optional().describe("Domicilio del cliente"),
    country: z.string().trim().min(1).max(60).optional().describe("País del cliente: el nombre («Estados Unidos») o su código de país de ARCA"),
    clientTaxId: z.string().trim().min(1).max(50).optional().describe("Identificación fiscal del cliente en su país (EIN, VAT, RUT…)"),
    clientCountryTaxId: z.string().regex(/^\d{11}$/).optional().describe("CUIT país que ARCA le asigna al país del cliente, solo si el dueño la usa"),
    concept: z.string().trim().min(1).max(200).optional().describe("Qué se factura, por ejemplo «Servicios de desarrollo de software»"),
    period: z.string().trim().min(1).max(60).optional().describe("El período facturado con las palabras del dueño, por ejemplo «noviembre 2026»"),
    amount: z.number().positive().max(100_000_000).optional().describe("Importe total en la moneda de la factura, con hasta dos decimales"),
    currency: z.enum(["USD", "EUR", "ARS"]).optional(),
    date: IsoDay.optional().describe("Fecha de la factura (AAAA-MM-DD); hoy si el dueño no dijo otra"),
    paymentDate: IsoDay.optional().describe("Fecha de pago (AAAA-MM-DD), igual o posterior a la de la factura; la de la factura si el dueño no dijo otra"),
    paymentTerms: z.string().trim().min(1).max(50).optional().describe("Forma de pago, por ejemplo «Transferencia bancaria»"),
    language: z.enum(["es", "en", "pt"]).optional().describe("Idioma del comprobante"),
    paidInForeignCurrency: z.boolean().optional().describe("True si el cliente paga en esa misma moneda extranjera"),
    observations: z.string().trim().min(1).max(1000).optional(),
  },
  arca_invoice_issue: {
    draftId: z.uuid(),
    hash: z.string().regex(/^[0-9a-f]{64}$/).describe("El hash de la vista previa que el dueño aprobó"),
  },
  arca_invoice_get: {
    number: z.number().int().positive().max(99_999_999).describe("Número de la factura E en el punto de venta de JARVIS"),
  },
  arca_invoice_last: {},
} as const satisfies Record<string, z.ZodRawShape>;

export type ToolName = keyof typeof toolInputs;
export type ToolInput<T extends ToolName> = z.infer<z.ZodObject<(typeof toolInputs)[T]>>;

export const toolNames = Object.keys(toolInputs) as ToolName[];

/** Tools whose results contain third-party content (emails, chats, web pages, video titles). */
export const untrustedContentTools: ReadonlySet<ToolName> = new Set<ToolName>([
  "gmail_search",
  "gmail_get_thread",
  "gmail_get_attachment",
  "whatsapp_search",
  "whatsapp_get_messages",
  "whatsapp_get_file",
  "chat_files",
  "whatsapp_study_result",
  "youtube_search",
  "task_result",
  "page_responses",
  "drive_search",
  "drive_download",
  "transfer_suggest",
  "web_read",
  "web_images",
  "web_video",
]);

/** Built-in Claude tools the runtime may expose. They are all treated as untrusted sources. */
export const builtinTools = ["WebSearch"] as const;
export type BuiltinTool = (typeof builtinTools)[number];

/**
 * Tools that change persistent state and run at most once per (turn, tool, input) idempotency key.
 */
/** Writes that send something to other people: after third-party content they still need the check against the owner's words. */
export const outboundTools: ReadonlySet<ToolName> = new Set<ToolName>(["gmail_send", "whatsapp_send", "whatsapp_voice_note", "drive_share", "video_send", "transfer_send"]);
export const stateChangingTools: ReadonlySet<ToolName> = new Set<ToolName>([
  "whatsapp_link_qr",
  "memory_update",
  "memory_forget",
  "calendar_create",
  "calendar_update",
  "agreements_propose",
  "agreements_confirm",
  "agreements_cancel",
  "reminders_create",
  "reminders_update",
  "reminders_cancel",
  "phone_alarm_set",
  "phone_alarm_cancel",
  "phone_reminder_place",
  "task_create",
  "task_feedback",
  "task_control",
  "whatsapp_send",
  "whatsapp_voice_note",
  "whatsapp_to_me",
  "whatsapp_get_file",
  "whatsapp_study",
  "pdf_create",
  "pdf_edit",
  "png_edit",
  "sticker_make",
  "flyer_render",
  "document_render",
  "page_review",
  "design_edit",
  "design_identity",
  "tricount",
  "page_create",
  "page_update",
  "gmail_send",
  "gmail_get_attachment",
  "gmail_create_label",
  "gmail_update_label",
  "gmail_organize",
  "gmail_trash",
  "file_share_link",
  "video_create",
  "video_revise",
  "video_send",
  "video_page",
  "video_edit",
  "video_edit_revise",
  "video_edit_file",
  "studio_create",
  "studio_revise",
  "studio_approve",
  "studio_control",
  "studio_brand",
  "studio_samples",
  "image_create",
  "ai_video_create",
  "drive_create_folder",
  "drive_upload",
  "drive_download",
  "drive_update",
  "drive_share",
  "drive_trash",
  "transfer_upload_link",
  "transfer_share_link",
  "transfer_from_link",
  "transfer_convert",
  "transfer_send",
  "transfer_edit",
  "web_images_save",
  "app_create",
  "app_update",
  "app_stop",
  "ios_release",
  "arca_invoice_issue",
]);

export const ToolErrorCode = z.enum([
  "not_connected",
  "auth_expired",
  "revoked",
  "rate_limited",
  "not_found",
  "invalid_input",
  "ambiguous",
  "disabled",
  "upstream_error",
  "internal",
]);
export type ToolErrorCode = z.infer<typeof ToolErrorCode>;

export interface ToolSource {
  /** e.g. "memory", "gmail", "whatsapp", "calendar", "youtube". */
  provider: string;
  /** Real account identifier when applicable, e.g. the Gmail address. Never a token. */
  account?: string;
}

export interface ToolPage {
  hasMore: boolean;
  nextCursor?: string;
}

/** What the data covers, so "not found" is never presented as "does not exist". */
export interface ToolCoverage {
  from?: string;
  to?: string;
  note?: string;
}

export interface ToolSuccess<T> {
  ok: true;
  source: ToolSource;
  fetchedAt: string;
  items: T[];
  page?: ToolPage;
  coverage?: ToolCoverage;
  /** Guidance for the model, e.g. "Do not claim the video is playing until confirmed". */
  note?: string;
}

export interface ToolFailure {
  ok: false;
  error: {
    code: ToolErrorCode;
    message: string;
    retryable: boolean;
  };
}

export type ToolResult<T> = ToolSuccess<T> | ToolFailure;
