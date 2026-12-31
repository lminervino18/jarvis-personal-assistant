import { existsSync } from "node:fs";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { loadState, saveState } from "./session-state.js";

const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36";
const HIDE_AUTOMATION = "Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); window.chrome = window.chrome || { runtime: {} };";

export interface OpenBrowser {
  browser: Browser;
  context: BrowserContext;
  /** Writes the cookies and storage of this browser into the shared file, next to what other browsers saved. */
  save(): Promise<void>;
  close(): Promise<void>;
}

export interface LaunchOptions {
  statePath: string;
  executablePath?: string;
  proxy?: string;
  now?: () => Date;
}

/** One headless Chrome that starts with the owner's saved sessions and gives them back when it closes. */
export async function openBrowser(options: LaunchOptions): Promise<OpenBrowser> {
  const now = options.now ?? (() => new Date());
  const browser = await chromium.launch({
    executablePath: options.executablePath ?? process.env.BROWSER_EXECUTABLE ?? ["/usr/bin/chromium", "/usr/local/bin/chromium"].find((path) => existsSync(path)),
    headless: true,
    ignoreDefaultArgs: ["--enable-automation"],
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-blink-features=AutomationControlled", "--lang=es-AR"],
    ...(options.proxy ? { proxy: { server: options.proxy } } : {}),
  });
  const context = await browser.newContext({
    storageState: loadState(options.statePath),
    userAgent: USER_AGENT,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 1280, height: 900 },
    ignoreHTTPSErrors: true,
  });
  await context.addInitScript(HIDE_AUTOMATION);
  const save = async () => saveState(options.statePath, await context.storageState(), now());
  return {
    browser,
    context,
    save,
    close: async () => {
      await save().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}

export function proxyFromEnvironment(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || undefined;
}
