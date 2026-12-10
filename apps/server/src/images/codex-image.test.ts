import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodexImageError, CodexImages, imageType } from "./codex-image.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake-png-bytes")]);
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

interface Fake {
  allowed?: boolean;
  item?: Record<string, unknown>;
  status?: "completed" | "failed";
  error?: string;
}

function fakeCodex(fake: Fake): { codex: CodexImages; cwd: string } {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-image-"));
  dirs.push(cwd);
  const binary = join(cwd, "fake-codex");
  const saved = join(cwd, "saved.png");
  writeFileSync(saved, PNG);
  const source = `#!/usr/bin/env node
const fs = require('node:fs');
const fake = ${JSON.stringify({ ...fake, saved })};
const send = (value) => process.stdout.write(JSON.stringify(value)+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method==='initialized') return;
  if (msg.method==='initialize') return send({id:msg.id,result:{}});
  if (msg.method==='account/read') return send({id:msg.id,result:{account:{type:'chatgpt'}}});
  if (msg.method==='account/rateLimits/read') return send({id:msg.id,result:{ordinaryUsageAllowed:fake.allowed!==false}});
  if (msg.method==='thread/start') return send({id:msg.id,result:{thread:{id:'thread-1'}}});
  if (msg.method==='fs/readFile') return send({id:msg.id,result:{dataBase64:fs.readFileSync(msg.params.path).toString('base64')}});
  if (msg.method==='turn/start') {
    send({id:msg.id,result:{turn:{id:'turn-1'}}});
    const images = msg.params.input.filter((item)=>item.type==='localImage');
    const seen = images.every((item)=>fs.existsSync(item.path));
    send({method:'item/started',params:{threadId:'other',item:{type:'imageGeneration',id:'x'}}});
    if (fake.item && seen) send({method:'item/completed',params:{threadId:'thread-1',item:{type:'imageGeneration',id:'img-1',status:'completed',...fake.item,...(fake.item.savedPath==='SAVED'?{savedPath:fake.saved}:{})}}});
    send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:fake.status??'completed',error:fake.error?{message:fake.error}:null}}});
  }
});`;
  writeFileSync(binary, source);
  chmodSync(binary, 0o700);
  return { codex: new CodexImages(binary, cwd), cwd };
}

const photo = { name: "yo.jpg", mediaType: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff]) };

describe("CodexImages", () => {
  it("returns the image Codex generated inline and removes the reference copies", async () => {
    const { codex, cwd } = fakeCodex({ item: { result: PNG.toString("base64") } });
    const data = await codex.generate({ prompt: "Un pato con galera", references: [photo], format: "square" });
    expect(data).toEqual(PNG);
    expect(readdirSync(cwd).filter((name) => name.startsWith("image-"))).toEqual([]);
  });

  it("reads the saved file through Codex when the image is not inline", async () => {
    const { codex } = fakeCodex({ item: { savedPath: "SAVED" } });
    await expect(codex.generate({ prompt: "Un pato", references: [], format: "portrait" })).resolves.toEqual(PNG);
  });

  it("reports an exhausted plan before starting when ChatGPT allows no usage", async () => {
    const { codex } = fakeCodex({ allowed: false, item: { result: PNG.toString("base64") } });
    await expect(codex.generate({ prompt: "Un pato", references: [], format: "square" })).rejects.toMatchObject({ code: "quota_exceeded" });
  });

  it("reports the image quota when the generation hit the limit", async () => {
    const { codex } = fakeCodex({ item: { failure: { type: "usageLimitExceeded", limitId: "images" } } });
    await expect(codex.generate({ prompt: "Un pato", references: [], format: "square" })).rejects.toMatchObject({ code: "quota_exceeded" });
  });

  it("reports a refusal when the turn ends without an image", async () => {
    const { codex } = fakeCodex({});
    const error = await codex.generate({ prompt: "Un pato", references: [], format: "square" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CodexImageError);
    expect(error).toMatchObject({ code: "refused" });
  });

  it("classifies a failed turn by its error", async () => {
    const { codex } = fakeCodex({ status: "failed", error: "You've hit your usage limit." });
    await expect(codex.generate({ prompt: "Un pato", references: [], format: "square" })).rejects.toMatchObject({ code: "quota_exceeded" });
  });

  it("refuses references in formats Codex cannot read", async () => {
    const { codex } = fakeCodex({ item: { result: PNG.toString("base64") } });
    await expect(codex.generate({ prompt: "Un pato", references: [{ name: "foto.heic", mediaType: "image/heic", data: Buffer.from("x") }], format: "square" })).rejects.toMatchObject({ code: "refused" });
  });
});

describe("imageType", () => {
  it("knows PNG, JPEG and WebP by their first bytes", () => {
    expect(imageType(PNG)).toBe("image/png");
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageType(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]))).toBe("image/webp");
    expect(imageType(Buffer.from("<html>"))).toBeUndefined();
  });
});
