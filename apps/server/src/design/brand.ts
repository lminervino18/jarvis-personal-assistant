export interface DesignBrand {
  background?: string;
  ink?: string;
  accent?: string;
  support?: string;
  extra?: string[];
  displayFont?: string;
  bodyFont?: string;
}

export const NEUTRAL_HEX = new Set(["#FFFFFF", "#000000"]);

export const DEFAULT_COLORS = { background: "#FFFFFF", ink: "#1A1A1A", accent: "#2F5D8A", support: "#E9EDF2" } as const;

export const DEFAULT_FONTS = { display: "Inter", body: "Inter" } as const;

const upper = (value: string): string => value.toUpperCase();

/** The colors a piece is allowed to use, or undefined when the request brought no palette (anything goes). */
export function brandPalette(brand: DesignBrand | undefined): Set<string> | undefined {
  if (!brand) return undefined;
  const colors = [brand.background, brand.ink, brand.accent, brand.support, ...(brand.extra ?? [])].filter((value): value is string => Boolean(value));
  return colors.length > 0 ? new Set(colors.map(upper)) : undefined;
}

export function brandFonts(brand: DesignBrand | undefined): Set<string> | undefined {
  if (!brand) return undefined;
  const fonts = [brand.displayFont, brand.bodyFont].filter((value): value is string => Boolean(value));
  return fonts.length > 0 ? new Set(fonts.map((font) => font.toLowerCase())) : undefined;
}

export function resolvedColors(brand: DesignBrand | undefined): Record<keyof typeof DEFAULT_COLORS, string> {
  return {
    background: brand?.background ?? DEFAULT_COLORS.background,
    ink: brand?.ink ?? DEFAULT_COLORS.ink,
    accent: brand?.accent ?? DEFAULT_COLORS.accent,
    support: brand?.support ?? DEFAULT_COLORS.support,
  };
}

export function resolvedFonts(brand: DesignBrand | undefined): { display: string; body: string } {
  return { display: brand?.displayFont ?? DEFAULT_FONTS.display, body: brand?.bodyFont ?? DEFAULT_FONTS.body };
}
