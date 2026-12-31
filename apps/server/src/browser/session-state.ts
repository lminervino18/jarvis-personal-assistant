import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BrowserContextOptions } from "playwright-core";

type Saved = Exclude<NonNullable<BrowserContextOptions["storageState"]>, string>;
export type StorageState = Saved;
type Cookie = Saved["cookies"][number];
type Origin = Saved["origins"][number];

const alive = (cookie: Cookie, nowSeconds: number) => cookie.expires === undefined || cookie.expires <= 0 || cookie.expires > nowSeconds;

/** Joins what the browser holds now with what was saved: the newest value of each cookie and storage entry wins, nothing else is dropped. */
export function mergeStates(saved: StorageState, current: StorageState, now: Date): StorageState {
  const nowSeconds = now.getTime() / 1000;
  const cookies = new Map<string, Cookie>();
  for (const cookie of [...saved.cookies, ...current.cookies]) if (alive(cookie, nowSeconds)) cookies.set(`${cookie.domain}|${cookie.path}|${cookie.name}`, cookie);
  const origins = new Map<string, Origin>();
  for (const origin of [...saved.origins, ...current.origins]) {
    const known = origins.get(origin.origin);
    const items = new Map((known?.localStorage ?? []).map((item) => [item.name, item]));
    for (const item of origin.localStorage) items.set(item.name, item);
    origins.set(origin.origin, { ...origin, localStorage: [...items.values()] });
  }
  return { cookies: [...cookies.values()], origins: [...origins.values()] };
}

export function loadState(path: string): StorageState {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<StorageState>;
    return { cookies: Array.isArray(parsed.cookies) ? parsed.cookies : [], origins: Array.isArray(parsed.origins) ? parsed.origins : [] };
  } catch {
    return { cookies: [], origins: [] };
  }
}

export function saveState(path: string, current: StorageState, now: Date): void {
  const merged = mergeStates(loadState(path), current, now);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(merged), { mode: 0o600 });
  renameSync(temporary, path);
}
