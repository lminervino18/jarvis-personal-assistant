import { z } from "zod";

/** Where the server serves the copy of a preview's picture, so the app never loads images from other sites. */
export const LINK_PREVIEW_IMAGE_PATH = "/api/link-preview/image/";

/**
 * What a link's page declares about itself, read by the server and never filled in by a model:
 * `site` is the host the link ends up on, `image` the server's copy of the page's own picture.
 */
export const LinkPreview = z.object({
  url: z.url().max(2048),
  site: z.string().min(1).max(253),
  title: z.string().min(1).max(200),
  description: z.string().max(300).optional(),
  siteName: z.string().max(100).optional(),
  image: z
    .string()
    .max(200)
    .regex(new RegExp(`^${LINK_PREVIEW_IMAGE_PATH}[\\w-]+$`))
    .optional(),
});
export type LinkPreview = z.infer<typeof LinkPreview>;
