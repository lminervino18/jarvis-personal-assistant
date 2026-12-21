import interBold from "@fontsource/inter/files/inter-latin-700-normal.woff2";
import interRegular from "@fontsource/inter/files/inter-latin-400-normal.woff2";
import interMedium from "@fontsource/inter/files/inter-latin-500-normal.woff2";
import montserrat500 from "@fontsource/montserrat/files/montserrat-latin-500-normal.woff2";
import montserrat700 from "@fontsource/montserrat/files/montserrat-latin-700-normal.woff2";
import montserrat800 from "@fontsource/montserrat/files/montserrat-latin-800-normal.woff2";
import montserrat900 from "@fontsource/montserrat/files/montserrat-latin-900-normal.woff2";
import grotesk300 from "@fontsource/space-grotesk/files/space-grotesk-latin-300-normal.woff2";
import grotesk500 from "@fontsource/space-grotesk/files/space-grotesk-latin-500-normal.woff2";
import grotesk700 from "@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff2";
import { loadFont } from "@remotion/fonts";

let loaded: Promise<unknown> | undefined;

/** The three families a brand can choose from, bundled so a render needs no network. */
export function loadStudioFonts(): Promise<unknown> {
  loaded ??= Promise.all([
    loadFont({ family: "Space Grotesk", url: grotesk300, weight: "300" }),
    loadFont({ family: "Space Grotesk", url: grotesk500, weight: "500" }),
    loadFont({ family: "Space Grotesk", url: grotesk700, weight: "700" }),
    loadFont({ family: "Inter", url: interRegular, weight: "400" }),
    loadFont({ family: "Inter", url: interMedium, weight: "500" }),
    loadFont({ family: "Inter", url: interBold, weight: "700" }),
    loadFont({ family: "Montserrat", url: montserrat500, weight: "500" }),
    loadFont({ family: "Montserrat", url: montserrat700, weight: "700" }),
    loadFont({ family: "Montserrat", url: montserrat800, weight: "800" }),
    loadFont({ family: "Montserrat", url: montserrat900, weight: "900" }),
  ]);
  return loaded;
}
