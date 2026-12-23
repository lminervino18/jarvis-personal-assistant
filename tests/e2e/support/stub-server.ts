import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface StubServer {
  url: string;
  requests: string[];
  stop(): Promise<void>;
}

type Handler = (request: IncomingMessage, response: ServerResponse, body: string) => void;

export async function startStub(handler: Handler): Promise<StubServer> {
  const requests: string[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("error", () => response.destroy());
    request.on("end", () => {
      requests.push(`${request.method} ${request.url}`);
      handler(request, response, Buffer.concat(chunks).toString("utf8"));
    });
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    stop: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections();
        server.close(() => resolveClose());
      }),
  };
}

/** Mono 16-bit PCM holding a quiet sine tone, standing in for a spoken sentence. */
export function tonePcm(durationMs: number, sampleRate = 24000): Buffer {
  const samples = Math.round((durationMs * sampleRate) / 1000);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 220 * i) / sampleRate)), i * 2);
  return pcm;
}

export function slowSpeech(delayMs: number): Handler {
  return (_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(tonePcm(400));
    }, delayMs);
  };
}

/** Stands in for ElevenLabs without its stream socket or subscription, so every sentence is one POST answered by `synthesis`. */
export function elevenLabs(synthesis: Handler): Handler {
  return (request, response, body) => {
    if (request.method === "POST") return synthesis(request, response, body);
    response.writeHead(404).end();
  };
}

export function elevenLabsEnv(stub: StubServer): Record<string, string> {
  return { TTS_PROVIDER: "elevenlabs", ELEVENLABS_API_KEY: "synthetic-key", ELEVENLABS_VOICE_ID: "synthetic-voice", ELEVENLABS_BASE_URL: stub.url };
}

export const failing: Handler = (_request, response) => {
  response.writeHead(503, { "content-type": "application/json" });
  response.end('{"error":"unavailable"}');
};
