/** How many pages besides the home one audit opens. */
export const MAX_INNER_PAGES = 6;

const FILE = /\.[a-z0-9]{2,5}$/i;

/** The path of a link when it is a page of this site, without its query or fragment. */
export function pagePath(origin: string, from: string, href: string): string | undefined {
  let target: URL;
  try {
    target = new URL(href, new URL(from, origin));
  } catch {
    return undefined;
  }
  if (target.origin !== origin) return undefined;
  const path = target.pathname.replace(/\/index\.html$/, "/").replace(/(.)\/$/, "$1");
  return FILE.test(path) && !path.endsWith(".html") ? undefined : path;
}

/** Pages built from one template share a family: `/proyectos/casa-a` and `/proyectos/casa-b` are `/proyectos/*`. */
export function pageFamily(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.length < 2 ? path : `/${parts.slice(0, -1).join("/")}/*`;
}

/**
 * The next pages worth opening among the links a page has: one per family not seen yet, in the order
 * the page lists them, so a menu's sections come before what the footer repeats.
 */
export function nextPages(paths: readonly string[], seen: ReadonlySet<string>, room: number): string[] {
  const families = new Set(seen);
  const picked: string[] = [];
  for (const path of paths) {
    const family = pageFamily(path);
    if (picked.length >= room || families.has(family) || families.has(path)) continue;
    families.add(family);
    families.add(path);
    picked.push(path);
  }
  return picked;
}
