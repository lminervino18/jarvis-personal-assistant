import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Writes the 16 kHz weights of Silero VAD v6 (MIT) as little-endian float32, in the order
 * `JarvisVoice/Silero.swift` reads them. The model comes from the web app's own dependency,
 * so no weights live in Git.
 */
const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(here, "../ios/App/JarvisVoice/Sources/JarvisVoice/Resources/silero-v6.bin");
const webRequire = createRequire(resolve(here, "../../web/package.json"));
const model = readFileSync(resolve(dirname(webRequire.resolve("@ricky0123/vad-web")), "silero_vad_v6.onnx"));

const ORDER = [
  "stft.forward_basis_buffer",
  "encoder.0.reparam_conv.weight",
  "encoder.0.reparam_conv.bias",
  "encoder.1.reparam_conv.weight",
  "encoder.1.reparam_conv.bias",
  "encoder.2.reparam_conv.weight",
  "encoder.2.reparam_conv.bias",
  "encoder.3.reparam_conv.weight",
  "encoder.3.reparam_conv.bias",
  "decoder.rnn.weight_ih",
  "decoder.rnn.weight_hh",
  "decoder.rnn.bias_ih",
  "decoder.rnn.bias_hh",
  "decoder.decoder.2.weight",
  "decoder.decoder.2.bias",
];

function* fields(bytes) {
  let i = 0;
  const varint = () => {
    let value = 0n;
    let shift = 0n;
    for (;;) {
      const byte = bytes[i++];
      value |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
      if (byte < 0x80) return value;
    }
  };
  while (i < bytes.length) {
    const key = Number(varint());
    const field = key >> 3;
    const wire = key & 7;
    if (wire === 0) yield { field, value: varint() };
    else if (wire === 1) yield { field, value: bytes.subarray(i, (i += 8)) };
    else if (wire === 5) yield { field, value: bytes.subarray(i, (i += 4)) };
    else if (wire === 2) {
      const length = Number(varint());
      yield { field, value: bytes.subarray(i, (i += length)) };
    } else throw new Error(`unsupported wire type ${wire}`);
  }
}

const strings = (bytes, wanted) => [...fields(bytes)].filter(({ field }) => field === wanted).map(({ value }) => Buffer.from(value).toString());
const first = (bytes, wanted) => [...fields(bytes)].find(({ field }) => field === wanted)?.value;

function attribute(node, name) {
  for (const { field, value } of fields(node)) if (field === 5 && strings(value, 1)[0] === name) return value;
  return undefined;
}

function floats(tensor) {
  const raw = first(tensor, 9);
  if (!raw) throw new Error("tensor without raw data");
  if (Number(first(tensor, 2)) !== 1) throw new Error("tensor is not float32");
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
}

const graph = first(model, 7);
const nodes = [...fields(graph)].filter(({ field }) => field === 1).map(({ value }) => value);
const branchIf = nodes.find((node) => strings(node, 4)[0] === "If");
const branch = first(attribute(branchIf, "then_branch"), 6);
const constants = new Map();
for (const { field, value } of fields(branch)) {
  if (field !== 1 || strings(value, 4)[0] !== "Constant") continue;
  const name = strings(value, 2)[0].split("Inline_0__").pop();
  if (ORDER.includes(name)) constants.set(name, floats(first(attribute(value, "value"), 5)));
}

const parts = ORDER.map((name) => {
  const values = constants.get(name);
  if (!values) throw new Error(`missing ${name}`);
  return Buffer.from(values.buffer);
});
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, Buffer.concat(parts));
console.log(`Silero weights: ${parts.reduce((sum, part) => sum + part.byteLength / 4, 0)} floats`);
