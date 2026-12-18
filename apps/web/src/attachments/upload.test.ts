import { describe, expect, it } from "vitest";
import { fileSignature, pastedFiles } from "./upload.js";

const file = (name: string, type: string, bytes = 3) => new File([new Uint8Array(bytes)], name, { type });

function clipboard(files: File[], items: { kind: string; file?: File }[] = []) {
  const list = Object.assign([...files], { item: (index: number) => files[index] ?? null }) as unknown as FileList;
  return {
    files: list,
    items: items.map((item) => ({ kind: item.kind, getAsFile: () => item.file ?? null })) as unknown as DataTransferItemList,
  };
}

describe("pasting files in the chat", () => {
  it("takes every file a paste carries, from the file list or the file items", () => {
    const photo = file("image.png", "image/png");
    const pdf = file("resumen.pdf", "application/pdf");
    expect(pastedFiles(clipboard([photo, pdf]))).toEqual([photo, pdf]);
    expect(pastedFiles(clipboard([], [{ kind: "string" }, { kind: "file", file: photo }]))).toEqual([photo]);
  });

  it("finds nothing in a plain text paste or an empty clipboard", () => {
    expect(pastedFiles(clipboard([], [{ kind: "string" }]))).toEqual([]);
    expect(pastedFiles(null)).toEqual([]);
  });

  it("treats the same name, size and type as the same file, so a double paste adds it once", () => {
    expect(fileSignature(file("a.png", "image/png"))).toBe(fileSignature(file("a.png", "image/png")));
    expect(fileSignature(file("a.png", "image/png"))).not.toBe(fileSignature(file("a.png", "image/png", 4)));
  });
});
