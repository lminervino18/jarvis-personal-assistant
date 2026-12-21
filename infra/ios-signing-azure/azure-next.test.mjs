import assert from "node:assert/strict";
import { test } from "node:test";
import { nextBuild } from "./azure-next.mjs";

const apple = (builds, uploads) => ({
  authorize: async () => "app",
  request: async (_method, path) => ({ data: path.includes("buildUploads") ? uploads : builds }),
});
const github = (runNumber) => async () => ({ json: async () => ({ workflow_runs: runNumber ? [{ run_number: runNumber }] : [] }) });

test("goes above Apple's processed builds, its uploads still processing and GitHub's counter", async () => {
  const builds = [{ attributes: { version: "50" } }];
  const uploads = [{ attributes: { cfBundleVersion: "53" } }];
  assert.equal(await nextBuild(apple(builds, uploads), github(40)), 54);
  assert.equal(await nextBuild(apple(builds, []), github(70)), 71);
  assert.equal(await nextBuild(apple([], []), github(0)), 1);
});
