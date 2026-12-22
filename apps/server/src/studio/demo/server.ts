import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { DemoApp } from "@jarvis/contracts";
import { PADEL_ADMIN, PADEL_RESERVAS } from "./padel.js";
import { PIZZERIA_CLIENTE, PIZZERIA_PANEL } from "./pizzeria.js";

interface Order {
  id: number;
  customer: string;
  items: { name: string; qty: number; price: number }[];
  total: number;
  status: "new" | "oven" | "done";
}

interface Booking {
  id: number;
  court: number;
  hour: string;
  day: number;
  player: string;
  price: number;
}

const PAGES: Record<DemoApp, { path: string; html: string }> = {
  "pizzeria-cliente": { path: "/pizzeria/cliente", html: PIZZERIA_CLIENTE },
  "pizzeria-panel": { path: "/pizzeria/panel", html: PIZZERIA_PANEL },
  "padel-reservas": { path: "/padel/reservas", html: PADEL_RESERVAS },
  "padel-admin": { path: "/padel/admin", html: PADEL_ADMIN },
};

const SEED_BOOKINGS: Booking[] = [
  { id: 1001, court: 1, hour: "18:00", day: 0, player: "Lucía F.", price: 14000 },
  { id: 1002, court: 3, hour: "19:00", day: 0, player: "Equipo Los Pibes", price: 14000 },
  { id: 1003, court: 2, hour: "21:00", day: 0, player: "Santiago M.", price: 14000 },
  { id: 1004, court: 1, hour: "20:00", day: 1, player: "Camila V.", price: 14000 },
];

const text = (value: unknown, max: number): string => String(value ?? "").slice(0, max);

function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      if (body.length < 20_000) body += chunk.toString("utf8");
    });
    request.on("end", () => {
      try {
        const parsed: unknown = JSON.parse(body || "{}");
        resolve(parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {});
      } catch {
        resolve({});
      }
    });
  });
}

/** Two fictional businesses (a pizzeria and a padel club) with a customer app and an admin panel each, sharing live state, to record when there is no real product. Binds to loopback only. */
export class DemoApps {
  private server: Server | undefined;
  private orders: Order[] = [];
  private bookings: Booking[] = [...SEED_BOOKINGS];
  private orderSeq = 1024;
  private bookingSeq = 1004;

  async start(): Promise<string> {
    this.server = createServer((request, response) => void this.handle(request, response));
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  reset(): void {
    this.orders = [];
    this.bookings = [...SEED_BOOKINGS];
    this.orderSeq = 1024;
    this.bookingSeq = 1004;
  }

  pathOf(app: DemoApp): string {
    return PAGES[app].path;
  }

  private json(response: ServerResponse, value: unknown): void {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const page = Object.values(PAGES).find((item) => item.path === path);
    if (page && request.method === "GET") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page.html);
    if (path === "/pizzeria/api/orders") return this.json(response, this.orders);
    if (path === "/padel/api/state") return this.json(response, { bookings: this.bookings });
    if (request.method === "POST" && path === "/pizzeria/api/order") {
      const body = await readJson(request);
      const items = (Array.isArray(body.items) ? body.items : []).slice(0, 12).map((raw: Record<string, unknown>) => ({ name: text(raw.name, 40), qty: Math.min(20, Math.max(1, Number(raw.qty) || 1)), price: Math.min(100_000, Math.max(0, Number(raw.price) || 0)) }));
      const order: Order = { id: (this.orderSeq += 1), customer: text(body.customer, 30) || "Cliente", items, total: items.reduce((sum, item) => sum + item.qty * item.price, 0), status: "new" };
      this.orders.push(order);
      return this.json(response, order);
    }
    const update = /^\/pizzeria\/api\/order\/(\d+)$/.exec(path);
    if (request.method === "POST" && update) {
      const body = await readJson(request);
      const order = this.orders.find((item) => item.id === Number(update[1]));
      if (order && (body.status === "oven" || body.status === "done")) order.status = body.status;
      return this.json(response, order ?? {});
    }
    if (request.method === "POST" && path === "/padel/api/book") {
      const body = await readJson(request);
      const court = Number(body.court);
      const hour = text(body.hour, 5);
      const day = Number(body.day) || 0;
      if (this.bookings.some((item) => item.court === court && item.hour === hour && item.day === day)) return void response.writeHead(409).end("{}");
      const booking: Booking = { id: (this.bookingSeq += 1), court, hour, day, player: text(body.player, 24) || "Jugador", price: Math.min(100_000, Number(body.price) || 14000) };
      this.bookings.push(booking);
      return this.json(response, booking);
    }
    response.writeHead(404).end();
  }
}
