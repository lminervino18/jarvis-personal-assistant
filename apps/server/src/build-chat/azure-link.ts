import { z } from "zod";
import type { TokenCipher } from "../crypto/token-cipher.js";
import { SpendSecret } from "../spend/vultr.js";
import { AzureError, AzurePipelines, AzureSettingsInput, azureSettings, type AzureSettings } from "./azure-pipelines.js";

export type AzureConnect = "ok" | "invalid_key" | "unavailable" | "not_configured";

export interface AzureSummary {
  linked: boolean;
  source?: "server" | "app";
  organization?: string;
  project?: string;
}

/**
 * The Azure DevOps connection: the server's environment wins, otherwise what the owner pasted in Configuración,
 * kept encrypted in a file only the server reads. The token never goes back to a client.
 */
export class AzureLink {
  private cached: { key: string; client: AzurePipelines } | undefined;

  constructor(
    private readonly secret: SpendSecret | undefined,
    private readonly env: Record<string, string | undefined>,
    private readonly request: typeof fetch = fetch,
  ) {}

  static create(path: string, cipher: TokenCipher | undefined, env: Record<string, string | undefined>): AzureLink {
    return new AzureLink(cipher ? new SpendSecret(path, cipher, "azure:devops") : undefined, env);
  }

  private stored(): AzureSettings | undefined {
    const raw = this.secret?.get();
    if (!raw) return undefined;
    try {
      return AzureSettingsInput.parse(JSON.parse(raw));
    } catch {
      return undefined;
    }
  }

  settings(): AzureSettings | undefined {
    return azureSettings(this.env) ?? this.stored();
  }

  client = (): AzurePipelines | undefined => {
    const settings = this.settings();
    if (!settings) return undefined;
    const key = JSON.stringify(settings);
    if (this.cached?.key !== key) this.cached = { key, client: new AzurePipelines(settings, this.request) };
    return this.cached.client;
  };

  summary(): AzureSummary {
    const settings = this.settings();
    if (!settings) return { linked: false };
    return { linked: true, source: azureSettings(this.env) ? "server" : "app", organization: settings.organization, project: settings.project };
  }

  async connect(input: unknown): Promise<AzureConnect> {
    if (!this.secret) return "not_configured";
    const parsed = AzureSettingsInput.safeParse(input);
    if (!parsed.success) return "invalid_key";
    const settings = parsed.data;
    const candidate = new AzurePipelines(settings, this.request);
    try {
      await candidate.builds(settings.buildPipeline, "&$top=1");
      await candidate.builds(settings.signPipeline, "&$top=1");
    } catch (error) {
      return error instanceof AzureError && [401, 403, 404].includes(error.status) ? "invalid_key" : "unavailable";
    }
    this.secret.set(JSON.stringify(settings));
    return "ok";
  }

  /** Replaces only the token of a connection already known, after Azure accepts it. */
  async setToken(token: string): Promise<AzureConnect> {
    const current = this.stored() ?? azureSettings(this.env);
    if (!current) return "not_configured";
    return this.connect({ ...current, pat: token });
  }

  disconnect(): void {
    this.secret?.clear();
  }
}

export const AzureConnectBody = z.object({
  organization: z.string().trim(),
  project: z.string().trim(),
  token: z.string().trim(),
  buildPipeline: z.coerce.number(),
  signPipeline: z.coerce.number(),
});
