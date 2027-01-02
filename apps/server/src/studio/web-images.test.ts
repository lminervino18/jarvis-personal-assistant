import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { fetchWebImages, imageQueries, mayNeedImages, readCandidates, readPhotos, type Fetcher } from "./web-images.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const search = JSON.stringify({
  query: {
    pages: {
      "1": { title: "File:Boat photo.jpg", index: 1, imageinfo: [{ thumburl: "https://upload.wikimedia.org/a.jpg", mime: "image/jpeg", extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" }, Artist: { value: "<a>Ana</a>" } } }] },
      "2": { title: "File:Boat.svg", index: 2, imageinfo: [{ thumburl: "https://upload.wikimedia.org/b.png", mime: "image/svg+xml", extmetadata: { LicenseShortName: { value: "Public domain" } } }] },
      "3": { title: "File:Nope.png", index: 3, imageinfo: [{ thumburl: "https://upload.wikimedia.org/c.png", mime: "image/png", extmetadata: { LicenseShortName: { value: "All rights reserved" } } }] },
    },
  },
});

describe("web images", () => {
  it("only looks for pictures when the request talks about them", () => {
    expect(mayNeedImages("Poné el PNG de un barco en la escena 2")).toBe(true);
    expect(mayNeedImages("Un reel con voz y música")).toBe(false);
  });

  it("keeps only public domain and CC0 files", () => {
    expect(readCandidates(search).map((item) => item.title)).toEqual(["File:Boat.svg"]);
  });

  it("asks the model for searches only when it may need pictures", async () => {
    const complete = async () => '{"queries":[{"search":"boat png","kind":"cutout"}]}';
    expect(await imageQueries(complete, "usá el png de un barco", new AbortController().signal)).toEqual([{ search: "boat png", kind: "cutout" }]);
    expect(await imageQueries(complete, "un reel de voz", new AbortController().signal)).toEqual([]);
    expect(await imageQueries(async () => "no es json", "usá una foto de un barco", new AbortController().signal)).toEqual([]);
  });

  it("downloads the best picture and keeps its credit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-web-"));
    dirs.push(dir);
    const attachments = new AttachmentStore(openMigratedDatabase(join(dir, "a.db")), join(dir, "files"));
    const fetcher: Fetcher = async (url) => ({ url, status: 200, contentType: url.includes("api.php") ? "application/json" : "image/png", headers: {}, body: url.includes("api.php") ? Buffer.from(search) : Buffer.from("png-bytes"), truncated: false });
    const [image] = await fetchWebImages([{ search: "boat png", kind: "cutout" }], attachments, new Date(), fetcher);
    expect(image).toMatchObject({ query: "boat png", name: "web-boat-png.png" });
    expect(image!.credit).toContain("Public domain");
    expect(attachments.get(image!.id)?.mediaType).toBe("image/png");
  });

  it("puts modern photos first when a photo is wanted", () => {
    const page = (title: string, index: number) => ({ title, index, imageinfo: [{ thumburl: "https://upload.wikimedia.org/x.jpg", mime: "image/jpeg", extmetadata: { LicenseShortName: { value: "CC0" } } }] });
    const body = JSON.stringify({ query: { pages: { "1": page("File:Engraving.jpg", 1), "2": page("File:Cafe (Unsplash).jpg", 9) } } });
    expect(readCandidates(body, "photo").map(({ title }) => title)).toEqual(["File:Cafe (Unsplash).jpg", "File:Engraving.jpg"]);
  });

  it("asks Wikimedia Commons again when it is busy and never brings the same photo twice", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-web-"));
    dirs.push(dir);
    const attachments = new AttachmentStore(openMigratedDatabase(join(dir, "a.db")), join(dir, "files"));
    let asked = 0;
    const fetcher: Fetcher = async (url) => {
      if (url.includes("openverse")) return { url, status: 429, contentType: "application/json", headers: {}, body: Buffer.from("{}"), truncated: false };
      if (url.includes("api.php")) return { url, status: 200, contentType: "application/json", headers: {}, body: Buffer.from(++asked === 1 ? '{"error":{"code":"cirrussearch-too-busy-error"}}' : search), truncated: false };
      return { url, status: 200, contentType: "image/png", headers: {}, body: Buffer.from("png-bytes"), truncated: false };
    };
    expect(await fetchWebImages([{ search: "boat", kind: "photo" }], attachments, new Date(), fetcher)).toHaveLength(1);
  });

  it("leaves out photos of people and museum pieces", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-web-"));
    dirs.push(dir);
    const attachments = new AttachmentStore(openMigratedDatabase(join(dir, "a.db")), join(dir, "files"));
    const page = (title: string, index: number) => ({ title, index, imageinfo: [{ thumburl: `https://upload.wikimedia.org/${index}.jpg`, mime: "image/jpeg", extmetadata: { LicenseShortName: { value: "CC0" } } }] });
    const body = JSON.stringify({ query: { pages: { "1": page("File:Woman with a bouquet (Unsplash).jpg", 1), "2": page("File:Paper-wrapped bouquet (Unsplash).jpg", 2), "3": page("File:Bouquet de fleurs 1878.jpg", 3) } } });
    const fetcher: Fetcher = async (url) => ({ url, status: 200, contentType: url.includes("api.php") ? "application/json" : "image/jpeg", headers: {}, body: Buffer.from(url.includes("openverse") ? "{}" : url.includes("api.php") ? body : "jpg"), truncated: false });
    expect((await fetchWebImages([{ search: "bouquet", kind: "photo" }], attachments, new Date(), fetcher)).map(({ title }) => title)).toEqual(["File:Paper-wrapped bouquet (Unsplash).jpg"]);
  });

  it("offers only free photos that are big enough and come from a known site", () => {
    const photo = { title: "Shop", url: "https://live.staticflickr.com/1/a_b.jpg", license: "cc0", creator: "Ana", width: 1024, height: 768 };
    const results = [photo, { ...photo, license: "by" }, { ...photo, width: 300 }, { ...photo, url: "https://otro.ejemplo/a.jpg" }, { ...photo, mature: true }];
    expect(readPhotos(JSON.stringify({ results }))).toEqual([expect.objectContaining({ title: "Shop", license: "CC0", artist: "Ana" })]);
  });
});
