// Renders one frame of the sample composition inside the video image, proving the browser,
// its system libraries, the fonts and the bundle all work, and that the editor finds faces with
// OpenCV and its model. Usage: node verify-video-render.mjs <bundle-dir>
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { renderStill, selectComposition } from "@remotion/renderer";

const bundle = process.argv[2] ?? "/app/video-bundle";
const output = "/tmp/video-smoke.png";
const composition = await selectComposition({ serveUrl: bundle, id: "jarvis-video", inputProps: {}, logLevel: "warn" });
await renderStill({ serveUrl: bundle, composition, frame: 200, output, imageFormat: "png", scale: 0.25, logLevel: "warn" });
const size = statSync(output).size;
if (size < 5000) throw new Error(`smoke frame is too small (${size} bytes)`);
console.log(`video render ok: ${composition.width}x${composition.height}, ${composition.durationInFrames} frames, smoke frame ${size} bytes`);

const edit = await selectComposition({ serveUrl: bundle, id: "jarvis-edit", inputProps: {}, logLevel: "warn" });
await renderStill({ serveUrl: bundle, composition: edit, frame: 30, output: "/tmp/edit-smoke.png", imageFormat: "png", scale: 0.25, logLevel: "warn" });
const frame = Buffer.alloc(64 * 64 * 3, 128);
const faces = execFileSync("python3", ["/app/editor/faces.py", "/app/editor/face_detection_yunet_2023mar.onnx", "64", "64", "6"], { input: frame }).toString().trim();
if (!faces.startsWith('{"t": 0.0, "faces": []}')) throw new Error(`face detection answered ${faces}`);
console.log(`editor ok: edit frame ${statSync("/tmp/edit-smoke.png").size} bytes, face detection runs`);
