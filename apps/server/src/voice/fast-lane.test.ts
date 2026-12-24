import type { ModelRuntime, RuntimeEvent, RuntimeTurnInput } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { ESCALATE_MARK, FastLaneRuntime, loadFastLaneConfig, type FastLaneLog } from "./fast-lane.js";

function sse(pieces: string[], usage = true): Response {
  const lines = pieces.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  if (usage) lines.push(`data: ${JSON.stringify({ choices: [{ delta: {} }], x_groq: { usage: { prompt_tokens: 300, completion_tokens: 20 } } })}\n\n`, "data: [DONE]\n\n");
  return new Response(new ReadableStream({ start(controller) { for (const line of lines) controller.enqueue(new TextEncoder().encode(line)); controller.close(); } }), { status: 200 });
}

class InnerRuntime implements ModelRuntime {
  readonly name = "inner";
  turns: RuntimeTurnInput[] = [];
  discarded: string[] = [];
  async *runTurn(input: RuntimeTurnInput): AsyncIterable<RuntimeEvent> {
    this.turns.push(input);
    yield { type: "text_delta", text: "principal" };
    yield { type: "result", sessionId: "s1", text: "principal", durationMs: 1, numTurns: 1, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 1 } };
  }
  discard(turnId: string): void {
    this.discarded.push(turnId);
  }
}

function input(overrides: Partial<RuntimeTurnInput> = {}): RuntimeTurnInput {
  return { conversationId: "c1", turnId: "t1", text: "[contexto: martes 10:00, canal: voz]\nHola", replyMode: "voice", signal: new AbortController().signal, ...overrides };
}

type Respond = (body: Record<string, unknown>) => Response | Promise<Response>;

function hang(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) reject(new Error("aborted"));
    signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });
}

function build(respond: Respond, context: () => string | undefined = () => "", enabled?: () => boolean) {
  const inner = new InnerRuntime();
  const bodies: Record<string, unknown>[] = [];
  const logs: FastLaneLog[] = [];
  const lane = new FastLaneRuntime({
    inner,
    apiKey: "k",
    model: "m",
    ownerName: "Lorenzo",
    timezone: "America/Argentina/Buenos_Aires",
    context,
    ...(enabled ? { enabled } : {}),
    firstTokenTimeoutMs: 200,
    log: (event) => logs.push(event),
    fetch: (async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      return (await respond(body)) ?? hang(init.signal);
    }) as typeof fetch,
  });
  return { lane, inner, bodies, logs };
}

async function collect(stream: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const events: RuntimeEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const texts = (events: RuntimeEvent[]) => events.filter((event) => event.type === "text_delta").map((event) => (event as { text: string }).text).join("");

describe("fast lane", () => {
  it("answers a simple voice turn itself, without a session, and drops the prepared main process", async () => {
    const { lane, inner, logs, bodies } = build(() => sse(["Hola, ", "Lorenzo."]));
    const events = await collect(lane.runTurn(input()));
    expect(texts(events)).toBe("Hola, Lorenzo.");
    expect(inner.turns).toHaveLength(0);
    expect(inner.discarded).toEqual(["t1"]);
    const result = events.at(-1);
    expect(result).toMatchObject({ type: "result", sessionId: "", text: "Hola, Lorenzo.", usage: { inputTokens: 300, outputTokens: 20 } });
    expect(logs[0]).toMatchObject({ lane: "fast" });
    expect(String((bodies[0]!.messages as { content: string }[])[0]!.content)).toContain("Lorenzo");
  });

  it("hands the turn to the main engine, with nothing spoken, when the model asks for it", async () => {
    const { lane, inner, logs } = build(() => sse([ESCALATE_MARK]));
    const events = await collect(lane.runTurn(input({ text: "¿Qué tengo mañana?" })));
    expect(inner.turns).toHaveLength(1);
    expect(inner.turns[0]!.text).toBe("¿Qué tengo mañana?");
    expect(texts(events)).toBe("principal");
    expect(logs[0]).toMatchObject({ lane: "escalated" });
  });

  it("recognizes the mark even when it arrives split across chunks", async () => {
    const { lane, inner } = build(() => sse(["@", "@"]));
    await collect(lane.runTurn(input()));
    expect(inner.turns).toHaveLength(1);
  });

  it("never takes text turns or turns with attachments", async () => {
    const { lane, inner, bodies } = build(() => sse(["no"]));
    await collect(lane.runTurn(input({ replyMode: "text" })));
    await collect(lane.runTurn(input({ files: [{ mediaType: "image/png", data: "x" }] })));
    expect(bodies).toHaveLength(0);
    expect(inner.turns).toHaveLength(2);
  });

  it("stays on the main engine after a turn with tools or third-party data", async () => {
    const { lane, inner, bodies, logs } = build(() => sse(["no"]), () => undefined);
    await collect(lane.runTurn(input()));
    expect(bodies).toHaveLength(0);
    expect(inner.turns).toHaveLength(1);
    expect(logs[0]).toMatchObject({ lane: "ineligible" });
  });

  it("falls back to the main engine when the provider fails or is silent", async () => {
    const failing = build(() => new Response("nope", { status: 500 }));
    await collect(failing.lane.runTurn(input()));
    expect(failing.inner.turns).toHaveLength(1);
    expect(failing.logs[0]).toMatchObject({ lane: "fallback" });

    const silent = build(() => undefined as unknown as Response);
    await collect(silent.lane.runTurn(input()));
    expect(silent.inner.turns).toHaveLength(1);
  });

  it("falls back when the model says nothing", async () => {
    const { lane, inner } = build(() => sse([]));
    await collect(lane.runTurn(input()));
    expect(inner.turns).toHaveLength(1);
  });

  it("keeps a one-character answer", async () => {
    const { lane, inner } = build(() => sse(["5"]));
    expect(texts(await collect(lane.runTurn(input())))).toBe("5");
    expect(inner.turns).toHaveLength(0);
  });

  it("tells the main engine's resumed session what the fast lane said meanwhile", async () => {
    const { lane, inner } = build((body) => ((body.messages as { content: string }[])[1]!.content.includes("agenda") ? sse([ESCALATE_MARK]) : sse(["Dos más dos son cuatro."])));
    await collect(lane.runTurn(input({ text: "[contexto: x]\n¿Cuánto es dos más dos?" })));
    await collect(lane.runTurn(input({ turnId: "t2", text: "mirá mi agenda", resumeSessionId: "s0" })));
    const sent = inner.turns[0]!.text;
    expect(sent).toContain("Lorenzo: ¿Cuánto es dos más dos?");
    expect(sent).toContain("Dos más dos son cuatro.");
    expect(sent.endsWith("mirá mi agenda")).toBe(true);
  });

  it("stops without a fallback when the owner cancels", async () => {
    const controller = new AbortController();
    const { lane, inner } = build(() => {
      controller.abort();
      return undefined as unknown as Response;
    });
    const events = await collect(lane.runTurn(input({ signal: controller.signal })));
    expect(inner.turns).toHaveLength(0);
    expect(events).toEqual([{ type: "error", code: "cancelled", message: "cancelled" }]);
  });

  it("needs the key, and starts off unless the flag says otherwise", () => {
    expect(loadFastLaneConfig({})).toEqual({ available: false });
    expect(loadFastLaneConfig({ VOICE_FAST_LANE: "1" })).toEqual({ available: false });
    expect(loadFastLaneConfig({ GROQ_API_KEY: "k" })).toMatchObject({ available: true, defaultOn: false, model: "openai/gpt-oss-120b" });
    expect(loadFastLaneConfig({ GROQ_API_KEY: "k", VOICE_FAST_LANE: "1" })).toMatchObject({ defaultOn: true });
  });
});

describe("fast lane edge cases", () => {
  it("does not speak a lone mark", async () => {
    const { lane, inner } = build(() => sse(["@"]));
    await collect(lane.runTurn(input()));
    expect(inner.turns).toHaveLength(1);
  });

  it("drops the prepared main process when the owner cancels", async () => {
    const controller = new AbortController();
    const { lane, inner } = build(() => {
      controller.abort();
      return undefined as unknown as Response;
    });
    await collect(lane.runTurn(input({ signal: controller.signal })));
    expect(inner.discarded).toEqual(["t1"]);
  });

  it("only exposes the optional methods the main engine has", () => {
    const { lane } = build(() => sse(["x"]));
    expect(lane.complete).toBeUndefined();
    expect(lane.summarize).toBeUndefined();
  });
});

describe("fast lane switch", () => {
  it("sends every turn to the main engine while switched off, and answers again when switched on", async () => {
    let on = false;
    const { lane, inner, bodies } = build(() => sse(["Hola."]), () => "", () => on);
    await collect(lane.runTurn(input()));
    expect(bodies).toHaveLength(0);
    expect(inner.turns).toHaveLength(1);
    on = true;
    await collect(lane.runTurn(input({ turnId: "t2" })));
    expect(bodies).toHaveLength(1);
    expect(inner.turns).toHaveLength(1);
  });
});

describe("fast lane prompt", () => {
  it("gives the date in the system prompt, never asks for a header, and hands over an answer that starts with one", async () => {
    const { lane, inner, bodies } = build(() => sse(["[contexto: martes] Hola"]));
    await collect(lane.runTurn(input()));
    const system = String((bodies[0]!.messages as { content: string }[])[0]!.content);
    expect(system).toContain("Ahora:");
    expect(system).toContain("Nunca escribas encabezados");
    expect(inner.turns).toHaveLength(1);
  });
});
