import type { MediaDownloader, SearchResult } from "../downloads/media-downloader.js";
import type { MusicSource } from "./music.js";

const RESULTS = 10;
const FREE_SEARCHES = ["royalty free music track", "Audio Library free to use", "NCS copyright free"];
const MAX_SECONDS = 540;
const FREE_WORDS = /no copyright|copyright[- ]free|royalty[- ]free|free to use|free use|free for profit|free music|creative commons|audio library|\bncs\b|sin copyright|libre de derechos|dmca[- ]free/i;
const GOOD_WORDS = /instrumental|background|beat|groove|upbeat|vibe|no vocals|without vocals/i;
const BAD_WORDS = /\b(mix|hour|hours|live|reaction|tutorial|playlist|podcast|lyrics?|letra|karaoke|full album|compilation|1 hour|10 hours|slowed|reverb|8d|nightcore|loop)\b|\d+\s*h(ours?)?\b/i;

const CALM_WORDS = /lo-?fi|chill|sleep|relax|calm|meditat|ambient|study|sad\b|soft piano/i;

function score(result: SearchResult, free: boolean, minSeconds: number, query: string): number {
  if (result.seconds < minSeconds || result.seconds > MAX_SECONDS) return -Infinity;
  const text = `${result.title} ${result.channel}`;
  if (BAD_WORDS.test(result.title)) return -Infinity;
  const licensed = FREE_WORDS.test(text);
  if (free && !licensed) return -Infinity;
  let value = 0;
  if (licensed) value += 3;
  if (GOOD_WORDS.test(text)) value += 2;
  if (CALM_WORDS.test(text) && !CALM_WORDS.test(query)) value -= 4;
  if (result.seconds >= 60 && result.seconds <= 300) value += 1;
  return value;
}

/** The result worth downloading: long enough, not a mix or a live, not a calm track when nobody asked for calm, and with a free-use mark when the music has to be free. */
export function pickTrack(results: SearchResult[], free: boolean, minSeconds: number, query = ""): SearchResult | undefined {
  let best: { result: SearchResult; value: number } | undefined;
  for (const result of results) {
    const value = score(result, free, minSeconds, query);
    if (Number.isFinite(value) && (!best || value > best.value)) best = { result, value };
  }
  return best?.result;
}

/** Real music from YouTube through yt-dlp, the way the rest of the server downloads songs. */
export class YoutubeMusic implements MusicSource {
  constructor(private readonly downloader: MediaDownloader) {}

  async fetch(request: { query: string; free: boolean; minSeconds: number }, dir: string, signal: AbortSignal = new AbortController().signal): Promise<{ path: string; title: string }> {
    const searches = request.free ? FREE_SEARCHES.map((suffix) => `${request.query} ${suffix}`) : [request.query];
    const seen = new Set<string>();
    const results: SearchResult[] = [];
    for (const search of searches) {
      try {
        for (const result of await this.downloader.search(search, RESULTS, dir, signal)) {
          if (seen.has(result.id)) continue;
          seen.add(result.id);
          results.push(result);
        }
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
    const chosen = pickTrack(results, request.free, request.minSeconds, request.query);
    if (!chosen) throw new Error("no fitting track found");
    const file = await this.downloader.run({ source: "link", target: `https://www.youtube.com/watch?v=${chosen.id}`, site: "YouTube", format: "mp3" }, dir, () => undefined, signal);
    return { path: file.path, title: file.title || chosen.title };
  }
}
