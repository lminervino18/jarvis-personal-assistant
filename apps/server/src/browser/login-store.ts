import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";

export const LOGIN_STATUSES = ["pending", "open", "done", "cancelled", "expired"] as const;
export type LoginStatus = (typeof LOGIN_STATUSES)[number];

export const LoginRequest = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/),
  taskId: z.string().max(80).optional(),
  site: z.string().min(1).max(120),
  url: z.url().max(1000),
  reason: z.string().max(400),
  createdAt: z.string(),
  status: z.enum(LOGIN_STATUSES),
  notified: z.boolean(),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

/** What the owner does in the remote browser: positions are fractions of the picture, so any screen size works. */
export const LoginEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("click"), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  z.object({ type: z.literal("text"), text: z.string().max(500) }),
  z.object({ type: z.literal("key"), key: z.enum(["Enter", "Tab", "Backspace", "Escape", "ArrowDown", "ArrowUp"]) }),
  z.object({ type: z.literal("scroll"), dy: z.number().min(-3000).max(3000) }),
  z.object({ type: z.literal("goto"), url: z.url().max(1000) }),
  z.object({ type: z.literal("done") }),
  z.object({ type: z.literal("cancel") }),
]);
export type LoginEvent = z.infer<typeof LoginEvent>;

export const LOGIN_PATH = (id: string) => `/login-remoto/${id}`;

/**
 * The login requests of the shared browser, kept as files in the work folder: the agents' commands, the runner
 * (which owns the remote browser) and the server (which shows it to the owner) are different containers that only share that folder.
 */
export class LoginStore {
  constructor(readonly dir: string) {}

  get statePath(): string {
    return join(this.dir, "state.json");
  }

  private folder(id: string): string {
    return join(this.dir, "logins", id);
  }

  create(input: { site: string; url: string; reason: string; taskId?: string }, now: Date): LoginRequest {
    const request: LoginRequest = LoginRequest.parse({
      id: randomBytes(12).toString("hex"),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      site: input.site,
      url: input.url,
      reason: input.reason,
      createdAt: now.toISOString(),
      status: "pending",
      notified: false,
    });
    mkdirSync(this.folder(request.id), { recursive: true });
    this.write(request);
    return request;
  }

  get(id: string): LoginRequest | undefined {
    if (!/^[a-f0-9]{24}$/.test(id)) return undefined;
    try {
      const parsed = LoginRequest.safeParse(JSON.parse(readFileSync(join(this.folder(id), "request.json"), "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  list(): LoginRequest[] {
    const root = join(this.dir, "logins");
    if (!existsSync(root)) return [];
    return readdirSync(root)
      .map((id) => this.get(id))
      .filter((request): request is LoginRequest => request !== undefined);
  }

  update(id: string, patch: Partial<Pick<LoginRequest, "status" | "notified">>): LoginRequest | undefined {
    const current = this.get(id);
    if (!current) return undefined;
    const next = { ...current, ...patch };
    this.write(next);
    return next;
  }

  private write(request: LoginRequest): void {
    const target = join(this.folder(request.id), "request.json");
    const temporary = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temporary, JSON.stringify(request));
    renameSync(temporary, target);
  }

  writeFrame(id: string, jpeg: Buffer): void {
    const target = join(this.folder(id), "frame.jpg");
    const temporary = `${target}.${process.pid}.tmp`;
    writeFileSync(temporary, jpeg);
    renameSync(temporary, target);
  }

  frame(id: string): Buffer | undefined {
    try {
      return readFileSync(join(this.folder(id), "frame.jpg"));
    } catch {
      return undefined;
    }
  }

  appendEvent(id: string, event: LoginEvent): void {
    appendFileSync(join(this.folder(id), "events.jsonl"), `${JSON.stringify(event)}\n`);
  }

  /** The events written after `offset` bytes, and the new offset. Only whole lines are read. */
  readEvents(id: string, offset: number): { events: LoginEvent[]; offset: number } {
    const path = join(this.folder(id), "events.jsonl");
    if (!existsSync(path) || statSync(path).size <= offset) return { events: [], offset };
    const text = readFileSync(path).subarray(offset).toString("utf8");
    const whole = text.slice(0, text.lastIndexOf("\n") + 1);
    const events = whole
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          const parsed = LoginEvent.safeParse(JSON.parse(line));
          return parsed.success ? [parsed.data] : [];
        } catch {
          return [];
        }
      });
    return { events, offset: offset + Buffer.byteLength(whole) };
  }
}
