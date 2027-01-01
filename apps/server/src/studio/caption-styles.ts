import type { CaptionStyle } from "@jarvis/contracts";

/** The caption styles, with when each one is right; whoever plans or corrects a video chooses from here. */
export const CAPTION_STYLES: Record<CaptionStyle, { name: string; use: string }> = {
  bold: { name: "publicitario", use: "pesados, la palabra que suena se pinta con el acento; anuncios y promociones" },
  word: { name: "palabra por palabra", use: "cada palabra aparece cuando se dice; reels rápidos y enérgicos" },
  accent: { name: "énfasis selectivo", use: "quietos, con la palabra que importa en acento y subrayada; un beneficio o un dato fuerte" },
  karaoke: { name: "educativo", use: "se ve la frase entera y se enciende a medida que se dice; explicativos y pasos" },
  clean: { name: "conversacional", use: "sobre una placa del color de la marca; alguien que cuenta algo, o fondos cargados" },
  editorial: { name: "editorial", use: "finos y quietos, con la tipografía de texto; marcas sobrias y diseño" },
  premium: { name: "premium", use: "livianos, espaciados, con la tipografía de títulos; lujo, inmobiliarias, hotelería" },
  cine: { name: "cinematográfico", use: "chicos, blancos y discretos, como en una película; historias y testimonios" },
};

export const describeCaptionStyles = (): string => Object.entries(CAPTION_STYLES).map(([id, { name, use }]) => `${id} (${name}: ${use})`).join("; ");
