import { lookup as dnsLookup } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { brotliDecompress, constants, gunzip, inflate } from "node:zlib";
import { promisify } from "node:util";

const gunzipAsync = promisify(gunzip);
const inflateAsync = promisify(inflate);
const brotliAsync = promisify(brotliDecompress);

export type FetchFailure = "invalid_url" | "private_address" | "offline" | "timeout" | "too_big" | "too_many_redirects" | "failed";

/** A fetch that could not even reach a response. Never carries the page or raw network errors. */
export class FetchError extends Error {
  constructor(readonly reason: FetchFailure) {
    super(reason);
  }
}

export interface FetchedPage {
  url: string;
  status: number;
  contentType: string;
  headers: Record<string, string>;
  body: Buffer;
  truncated: boolean;
}

export interface SafeFetchOptions {
  timeoutMs: number;
  maxBytes: number;
  accept?: string;
  /** The name given to a service made for programs; pages get a browser one. */
  agent?: string;
  maxRedirects?: number;
  /** Resolves a host to the addresses it may connect to; replaceable in tests. */
  resolve?: (host: string) => Promise<string[]>;
  /** Keeps the bytes read so far instead of failing when the body is bigger than `maxBytes`. */
  allowTruncated?: boolean;
}

const BROWSER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const DEFAULT_REDIRECTS = 5;
const WEB_PORTS = new Set(["", "80", "443"]);

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["2001::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv6");

/** True for loopback, private, link-local, multicast and documentation addresses, including IPv4 hidden in IPv6. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 6) {
    const mapped = address.toLowerCase().match(/^(?:::ffff:|::)(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped?.[1]) return isPrivateAddress(mapped[1]);
    const hex = address.toLowerCase().match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex?.[1] && hex[2]) {
      const high = Number.parseInt(hex[1], 16);
      const low = Number.parseInt(hex[2], 16);
      return isPrivateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    return PRIVATE.check(address, "ipv6");
  }
  return PRIVATE.check(address, "ipv4");
}

function resolveAll(host: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    dnsLookup(host, { all: true, verbatim: true }, (error, addresses) => (error ? reject(error) : resolve(addresses.map((entry) => entry.address))));
  });
}

/** A public http(s) address without credentials or odd ports; undefined for anything else. */
export function parsePublicUrl(input: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  if (url.username || url.password || !WEB_PORTS.has(url.port)) return undefined;
  const host = url.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || (!host.includes(".") && isIP(host.replace(/^\[|\]$/g, "")) === 0)) return undefined;
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0 && isPrivateAddress(bare)) return undefined;
  return url;
}

/** The address the connection goes to, chosen once so a changing DNS answer cannot swap it for a private one. */
async function publicAddress(host: string, resolve: (host: string) => Promise<string[]>): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0) {
    if (isPrivateAddress(bare)) throw new FetchError("private_address");
    return bare;
  }
  let addresses: string[];
  try {
    addresses = await resolve(bare);
  } catch {
    throw new FetchError("offline");
  }
  if (addresses.length === 0) throw new FetchError("offline");
  if (addresses.some(isPrivateAddress)) throw new FetchError("private_address");
  return addresses[0] as string;
}

/** Undoes each content encoding, last applied first. A body cut short by the size cap still yields what was received. */
export async function decode(body: Buffer, header: string, limit: number): Promise<Buffer> {
  let data = body;
  const encodings = header.split(",").map((part) => part.trim()).filter((part) => part && part !== "identity").reverse();
  for (const encoding of encodings) {
    try {
      if (encoding === "gzip" || encoding === "x-gzip") data = await gunzipAsync(data, { maxOutputLength: limit, finishFlush: constants.Z_SYNC_FLUSH });
      else if (encoding === "deflate") data = await inflateAsync(data, { maxOutputLength: limit, finishFlush: constants.Z_SYNC_FLUSH });
      else if (encoding === "br") data = await brotliAsync(data, { maxOutputLength: limit, finishFlush: constants.BROTLI_OPERATION_FLUSH });
      else throw new FetchError("failed");
    } catch (error) {
      if (error instanceof FetchError) throw error;
      throw new FetchError((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "too_big" : "failed");
    }
  }
  return data;
}

function flatten(headers: IncomingMessage["headers"]): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) if (value !== undefined) flat[name] = Array.isArray(value) ? value.join(", ") : value;
  return flat;
}

function once(url: URL, address: string, options: SafeFetchOptions, signal: AbortSignal): Promise<{ response: IncomingMessage; body: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === "https:";
    const send = secure ? httpsRequest : httpRequest;
    const request = send(
      {
        host: address,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "GET",
        servername: isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0 ? url.hostname : undefined,
        headers: {
          host: url.host,
          "user-agent": options.agent ?? BROWSER_AGENT,
          accept: options.accept ?? "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-language": "es-AR,es;q=0.9,en;q=0.8",
          "accept-encoding": "gzip, deflate, br",
        },
        signal,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > options.maxBytes) {
            if (!options.allowTruncated) {
              request.destroy();
              return reject(new FetchError("too_big"));
            }
            truncated = true;
            chunks.push(chunk.subarray(0, Math.max(0, chunk.length - (size - options.maxBytes))));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("close", () => (response.complete || truncated ? resolve({ response, body: Buffer.concat(chunks), truncated }) : reject(new FetchError("failed"))));
        response.on("error", () => (truncated ? resolve({ response, body: Buffer.concat(chunks), truncated }) : reject(new FetchError("failed"))));
      },
    );
    request.on("error", (error) => reject(signal.aborted ? new FetchError("timeout") : error instanceof FetchError ? error : new FetchError("offline")));
    request.end();
  });
}

/**
 * Fetches a public page. Every hop (redirects included) is checked: only http(s) on the usual ports,
 * only addresses that are not private or internal, and the connection goes to the address that was checked.
 */
export async function safeFetch(input: string, options: SafeFetchOptions): Promise<FetchedPage> {
  const resolve = options.resolve ?? resolveAll;
  const signal = AbortSignal.timeout(options.timeoutMs);
  let url = parsePublicUrl(input);
  if (!url) throw new FetchError("invalid_url");
  for (let hop = 0; hop <= (options.maxRedirects ?? DEFAULT_REDIRECTS); hop++) {
    const address = await publicAddress(url.hostname, resolve);
    const { response, body, truncated } = await once(url, address, options, signal);
    const status = response.statusCode ?? 0;
    const location = response.headers.location;
    if (status >= 300 && status < 400 && location) {
      let target: string;
      try {
        target = new URL(location, url).toString();
      } catch {
        throw new FetchError("failed");
      }
      const next = parsePublicUrl(target);
      if (!next) throw new FetchError("private_address");
      url = next;
      continue;
    }
    const encoding = String(response.headers["content-encoding"] ?? "").toLowerCase();
    return {
      url: url.toString(),
      status,
      contentType: String(response.headers["content-type"] ?? "").toLowerCase(),
      headers: flatten(response.headers),
      body: await decode(body, encoding, options.maxBytes * 4),
      truncated,
    };
  }
  throw new FetchError("too_many_redirects");
}
