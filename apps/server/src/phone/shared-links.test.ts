import { describe, expect, it } from "vitest";
import { FetchError, type FetchedPage } from "../web/safe-fetch.js";
import { cleanLink, linksIn, refreshTarget, resolveLink, resolveSharedText, type PageFetcher } from "./shared-links.js";

function page(url: string, body = ""): FetchedPage {
  return { url, status: 200, contentType: "text/html", headers: {}, body: Buffer.from(body), truncated: false };
}

const noNetwork: PageFetcher = () => Promise.reject(new Error("unexpected fetch"));

describe("cleanLink", () => {
  it.each([
    ["YouTube short link: becomes a watch link, the share's si goes", "https://youtu.be/aqz-KE-bpKQ?si=Ab12Cd34", "https://www.youtube.com/watch?v=aqz-KE-bpKQ"],
    ["YouTube short link: keeps the time", "https://youtu.be/aqz-KE-bpKQ?t=42&si=x", "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=42"],
    ["YouTube watch: keeps v and t, drops the playlist it was opened from", "https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=PL123&index=4&t=90s&feature=share&pp=ygU", "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=90s"],
    ["YouTube playlist: keeps list", "https://www.youtube.com/playlist?list=PL123&si=x", "https://www.youtube.com/playlist?list=PL123"],
    ["YouTube Shorts", "https://youtube.com/shorts/aqz-KE-bpKQ?si=x&feature=share", "https://youtube.com/shorts/aqz-KE-bpKQ"],
    ["X: s and t are the share's", "https://x.com/someone/status/1234567890?s=46&t=abcDEF", "https://x.com/someone/status/1234567890"],
    ["Twitter: ref_src goes", "https://twitter.com/someone/status/1?ref_src=twsrc%5Etfw", "https://twitter.com/someone/status/1"],
    ["Instagram: igsh and utm go", "https://www.instagram.com/reel/ABC123/?igsh=MWQ1ZGUx&utm_source=ig_web_copy_link", "https://www.instagram.com/reel/ABC123/"],
    ["instagr.am becomes instagram.com", "https://instagr.am/p/ABC123/", "https://www.instagram.com/p/ABC123/"],
    ["Spotify: si goes", "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc", "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC"],
    ["any site: utm, fbclid and gclid go, the rest stays", "https://example.com/nota?id=5&utm_source=x&utm_medium=y&fbclid=z&gclid=w", "https://example.com/nota?id=5"],
    ["any site: t and s stay off X", "https://example.com/video?t=30&s=2", "https://example.com/video?t=30&s=2"],
    ["a fragment stays", "https://example.com/doc?utm_campaign=a#parte-2", "https://example.com/doc#parte-2"],
  ])("%s", (_case, shared, clean) => {
    expect(cleanLink(shared)).toBe(clean);
  });
});

describe("linksIn", () => {
  it("finds each link once, without the punctuation that closes the sentence", () => {
    expect(linksIn("Mirá https://x.com/a/status/1. Y esto (https://example.com/b), https://x.com/a/status/1")).toEqual(["https://x.com/a/status/1", "https://example.com/b"]);
    expect(linksIn("sin links")).toEqual([]);
  });
});

describe("resolveLink", () => {
  it("never fetches a link that is not shortened", async () => {
    expect(await resolveLink("https://www.youtube.com/watch?v=aqz-KE-bpKQ&si=x", noNetwork)).toEqual({ shared: "https://www.youtube.com/watch?v=aqz-KE-bpKQ&si=x", url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ" });
  });

  it("follows a shortener's redirects and cleans where they land", async () => {
    const fetchPage: PageFetcher = async (url, options) => {
      expect(options.maxRedirects).toBeLessThanOrEqual(5);
      expect(url).toBe("https://bit.ly/3abc");
      return page("https://www.youtube.com/watch?v=aqz-KE-bpKQ&utm_source=newsletter");
    };
    expect((await resolveLink("https://bit.ly/3abc", fetchPage)).url).toBe("https://www.youtube.com/watch?v=aqz-KE-bpKQ");
  });

  it("follows t.co's HTML redirect for browsers", async () => {
    const html = '<head><meta name="referrer" content="always"><noscript><META http-equiv="refresh" content="0;URL=https://x.com/someone/status/42?s=20&amp;t=abc"></noscript><script>location.replace("https:\\/\\/x.com\\/someone\\/status\\/42?s=20")</script></head>';
    expect((await resolveLink("https://t.co/xyz", async () => page("https://t.co/xyz", html))).url).toBe("https://x.com/someone/status/42");
  });

  it("keeps the shared link and names the problem when the shortener cannot be followed", async () => {
    expect(await resolveLink("https://t.co/down", () => Promise.reject(new FetchError("timeout")))).toEqual({ shared: "https://t.co/down", url: "https://t.co/down", problem: "unreachable" });
    expect(await resolveLink("https://bit.ly/inside", () => Promise.reject(new FetchError("private_address")))).toMatchObject({ url: "https://bit.ly/inside", problem: "private" });
    expect(await resolveLink("https://t.co/loop", async () => page("https://t.co/loop", "<html></html>"))).toMatchObject({ problem: "unreachable" });
  });
});

describe("refreshTarget", () => {
  it("only accepts public addresses", () => {
    expect(refreshTarget('<meta http-equiv="refresh" content="0;URL=http://127.0.0.1:8080/admin">')).toBeUndefined();
    expect(refreshTarget('<meta http-equiv="refresh" content="0; url=https://example.com/a">')).toBe("https://example.com/a");
  });
});

describe("resolveSharedText", () => {
  it("replaces each link where it is and keeps the words around it", async () => {
    const fetchPage: PageFetcher = async () => page("https://x.com/someone/status/42?s=20");
    const resolved = await resolveSharedText("Mirá esto https://t.co/xyz! y https://example.com/a?utm_source=x.", fetchPage);
    expect(resolved.text).toBe("Mirá esto https://x.com/someone/status/42! y https://example.com/a.");
    expect(resolved.links.map((link) => link.url)).toEqual(["https://x.com/someone/status/42", "https://example.com/a"]);
  });

  it("counts a link iOS sent twice, as text and as a link, once", async () => {
    const resolved = await resolveSharedText("https://youtu.be/aqz-KE-bpKQ\n\nhttps://youtu.be/aqz-KE-bpKQ", noNetwork);
    expect(resolved.links).toHaveLength(1);
    expect(resolved.text).toBe("https://www.youtube.com/watch?v=aqz-KE-bpKQ\n\nhttps://www.youtube.com/watch?v=aqz-KE-bpKQ");
  });
});
