import type { Page } from "playwright-core";
import { openBrowser, type OpenBrowser } from "./launch.js";
import { LOGIN_PATH, type LoginEvent, type LoginRequest, type LoginStore } from "./login-store.js";

const FRAME_MS = 700;
const IDLE_LIMIT_MS = 20 * 60_000;
const MAX_FAILURES = 3;
const PENDING_LIMIT_MS = 6 * 60 * 60_000;

export interface LoginHostDeps {
  store: LoginStore;
  executablePath?: string;
  now?: () => Date;
  /** Tells the owner a site needs him; returns once it is recorded. */
  notify(request: LoginRequest, path: string): void;
  log: { warn(data: object, message: string): void };
  launch?: typeof openBrowser;
}

interface Live {
  browser: OpenBrowser;
  page: Page;
  offset: number;
  lastActivity: number;
}

/**
 * Runs in the agent runner, which has Chrome: when the owner opens a login request, it shows him the page by
 * saving a picture every moment, does what he taps or types, and keeps the session it ends with for every later search.
 */
export class LoginHost {
  private readonly live = new Map<string, Live>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private readonly failures = new Map<string, number>();

  constructor(private readonly deps: LoginHostDeps) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), FRAME_MS);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await Promise.all([...this.live.keys()].map((id) => this.finish(id, "cancelled")));
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = (this.deps.now ?? (() => new Date()))();
      for (const request of this.deps.store.list()) await this.handle(request, now);
    } finally {
      this.busy = false;
    }
  }

  private async handle(request: LoginRequest, now: Date): Promise<void> {
    try {
      if (!request.notified) this.announce(request);
      if (request.status === "pending" && now.getTime() - Date.parse(request.createdAt) > PENDING_LIMIT_MS) this.deps.store.update(request.id, { status: "expired" });
      else if (request.status === "open") await this.serve(request, now);
      else if (this.live.has(request.id)) await this.finish(request.id, request.status === "done" ? "done" : "cancelled");
    } catch (error) {
      const count = (this.failures.get(request.id) ?? 0) + 1;
      this.failures.set(request.id, count);
      this.deps.log.warn({ error: error instanceof Error ? error.message : String(error), attempt: count }, "login request failed");
      if (count >= MAX_FAILURES) {
        this.failures.delete(request.id);
        await this.finish(request.id, "cancelled").catch(() => undefined);
      }
    }
  }

  private announce(request: LoginRequest): void {
    this.deps.notify(request, LOGIN_PATH(request.id));
    this.deps.store.update(request.id, { notified: true });
  }

  private async serve(request: LoginRequest, now: Date): Promise<void> {
    const { store } = this.deps;
    let session = this.live.get(request.id);
    if (!session) {
      const browser = await (this.deps.launch ?? openBrowser)({ statePath: store.statePath, ...(this.deps.executablePath ? { executablePath: this.deps.executablePath } : {}) });
      const page = await browser.context.newPage();
      await page.goto(request.url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
      session = { browser, page, offset: 0, lastActivity: now.getTime() };
      this.live.set(request.id, session);
    }
    const { events, offset } = store.readEvents(request.id, session.offset);
    session.offset = offset;
    for (const event of events) {
      session.lastActivity = now.getTime();
      if (event.type === "done") return this.finish(request.id, "done");
      if (event.type === "cancel") return this.finish(request.id, "cancelled");
      await this.apply(session.page, event).catch(() => undefined);
    }
    if (now.getTime() - session.lastActivity > IDLE_LIMIT_MS) return this.finish(request.id, "expired");
    const frame = await session.page.screenshot({ type: "jpeg", quality: 55 }).catch(() => undefined);
    if (frame) store.writeFrame(request.id, frame);
  }

  private async apply(page: Page, event: LoginEvent): Promise<void> {
    const size = page.viewportSize() ?? { width: 1280, height: 900 };
    if (event.type === "click") await page.mouse.click(event.x * size.width, event.y * size.height);
    else if (event.type === "text") await page.keyboard.insertText(event.text);
    else if (event.type === "key") await page.keyboard.press(event.key);
    else if (event.type === "scroll") await page.mouse.wheel(0, event.dy);
    else if (event.type === "goto") await page.goto(event.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  }

  private async finish(id: string, status: "done" | "cancelled" | "expired"): Promise<void> {
    const session = this.live.get(id);
    this.live.delete(id);
    this.deps.store.update(id, { status });
    if (!session) return;
    await session.browser.close();
  }
}
