import { z } from "zod";

/**
 * The places a Construir session may ask the owner to put a secret. The agent only names the slot
 * (plus any non-secret target metadata); the secret value goes straight from the owner's screen to
 * the server and never into the conversation, the database or a log.
 */
export const SECRET_SLOTS = ["azure-token", "vercel-token", "vultr-key", "cloudflare-token"] as const;
export const SecretSlot = z.enum(SECRET_SLOTS);
export type SecretSlot = z.infer<typeof SecretSlot>;

export const SecretMeta = z.object({
  organization: z.string().trim().min(1).max(80).optional(),
  project: z.string().trim().min(1).max(80).optional(),
  buildPipeline: z.number().int().positive().optional(),
  signPipeline: z.number().int().positive().optional(),
  accountId: z.string().trim().min(1).max(80).optional(),
});
export type SecretMeta = z.infer<typeof SecretMeta>;

export const SecretInput = z.object({
  destino: SecretSlot.describe("Dónde va el secreto en el servidor: azure-token, vercel-token, vultr-key o cloudflare-token"),
  motivo: z.string().min(1).max(400).describe("Qué token o clave necesitás y de dónde sacarla, corto y en palabras para Lorenzo"),
  organizacion: z.string().trim().min(1).max(80).optional().describe("Para azure-token si todavía no está conectado: organización de Azure DevOps"),
  proyecto: z.string().trim().min(1).max(80).optional().describe("Para azure-token si todavía no está conectado: proyecto de Azure DevOps"),
  buildPipeline: z.number().int().positive().optional().describe("Para azure-token si todavía no está conectado: número del pipeline jarvis-ios-build"),
  signPipeline: z.number().int().positive().optional().describe("Para azure-token si todavía no está conectado: número del pipeline jarvis-ios-sign"),
  cuenta: z.string().trim().min(1).max(80).optional().describe("Para cloudflare-token si todavía no está conectado: Account ID de Cloudflare"),
});
export type SecretInput = z.infer<typeof SecretInput>;

export function secretMetaFromInput(input: SecretInput): SecretMeta | undefined {
  const meta: SecretMeta = {
    ...(input.organizacion ? { organization: input.organizacion } : {}),
    ...(input.proyecto ? { project: input.proyecto } : {}),
    ...(input.buildPipeline !== undefined ? { buildPipeline: input.buildPipeline } : {}),
    ...(input.signPipeline !== undefined ? { signPipeline: input.signPipeline } : {}),
    ...(input.cuenta ? { accountId: input.cuenta } : {}),
  };
  return Object.keys(meta).length > 0 ? meta : undefined;
}

export const SECRET_MARK = "@secret:";

export const SECRET_ASKED =
  "Lorenzo ya ve el pedido con un campo para pegar el valor. Terminá el turno ya, sin repetirlo: el valor no te llega nunca; cuando lo cargue te llega un aviso de que quedó guardado.";
export const SECRET_DESCRIPTION =
  "Le pide a Lorenzo un secreto (token o clave) con un campo seguro en el chat, sin que pase por la conversación ni tenga que abrir Configuración. Destinos: azure-token (Azure DevOps para iPhone; si todavía no está conectado pasá organizacion, proyecto, buildPipeline y signPipeline), vercel-token (Vercel), vultr-key (Vultr) y cloudflare-token (Cloudflare R2; si no está conectado pasá cuenta con el Account ID). El valor va cifrado directo al servidor y vos nunca lo ves. Después de llamarla terminá el turno: cuando lo cargue te llega un aviso.";
