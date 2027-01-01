import type { MediaDownloader, SearchResult } from "../downloads/media-downloader.js";
import type { MusicSource } from "./music.js";

const RESULTS = 10;
const MAX_SECONDS = 540;
const BAD_WORDS = /\b(mix|hour|hours|live|reaction|tutorial|playlist|podcast|lyrics?|letra|karaoke|full album|compilation|1 hour|10 hours|slowed|reverb|8d|nightcore|loop)\b|\d+\s*h(ours?)?\b/i;

/** The first result of the right length that is the song itself and not a mix, a live or a cover of it. */
export function pickTrack(results: SearchResult[], minSeconds: number): SearchResult | undefined {
  return results.find((result) => result.seconds >= minSeconds && result.seconds <= MAX_SECONDS && !BAD_WORDS.test(result.title));
}

/** A song somebody asked for by name, from YouTube through yt-dlp, the way the rest of the server downloads songs. */
export class YoutubeMusic implements MusicSource {
  constructor(private readonly downloader: MediaDownloader) {}

  async fetch(request: { query: string; minSeconds: number }, dir: string, signal: AbortSignal = new AbortController().signal): Promise<{ path: string; title: string }> {
    const chosen = pickTrack(await this.downloader.search(request.query, RESULTS, dir, signal), request.minSeconds);
    if (!chosen) throw new Error("no fitting track found");
    const file = await this.downloader.run({ source: "link", target: `https://www.youtube.com/watch?v=${chosen.id}`, site: "YouTube", format: "mp3" }, dir, () => undefined, signal);
    return { path: file.path, title: file.title || chosen.title };
  }
}
