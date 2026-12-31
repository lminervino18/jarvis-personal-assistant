import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { StudioBrand } from "@jarvis/contracts";
import type { AttachmentStore } from "../attachments/attachment-store.js";

export const OVANTE_LOGO_NAME = "brand-ovante-logo.png";
export const OVANTE_LOGO_FILE = "ovante-logo-id";

/** The studio's mark, a single ribbon that rises, falls and rises again; drawn exactly as the owners approved it. */
export const OVANTE_LOGO_PATH = "M0 0L29 0L57.5 60.85L86 0L115 0L158 100L129 100L100.5 39.15L72 100L43 100Z";

export function ovanteLogoSvg(fill: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-40 -40 238 180" width="1190" height="900"><path d="${OVANTE_LOGO_PATH}" fill="${fill}"/></svg>`;
}

/** Ovante's official branding, the one every video ordered from its workspace carries, with the logo already uploaded. */
export function ovanteBrand(logoAttachmentId: string | undefined): StudioBrand {
  return {
    name: "Ovante",
    ...(logoAttachmentId ? { logoAttachmentId } : {}),
    palette: { bg: "#8C6A4F", ink: "#EFE7DB", paper: "#EFE7DB", accent: "#C98A2B", accent2: "#6B2A3A" },
    fonts: { display: "Fraunces", body: "Inter" },
    tone: "Cálido, directo y cercano, con voseo rioplatense; frases cortas y habladas, sin jerga corporativa ni «transformación digital». Superficies lisas y mucho aire, sin patrones, robots, cerebros ni circuitos.",
    facts: [
      "Ovante es un estudio que hace webs, apps, sistemas y automatizaciones a medida.",
      "Cuenta de Instagram: @ovante.digital.",
      "Paleta oficial: café #8C6A4F, crema #EFE7DB, carbón #2B2B2B, espresso #5A4030 para texto chico, arena #D9C9B4, laurel dorado #C98A2B solo como chispa (máximo 5 %), bordó #6B2A3A para detalles.",
      "Títulos en Fraunces y textos en Inter.",
      `El logo es una cinta de una sola pieza que sube, baja y vuelve a subir (la «Va»); va en crema sobre café, centrada y con margen. ${logoAttachmentId ? "Está cargado como imagen del perfil de marca: usala tal cual, sin redibujarla ni agregarle texto." : "No hay archivo del logo: armalo con una capa de trazo (path) con la forma M0 0L29 0L57.5 60.85L86 0L115 0L158 100L129 100L100.5 39.15L72 100L43 100Z en una caja de 158×100, sin texto ni bordes."}`,
      "No hay precios, plazos ni clientes confirmados: no los menciones.",
      "Para contar lo que hace, Ovante muestra situaciones de negocios verosímiles de su rubro (una pizzería, un club de pádel, una gomería, un estudio contable) y lo que cambia para ellos; nunca se usa a sí misma como ejemplo de cliente ni repite su nombre en cada escena: aparece en el cierre.",
    ],
    examples: [],
  };
}

/** The brand with the logo the server saved at start, or without it when that file is gone. */
export function readOvanteBrand(studioDir: string, attachments: AttachmentStore): StudioBrand {
  const file = join(studioDir, OVANTE_LOGO_FILE);
  const id = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  return ovanteBrand(id && attachments.get(id) ? id : undefined);
}
