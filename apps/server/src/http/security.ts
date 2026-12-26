import type { FastifyReply, FastifyRequest } from "fastify";

export interface SecurityOptions {
  publicOrigin: string;
  /** Extra origins accepted in development (e.g. the Vite dev server). */
  devOrigins: string[];
}

export function allowedOrigins(options: SecurityOptions): Set<string> {
  return new Set([options.publicOrigin, ...options.devOrigins]);
}

/** Browsers always send Origin on WebSocket upgrades and cross-site POSTs; require an exact match. */
export function isAllowedOrigin(request: FastifyRequest, origins: ReadonlySet<string>): boolean {
  const origin = request.headers.origin;
  return typeof origin === "string" && origins.has(origin);
}

/** `pagesOrigin` is the public domain whose pages and apps Creaciones previews in frames. */
export function contentSecurityPolicy(publicOrigin: string, pagesOrigin?: string): string {
  const wsOrigin = publicOrigin.replace(/^http/, "ws");
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' https://www.youtube.com https://s.ytimg.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://i.ytimg.com https://tile.openstreetmap.org https://http2.mlstatic.com",
    "media-src 'self' blob:",
    `connect-src 'self' ${wsOrigin}`,
    `frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com${pagesOrigin ? ` ${pagesOrigin}` : ""}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The app may use the microphone and, only when the owner asks for something near him, where the browser is. */
export const PERMISSIONS_POLICY = "microphone=(self), camera=(), geolocation=(self), payment=()";

export function applySecurityHeaders(reply: FastifyReply, publicOrigin: string, pagesOrigin?: string): void {
  if (!reply.hasHeader("Content-Security-Policy")) reply.header("Content-Security-Policy", contentSecurityPolicy(publicOrigin, pagesOrigin));
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("Cross-Origin-Opener-Policy", "same-origin");
  reply.header("Permissions-Policy", PERMISSIONS_POLICY);
  if (publicOrigin.startsWith("https://")) {
    reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}
