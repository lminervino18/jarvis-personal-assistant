const FLOOR_URL = "https://api.github.com/repos/lminervino18/jarvis-personal-assistant/actions/workflows/ios.yml/runs?per_page=1";

/** The next build number: above everything Apple holds (processed or still uploading) and above GitHub's run counter. */
export async function nextBuild(apple, fetcher = fetch) {
  const appId = await apple.authorize();
  const builds = await apple.request("GET", `/builds?filter[app]=${appId}&sort=-uploadedDate&fields[builds]=version&limit=50`);
  const uploads = await apple.request("GET", `/apps/${appId}/buildUploads?limit=200`);
  const apps = [...builds.data.map((item) => item.attributes?.version), ...uploads.data.map((item) => item.attributes?.cfBundleVersion)];
  const runs = await (await fetcher(FLOOR_URL, { headers: { accept: "application/vnd.github+json", "user-agent": "jarvis-signing" }, signal: AbortSignal.timeout(15_000) })).json();
  const numbers = [...apps, runs.workflow_runs?.[0]?.run_number].map(Number).filter((value) => Number.isInteger(value) && value > 0);
  return Math.max(0, ...numbers) + 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { AppStore } = await import("./app-store.mjs");
  const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY, BUNDLE_ID = "com.lminervino18.jarvis" } = process.env;
  if (!ASC_KEY_ID || !ASC_KEY) throw new Error("faltan datos de TestFlight");
  process.stdout.write(`${await nextBuild(new AppStore({ keyId: ASC_KEY_ID, issuerId: ASC_ISSUER_ID, privateKey: ASC_KEY, bundleId: BUNDLE_ID }))}\n`);
}
