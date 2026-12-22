import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fetchLatest, isNewer } from "./update.js";
import { CaptionTracker, blocksFromLeaves, meetCode, mergeText, speakerName } from "./captions.js";
import { UploadError, groupParts, normalizeAddress, ping, uploadMeeting } from "./destinations.js";

const NOW = new Date("2026-12-19T20:00:00Z");

describe("meet", () => {
  it("finds the code of a call and nothing else", () => {
    expect(meetCode("/abc-defg-hij")).toBe("abc-defg-hij");
    expect(meetCode("/abc-defg-hij/")).toBe("abc-defg-hij");
    expect(meetCode("/landing")).toBeNull();
    expect(meetCode("/")).toBeNull();
  });

  it("names the owner instead of «Tú» and «You»", () => {
    expect(speakerName("Tú", "Lorenzo")).toBe("Lorenzo");
    expect(speakerName(" You ", "Lorenzo")).toBe("Lorenzo");
    expect(speakerName("Juan  Pérez", "Lorenzo")).toBe("Juan Pérez");
    expect(speakerName("Tú", "")).toBe("Tú");
  });
});

describe("caption blocks", () => {
  it("reads speaker and words after each avatar and ignores the rest", () => {
    const blocks = blocksFromLeaves([
      { kind: "text", text: "Configuración" },
      { kind: "avatar" },
      { kind: "text", text: "Juan" },
      { kind: "text", text: "Hola, cómo" },
      { kind: "text", text: "andan" },
      { kind: "avatar" },
      { kind: "text", text: "Silvia" },
    ]);
    expect(blocks).toEqual([{ speaker: "Juan", text: "Hola, cómo andan" }]);
  });
});

describe("mergeText", () => {
  it("keeps the longer reading and follows a sentence whose start Meet cut", () => {
    expect(mergeText("Hola", "Hola, cómo andan")).toBe("Hola, cómo andan");
    expect(mergeText("Hola, cómo andan", "Hola")).toBe("Hola, cómo andan");
    expect(mergeText("quiero contarles del proyecto nuevo", "contarles del proyecto nuevo que armamos")).toBe("quiero contarles del proyecto nuevo que armamos");
    expect(mergeText("Hola, cómo andan", "Nos vemos mañana")).toBeNull();
  });
});

describe("CaptionTracker", () => {
  it("grows one segment while a person talks and starts another for new words", () => {
    const tracker = new CaptionTracker("Lorenzo");
    const first = tracker.ingest([{ speaker: "Tú", text: "Hola" }], NOW);
    expect(first).toEqual([{ seq: 0, at: NOW.toISOString(), speaker: "Lorenzo", text: "Hola" }]);
    expect(tracker.ingest([{ speaker: "Tú", text: "Hola" }], NOW)).toEqual([]);
    const grown = tracker.ingest([{ speaker: "Tú", text: "Hola, cómo andan" }], NOW);
    expect(grown).toMatchObject([{ seq: 0, text: "Hola, cómo andan" }]);
    expect(tracker.ingest([], NOW)).toEqual([]);
    const next = tracker.ingest([{ speaker: "Tú", text: "Arrancamos" }], NOW);
    expect(next).toMatchObject([{ seq: 1, text: "Arrancamos" }]);
  });

  it("keeps people apart, in order", () => {
    const tracker = new CaptionTracker();
    const out = tracker.ingest(
      [
        { speaker: "Juan", text: "Buenas" },
        { speaker: "Ana (Cliente)", text: "Hola a todos" },
      ],
      NOW,
    );
    expect(out.map((segment) => [segment.seq, segment.speaker])).toEqual([
      [0, "Juan"],
      [1, "Ana (Cliente)"],
    ]);
  });
});

describe("CaptionTracker with Meet's history on screen", () => {
  it("adds nothing while the same turns stay on screen", () => {
    const tracker = new CaptionTracker();
    const history = [
      { speaker: "Juan", text: "Buenas, arrancamos con el presupuesto" },
      { speaker: "Ana", text: "Dale" },
      { speaker: "Juan", text: "Son tres etapas" },
      { speaker: "Ana", text: "Dale" },
    ];
    expect(tracker.ingest(history, NOW).map((segment) => segment.seq)).toEqual([0, 1, 2, 3]);
    for (let reading = 0; reading < 50; reading += 1) expect(tracker.ingest(history, NOW)).toEqual([]);
  });

  it("grows only the last turn and keeps going when old turns leave the screen", () => {
    const tracker = new CaptionTracker();
    tracker.ingest(
      [
        { speaker: "Juan", text: "Buenas, arrancamos con el presupuesto" },
        { speaker: "Ana", text: "Dale" },
        { speaker: "Juan", text: "Son tres" },
      ],
      NOW,
    );
    const grown = tracker.ingest(
      [
        { speaker: "Ana", text: "Dale" },
        { speaker: "Juan", text: "Son tres etapas" },
        { speaker: "Ana", text: "Perfecto" },
      ],
      NOW,
    );
    expect(grown.map((segment) => [segment.seq, segment.text])).toEqual([
      [2, "Son tres etapas"],
      [3, "Perfecto"],
    ]);
  });
});

describe("captions Meet rewrites", () => {
  it("keeps one segment while Meet corrects capitals, punctuation and the last words", () => {
    const tracker = new CaptionTracker();
    const said = ["depende del cliente si yo veo", "Depende del cliente, si yo veo que está", "Depende del cliente, si yo veo que esta medio", "Depende del cliente, si yo veo que está medio ahí."];
    const segments = said.flatMap((text) => tracker.ingest([{ speaker: "Juan", text }], NOW));
    expect(new Set(segments.map((segment) => segment.seq))).toEqual(new Set([0]));
    expect(segments.at(-1).text).toBe("Depende del cliente, si yo veo que está medio ahí.");
  });

  it("does not swallow a short answer said again", () => {
    const tracker = new CaptionTracker();
    tracker.ingest([{ speaker: "Ana", text: "Bueno, dale, lo vemos mañana" }, { speaker: "Juan", text: "Perfecto" }], NOW);
    const again = tracker.ingest([{ speaker: "Ana", text: "Bueno, dale, lo vemos mañana" }, { speaker: "Juan", text: "Perfecto" }, { speaker: "Ana", text: "Dale" }], NOW);
    expect(again).toMatchObject([{ seq: 2, speaker: "Ana", text: "Dale" }]);
  });
});

describe("uploads", () => {
  it("normalizes addresses", () => {
    expect(normalizeAddress("https://jarvis.example.com/")).toBe("https://jarvis.example.com");
    expect(normalizeAddress("http://localhost:8080/x")).toBe("http://localhost:8080");
    expect(normalizeAddress("http://jarvis.example.com")).toBeNull();
    expect(normalizeAddress("nada")).toBeNull();
  });

  it("groups pieces into parts", async () => {
    async function* pieces() {
      for (let index = 0; index < 5; index += 1) yield new Blob(["x".repeat(10)]);
    }
    const sizes = [];
    for await (const part of groupParts(pieces(), 25)) sizes.push(part.size);
    expect(sizes).toEqual([30, 20]);
  });

  const meeting = { clientId: "6f1f0a7e-3f1d-4b1a-9d5e-0a1b2c3d4e5f", title: "T", code: "abc-defg-hij", startedAt: "2026-12-19T19:00:00.000Z", endedAt: "2026-12-19T19:30:00.000Z", hasVideo: true };
  const segments = Array.from({ length: 450 }, (_, seq) => ({ seq, at: NOW.toISOString(), speaker: "Juan", text: `frase ${seq}` }));

  function server(overrides = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const path = new URL(url).pathname + new URL(url).search;
      calls.push({ path, method: init.method, auth: init.headers.authorization });
      const reply = overrides[init.method + " " + path.split("?")[0].replace(/\/[0-9a-f-]{36}\//, "/:id/")];
      if (reply) return reply();
      if (path.endsWith("/complete")) return new Response(JSON.stringify({ id: "m1", url: "https://x/m1", videoExpiresAt: null }), { status: 200 });
      if (path === "/api/extension/meetings") return new Response(JSON.stringify({ id: "11111111-1111-4111-8111-111111111111" }), { status: 201 });
      return new Response("{}", { status: 200 });
    };
    return { calls, fetchImpl };
  }

  async function* video() {
    yield new Blob(["a"]);
    yield new Blob(["b"]);
  }

  it("sends the meeting, the sentences in batches, the video and the end, with the key", async () => {
    const { calls, fetchImpl } = server();
    const progress = [];
    const result = await uploadMeeting({ fetchImpl, base: "https://s", token: "KEY", meeting, segments, pieces: video(), onProgress: (text) => progress.push(text) });
    expect(result.url).toBe("https://x/m1");
    expect(calls.map((call) => `${call.method} ${call.path.replace(/[0-9a-f-]{36}/, ":id")}`)).toEqual([
      "POST /api/extension/meetings",
      "POST /api/extension/meetings/:id/segments",
      "POST /api/extension/meetings/:id/segments",
      "PUT /api/extension/meetings/:id/video?part=0",
      "POST /api/extension/meetings/:id/complete",
    ]);
    expect(calls.every((call) => call.auth === "Bearer KEY")).toBe(true);
    expect(progress.at(-1)).toBe("Terminando");
  });

  it("skips the video when there is none", async () => {
    const { calls, fetchImpl } = server();
    await uploadMeeting({ fetchImpl, base: "https://s", token: "KEY", meeting: { ...meeting, hasVideo: false }, segments: segments.slice(0, 2), pieces: video() });
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("stops at once when the key is refused", async () => {
    const { calls, fetchImpl } = server({ "POST /api/extension/meetings": () => new Response("{}", { status: 401 }) });
    await expect(uploadMeeting({ fetchImpl, base: "https://s", token: "BAD", meeting, segments, pieces: video() })).rejects.toBeInstanceOf(UploadError);
    expect(calls).toHaveLength(1);
  });
});

describe("ping", () => {
  it("asks once, so a wrong address answers at once", async () => {
    let calls = 0;
    const failing = async () => {
      calls += 1;
      throw new TypeError("blocked");
    };
    await expect(ping(failing, "https://a.example.test", "k")).rejects.toBeInstanceOf(UploadError);
    expect(calls).toBe(1);
  });

  it("reads who the key belongs to", async () => {
    const answer = await ping(async () => new Response(JSON.stringify({ name: "Juan" }), { status: 200 }), "https://a.example.test", "k");
    expect(answer.name).toBe("Juan");
  });
});

describe("updates", () => {
  it("compares versions number by number", () => {
    expect(isNewer("0.10.0", "0.9.5")).toBe(true);
    expect(isNewer("0.2.0", "0.2.0")).toBe(false);
    expect(isNewer("0.1.9", "0.2.0")).toBe(false);
    expect(isNewer("1", "0.9.9")).toBe(true);
  });

  it("offers a newer version with links only on the server's own origin", async () => {
    const answer = { version: "0.3.0", zip: "https://jarvis.test/extension/zip/x", guide: "https://evil.test/guia" };
    const info = await fetchLatest(async () => new Response(JSON.stringify(answer)), "https://jarvis.test", "x", "0.2.0");
    expect(info).toEqual({ version: "0.3.0", zip: "https://jarvis.test/extension/zip/x", guide: null });
    expect(await fetchLatest(async () => new Response(JSON.stringify({ ...answer, version: "0.2.0" })), "https://jarvis.test", "x", "0.2.0")).toBeNull();
    expect(await fetchLatest(async (_url, init) => (init.signal ? new Response("{}", { status: 404 }) : new Response("{}")), "https://jarvis.test", "x", "0.2.0")).toBeNull();
    expect(await fetchLatest(async () => new Response("{}", { status: 404 }), "https://jarvis.test", "x", "0.2.0")).toBeNull();
  });
});

describe("manifest", () => {
  it("pins the extension id with a public key, so updating from another folder keeps the saved key and options", () => {
    const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    expect(manifest.key).toMatch(/^[A-Za-z0-9+/=]{300,}$/);
  });
});
