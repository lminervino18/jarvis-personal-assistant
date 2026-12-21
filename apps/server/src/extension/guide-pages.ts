import type { PageStore } from "../pages/page-store.js";

const RETIRED_SLUGS = ["guia-extension-jarvis", "guia-grabador-de-reuniones"];
const RETIRED_BRIEF = "Guía paso a paso de instalación de las extensiones de Chrome";

/** The install guides live at `/extension/guia` and never expire; the copies once published as pages in Creaciones are taken down. */
export function retireGuidePages(pages: PageStore): void {
  for (const slug of RETIRED_SLUGS) {
    const page = pages.get(slug);
    if (page?.brief === RETIRED_BRIEF) pages.delete(page.id);
  }
}
