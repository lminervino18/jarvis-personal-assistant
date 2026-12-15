import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const GROUP = "group.com.lminervino18.jarvis";
const EXPECTED = {
  "App.app": ["aps-environment", "com.apple.developer.usernotifications.time-sensitive", "com.apple.security.application-groups"],
  "JarvisShare.appex": ["com.apple.security.application-groups"],
  "JarvisWidgets.appex": ["com.apple.security.application-groups"],
};

const [archive] = process.argv.slice(2);
if (!archive) throw new Error("usage: archive-entitlements.mjs <archive>");
const app = join(archive, "Products/Applications/App.app");
const bundles = [app, ...readdirSync(join(app, "PlugIns")).map((name) => join(app, "PlugIns", name))];

let missing = 0;
for (const [name, keys] of Object.entries(EXPECTED)) {
  const bundle = bundles.find((path) => path.endsWith(`/${name}`));
  const held = bundle ? entitlements(bundle) : {};
  const absent = keys.filter((key) => !(key in held));
  if (!bundle) absent.unshift("the bundle itself");
  if (keys.includes("com.apple.security.application-groups") && !held["com.apple.security.application-groups"]?.includes(GROUP)) {
    absent.push(GROUP);
  }
  missing += absent.length;
  console.log(absent.length ? `${name}: missing ${[...new Set(absent)].join(", ")}` : `${name}: ${keys.length} capabilities kept`);
}
if (missing) process.exit(1);

function entitlements(bundle) {
  const xml = execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", bundle], { stdio: ["ignore", "pipe", "ignore"] });
  if (!xml.length) return {};
  return JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: xml }).toString());
}
