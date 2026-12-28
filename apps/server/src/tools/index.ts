import { fileTools } from "./file-tools.js";
import type { ToolName } from "@jarvis/contracts";
import { agreementsTools } from "./agreements-tools.js";
import { appTools } from "./app-tools.js";
import { calendarTools } from "./calendar-tools.js";
import { contactsTools } from "./contacts-tools.js";
import { displayTools } from "./display-tools.js";
import { gmailTools } from "./gmail-tools.js";
import { integrationsStatus, whatsappLinkQr } from "./integrations-tools.js";
import { memoryTools } from "./memory-tools.js";
import { pageTools } from "./page-tools.js";
import { phoneTools } from "./phone-tools.js";
import { remindersTools } from "./reminders-tools.js";
import { taskTools } from "./task-tools.js";
import { videoTools } from "./video-tools.js";
import { studioTools } from "./studio-tools.js";
import { editTools } from "./edit-tools.js";
import { imageTools } from "./image-tools.js";
import { aiVideoTools } from "./ai-video-tools.js";
import { driveTools } from "./drive-tools.js";
import { tricountTools } from "./tricount-tools.js";
import { transferTools } from "./transfer-tools.js";
import { pdfTools } from "./pdf-tools.js";
import { pngTools } from "./png-tools.js";
import { stickerTools } from "./sticker-tools.js";
import { designTools } from "./design-tools.js";
import { chatStudyTools } from "./chat-study-tools.js";
import { whatsappTools } from "./whatsapp-tools.js";
import { youtubeTools } from "./youtube-tools.js";
import { webTools } from "./web-tools.js";
import { arcaTools } from "./arca-tools.js";
import { iosTools } from "./ios-tools.js";
import type { AnyToolDefinition } from "./types.js";

/** Every tool the assistant can use. A tool absent from this list cannot be called. */
export const allTools: readonly AnyToolDefinition[] = [
  ...memoryTools,
  ...contactsTools,
  ...calendarTools,
  ...agreementsTools,
  ...remindersTools,
  ...phoneTools,
  ...gmailTools,
  ...youtubeTools,
  ...whatsappTools,
  integrationsStatus,
  whatsappLinkQr,
  ...taskTools,
  ...displayTools,
  ...pageTools,
  ...appTools,
  ...fileTools,
  ...videoTools,
  ...studioTools,
  ...editTools,
  ...imageTools,
  ...aiVideoTools,
  ...driveTools,
  ...tricountTools,
  ...transferTools,
  ...pdfTools,
  ...pngTools,
  ...stickerTools,
  ...designTools,
  ...chatStudyTools,
  ...webTools,
  ...arcaTools,
  ...iosTools,
];

export const toolsByName: ReadonlyMap<ToolName, AnyToolDefinition> = new Map(allTools.map((tool) => [tool.name, tool]));
