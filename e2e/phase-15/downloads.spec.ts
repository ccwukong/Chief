import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, ROOT_DIR, test } from "../helpers";

// Task 15.29. Each case runs a copy of the script on its own temp ledger, offline, never touching the real downloads.json.
const tray = () => {
  // The script keeps its ledger one folder above itself, so the copy goes into `<tmp>/scripts/`.
  const dir = mkdtempSync(join(tmpdir(), "chief-tally-"));
  mkdirSync(join(dir, "scripts"));
  copyFileSync(join(ROOT_DIR, "scripts/download-tally.mjs"), join(dir, "scripts/download-tally.mjs"));
  writeFileSync(join(dir, "downloads.json"), JSON.stringify({ updated: null, total: 0, versions: {} }, null, 2));
  const run = (releases: unknown, extra: string[] = []) => {
    const file = join(dir, `releases-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(file, JSON.stringify(releases));
    const r = spawnSync(process.execPath, [join(dir, "scripts/download-tally.mjs"), ...extra, file], { encoding: "utf8" });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, ledger: JSON.parse(readFileSync(join(dir, "downloads.json"), "utf8")) };
  };
  return { dir, run, done: () => rmSync(dir, { recursive: true, force: true }) };
};
const release = (tag: string, count: number, name = `chief-${tag.replace(/^v/, "")}-apple-silicon.dmg`, more: object = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  assets: [{ name, download_count: count }],
  ...more,
});

test("E15.29-1 the tally records a version's downloads, and running it again changes nothing", () => {
  const t = tray();
  try {
    const first = t.run([release("v0.1.0", 30)]);
    expect(first.status).toBe(0);
    expect(first.ledger.total).toBe(30);
    expect(first.ledger.versions).toEqual({ "0.1.0": 30 });
    expect(first.out).toContain("tally: 1 versions, 30 downloads, +30 0.1.0");

    const again = t.run([release("v0.1.0", 30)]);
    expect(again.status).toBe(0);
    expect(again.ledger.total).toBe(30);
    expect(again.ledger.versions).toEqual({ "0.1.0": 30 });
    expect(again.out).toContain("+0");
  } finally {
    t.done();
  }
});

test("E15.29-2 pruning a release does not lower the total: the number is the maximum ever seen, per version", () => {
  const t = tray();
  try {
    t.run([release("v0.1.0", 30), release("v0.2.0", 12)]);
    expect(t.run([]).ledger.total).toBe(42);

    const after = t.run([release("v0.2.0", 5)]);
    expect(after.status).toBe(0);
    expect(after.ledger.versions).toEqual({ "0.2.0": 12, "0.1.0": 30 });
    expect(after.ledger.total).toBe(42);

    const grown = t.run([release("v0.2.0", 20), release("v0.3.0", 8)]);
    expect(grown.ledger.versions).toEqual({ "0.3.0": 8, "0.2.0": 20, "0.1.0": 30 });
    expect(grown.ledger.total).toBe(58);
  } finally {
    t.done();
  }
});

test("E15.29-3 only a published version's .dmg is counted: drafts, prereleases, checksums and other tags are not", () => {
  const t = tray();
  try {
    const r = t.run([
      release("v0.1.0", 10),
      // A checksum is a second download of the same file, not another download of the app.
      { tag_name: "v0.1.0", draft: false, prerelease: false, assets: [{ name: "chief-0.1.0-apple-silicon.dmg.sha256", download_count: 900 }] },
      release("v0.2.0", 700, "chief-0.2.0-apple-silicon.dmg", { draft: true }),
      release("v0.3.0-rc.1", 600, "chief-0.3.0-rc.1-apple-silicon.dmg", { prerelease: true }),
      // The old rolling release is not a version, so it is not a row in the ledger.
      release("latest", 500, "chief-arm64.dmg"),
    ]);
    expect(r.status).toBe(0);
    expect(r.ledger.versions).toEqual({ "0.1.0": 10 });
    expect(r.ledger.total).toBe(10);

    // A tag without the `v` is the same version.
    const bare = t.run([release("0.1.0", 40)]);
    expect(bare.ledger.versions).toEqual({ "0.1.0": 40 });
  } finally {
    t.done();
  }
});

test("E15.29-4 --check writes nothing and exits 1 when the ledger is stale, 0 when it is current", () => {
  const t = tray();
  try {
    t.run([release("v0.1.0", 30)]);

    const current = t.run([release("v0.1.0", 30)], ["--check"]);
    expect(current.status, "up to date").toBe(0);

    const stale = t.run([release("v0.1.0", 55)], ["--check"]);
    expect(stale.status, "stale is a failure a person or a case can act on").toBe(1);
    expect(stale.out).toContain("stale");
    expect(stale.ledger.versions).toEqual({ "0.1.0": 30 });
    expect(stale.ledger.total).toBe(30);

    // A malformed answer is an error, not a zero: writing 0 over a good ledger cannot be undone.
    const file = join(t.dir, "bad.json");
    writeFileSync(file, JSON.stringify({ message: "Not Found" }));
    const bad = spawnSync(process.execPath, [join(t.dir, "scripts/download-tally.mjs"), file], { encoding: "utf8" });
    expect(bad.status).toBe(1);
    expect(`${bad.stdout}${bad.stderr}`).toContain("expected a JSON array");
    expect(JSON.parse(readFileSync(join(t.dir, "downloads.json"), "utf8")).total).toBe(30);
  } finally {
    t.done();
  }
});

