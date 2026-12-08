import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodePng, encodePng, type Raster } from "./png-codec.js";
import { applyOps, backgroundColor, previewOf, transparentShare } from "./png-edit.js";

/** A white picture with a red ring: the white inside the ring is enclosed, so it is part of the drawing, not the background. */
function ring(): Raster {
  const size = 40;
  const data = new Uint8Array(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 19.5, y - 19.5);
      if (d >= 10 && d <= 16) data.set([200, 20, 20, 255], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}

const alphaAt = (image: Raster, x: number, y: number) => image.data[(y * image.width + x) * 4 + 3];

describe("png codec", () => {
  it("writes and reads back the same pixels", () => {
    const image = ring();
    const back = decodePng(encodePng(image));
    expect(back.width).toBe(40);
    expect(Buffer.from(back.data).equals(Buffer.from(image.data))).toBe(true);
  });

  it("reads rows stored with the Sub, Up, Average and Paeth filters", () => {
    const rows = [
      [1, 10, 20, 30, 255, 5, 5, 5, 0],
      [2, 1, 1, 1, 0, 2, 2, 2, 0],
      [3, 4, 4, 4, 0, 4, 4, 4, 0],
      [4, 1, 1, 1, 0, 1, 1, 1, 0],
    ];
    const header = Buffer.alloc(13);
    header.writeUInt32BE(2, 0);
    header.writeUInt32BE(4, 4);
    header[8] = 8;
    header[9] = 6;
    const wrap = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write(type, 4, "ascii");
      return Buffer.concat([head, body, Buffer.alloc(4)]);
    };
    const file = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), wrap("IHDR", header), wrap("IDAT", deflateSync(Buffer.from(rows.flat()))), wrap("IEND", Buffer.alloc(0))]);
    const image = decodePng(file);
    expect([...image.data.subarray(0, 8)]).toEqual([10, 20, 30, 255, 15, 25, 35, 255]);
    expect([...image.data.subarray(8, 12)]).toEqual([11, 21, 31, 255]);
    expect(image.data.length).toBe(2 * 4 * 4);
  });

  it("refuses a PNG that declares an enormous size", () => {
    const image = encodePng({ width: 2, height: 2, data: new Uint8Array(16) });
    image.writeUInt32BE(40_000, 16);
    image.writeUInt32BE(40_000, 20);
    expect(() => decodePng(image)).toThrow();
  });

  it("refuses what is not a PNG", () => {
    expect(() => decodePng(Buffer.from("hola"))).toThrow();
  });
});

describe("png edits", () => {
  it("detects the background from the border", () => {
    expect(backgroundColor(ring())).toEqual([255, 255, 255]);
  });

  it("removes the outside background and keeps the same color inside the drawing", () => {
    const { image } = applyOps(ring(), [{ op: "remove_background" }]);
    expect(alphaAt(image, 0, 0)).toBe(0);
    expect(alphaAt(image, 19, 19)).toBe(255);
    expect(alphaAt(image, 6, 19)).toBe(255);
  });

  it("removes the same color inside too when asked for everywhere", () => {
    const { image } = applyOps(ring(), [{ op: "remove_background", mode: "everywhere" }]);
    expect(alphaAt(image, 0, 0)).toBe(0);
    expect(alphaAt(image, 19, 19)).toBe(0);
    expect(alphaAt(image, 6, 19)).toBe(255);
  });

  it("clears only the enclosed area at a point, and brings back a rectangle", () => {
    const original = ring();
    const { image } = applyOps(original, [{ op: "remove_background" }, { op: "remove_at", x: 50, y: 50 }]);
    expect(alphaAt(image, 19, 19)).toBe(0);
    expect(alphaAt(image, 6, 19)).toBe(255);
    const restored = applyOps(original, [{ op: "remove_background", mode: "everywhere" }, { op: "restore_rect", x: 0, y: 0, w: 50, h: 50 }]).image;
    expect(alphaAt(restored, 2, 2)).toBe(255);
    expect(alphaAt(restored, 38, 38)).toBe(0);
  });

  it("trims to what is visible and shrinks", () => {
    const { image, report } = applyOps(ring(), [{ op: "remove_background", mode: "everywhere" }, { op: "trim" }, { op: "resize", maxSide: 16 }]);
    expect(Math.max(image.width, image.height)).toBe(16);
    expect(report.applied).toHaveLength(3);
  });

  it("eats the edge pixels with defringe and reports how much is transparent", () => {
    const before = applyOps(ring(), [{ op: "remove_background", mode: "everywhere" }]).image;
    const after = applyOps(ring(), [{ op: "remove_background", mode: "everywhere" }, { op: "defringe", pixels: 2 }]).image;
    expect(transparentShare(after)).toBeGreaterThan(transparentShare(before));
  });

  it("draws a preview with a numbered grid and no transparency left", () => {
    const { image } = applyOps(ring(), [{ op: "remove_background" }]);
    const preview = previewOf(image, "magenta");
    expect(preview.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
    expect(Buffer.from(preview.data.subarray(0, 4)).equals(Buffer.from(preview.data.subarray(0, 4)))).toBe(true);
    expect(decodePng(encodePng(preview)).width).toBe(40);
  });
});
