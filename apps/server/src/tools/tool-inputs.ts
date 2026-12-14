import { toolInputs as sharedToolInputs, type ToolInput as SharedToolInput, type ToolName } from "@jarvis/contracts";
import { z } from "zod";

const transferFromLinkInput = {
  ...sharedToolInputs.transfer_from_link,
  cameras: z.array(z.string().trim().min(1).max(30)).min(1).max(3).optional(),
};

export const toolInputs = { ...sharedToolInputs, transfer_from_link: transferFromLinkInput };

export type ToolInput<N extends ToolName> =
  N extends "transfer_from_link" ? z.infer<z.ZodObject<typeof transferFromLinkInput>> : SharedToolInput<N>;
