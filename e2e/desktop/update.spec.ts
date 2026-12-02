import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, ROOT_DIR } from "./helpers";
import { checkForUpdate, downloadDmg, isNewer, newestRelease, parts } from "../../packages/desktop/src/update.ts";

/** Task 15.33: chief tells you when a newer version exists. */
const rel = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  html_url: `https://github.com/ccwukong/chief/releases/tag/${tag}`,
  published_at: "2026-11-21T00:00:00Z",
  assets: [{ name: `chief-${tag.slice(1)}-apple-silicon.dmg`, browser_download_url: `https://example.test/${tag}.dmg` }],
  ...extra,
});

test("E15.34-1 a version is compared by its numbers, so 0.10.0 is newer than 0.9.0", () => {
  expect(parts("0.2.3")).toEqual([0, 2, 3]);
  expect(parts("v1.12.0")).toEqual([1, 12, 0]);
  expect(isNewer("0.10.0", "0.9.0")).toBe(true);
  expect(isNewer("0.9.0", "0.10.0")).toBe(false);
  expect(isNewer("1.0.0", "0.99.99")).toBe(true);
  expect(isNewer("0.2.3", "0.2.3")).toBe(false);
  // Anything that is not three numbers (e.g. the rolling `latest` tag) is never newer.
  expect(isNewer("latest", "0.2.3")).toBe(false);
  expect(isNewer("0.2.3", "not a version")).toBe(false);
});

test("E15.34-2 the newest release is chosen by version, skipping drafts, prereleases and non-version tags", () => {
  const list = [
    rel("v0.9.0"),
    rel("v0.10.0"), // newer than 0.9.0, though it sorts lower as text
    rel("v0.11.0", { draft: true }),
    rel("v0.12.0", { prerelease: true }),
    rel("latest", { assets: [{ name: "chief-arm64.dmg", browser_download_url: "https://example.test/old.dmg" }] }),
    rel("v0.10.1"),
  ];
  const best = newestRelease(list)!;
  expect(best.version).toBe("0.10.1");
  expect(best.tag).toBe("v0.10.1");
  expect(best.dmgName).toBe("chief-0.10.1-apple-silicon.dmg");
  expect(best.dmg).toBe("https://example.test/v0.10.1.dmg");
  expect(best.page).toContain("/releases/tag/v0.10.1");
  expect(newestRelease([rel("v1.0.0", { assets: [] })])).toMatchObject({ version: "1.0.0", dmg: null, dmgName: null });
  expect(newestRelease([])).toBeNull();
  expect(newestRelease({ message: "Not Found" })).toBeNull();
});

test("E15.34-3 the check offers only a strictly newer release, and a refusal is an error to log, not a dialog", async () => {
  const serve = (body: unknown, status = 200) => new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const server = createServer((_req, res) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}/releases`, close: () => new Promise<void>((r) => server.close(() => r())) });
    });
  });
  const newer = await serve([rel("v0.2.4"), rel("v0.2.3")]);
  const same = await serve([rel("v0.2.3")]);
  const broken = await serve({ message: "rate limited" }, 403);
  try {
    expect(await checkForUpdate("0.2.3", { url: newer.url })).toMatchObject({ version: "0.2.4" });
    // A 403 is thrown so the caller logs a line instead of interrupting.
    expect(await checkForUpdate("0.2.4", { url: newer.url })).toBeNull();
    expect(await checkForUpdate("0.2.3", { url: same.url })).toBeNull();
    await expect(checkForUpdate("0.2.3", { url: broken.url })).rejects.toThrow("403");
  } finally {
    await newer.close();
    await same.close();
    await broken.close();
  }
});

test("E15.34-4 the installer is fetched to disk under the release's own name, and a broken download is deleted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chief-update-"));
  const bytes = Buffer.alloc(64 * 1024, 7);
  const server = createServer((req, res) => {
    if (req.url === "/half.dmg") {
      // Announce the whole length, send half, then drop the connection: a truncated download.
      res.writeHead(200, { "content-length": String(bytes.length) });
      res.write(bytes.subarray(0, bytes.length / 2));
      res.destroy();
      return;
    }
    res.writeHead(200, { "content-length": String(bytes.length) });
    res.end(bytes);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  try {
    const release = { version: "0.2.4", tag: "v0.2.4", page: "https://example.test", dmg: `http://127.0.0.1:${port}/full.dmg`, dmgName: "chief-0.2.4-apple-silicon.dmg", published: null };
    const got = await downloadDmg(release, dir);
    expect(got.name).toBe("chief-0.2.4-apple-silicon.dmg");
    expect(readFileSync(got.path).byteLength).toBe(bytes.length);

    const truncated = { ...release, dmg: `http://127.0.0.1:${port}/half.dmg`, dmgName: "chief-0.2.5-apple-silicon.dmg" };
    await expect(downloadDmg(truncated, dir)).rejects.toBeTruthy();
    expect(() => readFileSync(join(dir, "chief-0.2.5-apple-silicon.dmg"))).toThrow();

    await expect(downloadDmg({ ...release, dmg: null, dmgName: null }, dir)).rejects.toThrow("no .dmg");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E15.34-5 the app checks at launch and offers it in the menu, and the check can be turned off", () => {
  const main = readFileSync(join(ROOT_DIR, "packages/desktop/src/main.ts"), "utf8");
  // After boot and not awaited: a slow check must not hold up startup.
  expect(main).toMatch(/await boot\(\);[\s\S]{0,300}void checkForUpdates\(\)/);
  expect(main).toContain('label: "Check for Updates…"');
  expect(main).toMatch(/role: "about"[\s\S]{0,300}Check for Updates…/);
  expect(main).toContain("CHIEF_NO_UPDATE_CHECK");
  expect(main).toContain("CHIEF_UPDATE_URL");
  expect(main).toContain("downloadDmg");
  expect(main).not.toContain("autoUpdater");
});
