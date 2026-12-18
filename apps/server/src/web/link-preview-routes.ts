import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { LinkPreviews } from "./link-preview.js";
import { parsePublicUrl } from "./safe-fetch.js";

const PreviewQuery = z.object({ url: z.string().min(1).max(2048) });
const ImageParams = z.object({ id: z.string().regex(/^[\w-]{16,64}$/) });

/**
 * Owner-only previews of the links JARVIS writes in the chat. A link whose page gives nothing reliable
 * answers 204, so the chat keeps the plain link. Pictures come through here, never from other sites.
 */
export function registerLinkPreviewRoutes(app: FastifyInstance, { requireOwner }: RouteHelpers, previews: LinkPreviews): void {
  app.get("/api/link-preview", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const query = PreviewQuery.safeParse(request.query);
    if (!query.success || !parsePublicUrl(query.data.url)) return reply.code(400).send({ error: "invalid_url" });
    const preview = await previews.preview(query.data.url);
    reply.header("Cache-Control", "private, max-age=3600");
    return preview ?? reply.code(204).send();
  });

  app.get("/api/link-preview/image/:id", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = ImageParams.safeParse(request.params);
    const image = params.success ? await previews.image(params.data.id) : undefined;
    if (!image) return reply.code(404).send({ error: "not_found" });
    return reply.type(image.type).header("Cache-Control", "private, max-age=86400").send(image.body);
  });
}
