/**
 * Finding a newer chief and downloading its .dmg. No Electron imports. Electron's `autoUpdater`
 * (Squirrel.Mac) needs a Developer ID signature and chief is signed ad hoc, so the installer is opened instead.
 * The check is documented as chief's one own network request; `CHIEF_NO_UPDATE_CHECK=1` disables it.
 */

export interface Release {
  /** Without the `v`, e.g. "0.2.3". */
  version: string;
  /** e.g. "v0.2.3". */
  tag: string;
  page: string;
  dmg: string | null;
  dmgName: string | null;
  /** ISO 8601. */
  published: string | null;
}

/** One release per version tag; the installer is named for it (15.26). */
const API = "https://api.github.com/repos/ccwukong/chief/releases";
const DMG = /^chief-(.+)-apple-silicon\.dmg$/;

/** Numeric parts, so `0.10.0` beats `0.9.0`. */
export const parts = (v: string): number[] => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [];
};

/** An unparseable version is never newer. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  if (x.length !== 3 || y.length !== 3) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** GitHub's order is not trusted. Drafts, prereleases and non-`v<x.y.z>` tags (the old rolling `latest`) are skipped. */
export function newestRelease(json: unknown): Release | null {
  if (!Array.isArray(json)) return null;
  let best: Release | null = null;
  for (const r of json) {
    if (!r || typeof r !== "object") continue;
    const rel = r as Record<string, any>;
    if (rel.draft || rel.prerelease) continue;
    const tag = typeof rel.tag_name === "string" ? rel.tag_name.trim() : "";
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) continue;
    const version = tag.slice(1);
    if (best && !isNewer(version, best.version)) continue;
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const dmg = assets.find((a: any) => a && typeof a.name === "string" && DMG.test(a.name));
    best = {
      version,
      tag,
      page: typeof rel.html_url === "string" ? rel.html_url : `https://github.com/ccwukong/chief/releases/tag/${tag}`,
      dmg: typeof dmg?.browser_download_url === "string" ? dmg.browser_download_url : null,
      dmgName: typeof dmg?.name === "string" ? dmg.name : null,
      published: typeof rel.published_at === "string" ? rel.published_at : null,
    };
  }
  return best;
}

/** `null` means there is nothing newer. */
export async function checkForUpdate(current: string, opts: { fetch?: typeof fetch; url?: string; timeoutMs?: number } = {}): Promise<Release | null> {
  const doFetch = opts.fetch ?? fetch;
  const res = await doFetch(opts.url ?? API, {
    // GitHub's API requires a User-Agent.
    headers: { accept: "application/vnd.github+json", "user-agent": "chief-desktop" },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for the release list`);
  const latest = newestRelease(await res.json());
  return latest && isNewer(latest.version, current) ? latest : null;
}

export interface DownloadState { title: string; detail: string; /** 0 to 100; null while the size is not known. */ percent: number | null }

const mb = (n: number) => (n / 1e6).toFixed(n < 10e6 ? 1 : 0);
const left = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s left` : `${Math.round(s / 60)} min left`);

/** What the download window says (26.17). The time left is given once there is a second of speed to judge it by. */
export function downloadState(version: string, got: number, total: number | null, elapsedMs: number): DownloadState {
  const title = `Downloading Chief ${version}`;
  if (!total) return { title, detail: got ? `${mb(got)} MB so far` : "Connecting to GitHub…", percent: null };
  const speed = got / (elapsedMs / 1000);
  const percent = Math.min(100, Math.floor((got / total) * 100));
  return { title, percent, detail: `${percent}% · ${mb(got)} of ${mb(total)} MB${elapsedMs >= 1000 && got > 0 && got < total ? ` · ${left((total - got) / speed)}` : ""}` };
}

/** Streams the ~130 MB image to `dir`; a partial download is deleted. */
export async function downloadDmg(
  release: Release,
  dir: string,
  opts: { fetch?: typeof fetch; onProgress?: (got: number, total: number | null) => void; signal?: AbortSignal } = {},
): Promise<{ path: string; name: string }> {
  if (!release.dmg || !release.dmgName) throw new Error(`release ${release.tag} has no .dmg to download`);
  const doFetch = opts.fetch ?? fetch;
  const res = await doFetch(release.dmg, { headers: { "user-agent": "chief-desktop" }, signal: opts.signal });
  if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
  const total = Number(res.headers.get("content-length")) || null;
  const { createWriteStream, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const path = join(dir, release.dmgName);
  const out = createWriteStream(path);
  let got = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      got += chunk.byteLength;
      opts.onProgress?.(got, total);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    rmSync(path, { force: true });
    throw e;
  }
  return { path, name: release.dmgName };
}
