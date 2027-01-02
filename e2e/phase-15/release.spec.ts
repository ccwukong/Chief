import { execSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { parse } from "yaml";
import { expect, ROOT_DIR, test } from "../helpers";

/** Mean luminance and dark-pixel share of an 8-bit truecolour PNG (as Chromium writes), with no dependency. */
function pngLuminance(file: string): { width: number; height: number; mean: number; darkShare: number } {
  const png = readFileSync(file);
  let at = 8, width = 0, height = 0, depth = 0, color = 0, interlace = 0;
  const idat: Buffer[] = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString("ascii", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      depth = data[8]; color = data[9]; interlace = data[12];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    at += 12 + len;
  }
  expect({ depth, interlace }, "an 8-bit, non-interlaced PNG").toEqual({ depth: 8, interlace: 0 });
  const channels = color === 6 ? 4 : color === 2 ? 3 : color === 4 ? 2 : 1;
  if (![0, 2, 4, 6].includes(color)) throw new Error(`unsupported PNG colour type ${color}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[y * stride + x - channels] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? px[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const guessed = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const predicted = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? guessed : 0;
      px[y * stride + x] = (line[x] + predicted) & 0xff;
    }
  }
  let sum = 0, dark = 0;
  for (let i = 0; i < width * height; i++) {
    const o = i * channels;
    const grey = channels <= 2 ? px[o] : 0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2];
    sum += grey;
    if (grey < 60) dark++;
  }
  return { width, height, mean: sum / (width * height), darkShare: dark / (width * height) };
}

/** Tasks 15.16, 15.26: `desktop.yml` is read rather than run; each assertion fails if its step is dropped. */
const workflow = () => {
  const doc = parse(readFileSync(join(ROOT_DIR, ".github/workflows/desktop.yml"), "utf8"));
  return doc as { on: any; concurrency?: any; permissions?: any; jobs: Record<string, { "runs-on": string; steps: any[] }> };
};
const runs = (job: { steps: any[] }) => job.steps.filter((s) => typeof s.run === "string").map((s) => String(s.run));

test("E15.16-1 the desktop .dmg is built by the workflow and verified before it is uploaded", () => {
  const wf = workflow();

  expect(wf.on.push.branches).toEqual(["main"]);
  expect(wf.on).toHaveProperty("workflow_dispatch");
  expect(wf.concurrency).toBeTruthy();
  expect(wf.concurrency["cancel-in-progress"]).toBe(true);
  expect(wf.permissions.contents).toBe("read");

  const job = Object.entries(wf.jobs).find(([name]) => name === "dmg")![1];
// codesign and hdiutil need macOS.
  expect(job["runs-on"]).toMatch(/^macos/);
  expect(job.steps.some((s) => s.uses === "actions/checkout@v4")).toBe(true);
  expect(job.steps.some((s) => s.uses === "actions/setup-node@v4")).toBe(true);

  const r = runs(job).join("\n");
// `npm ci` does not always download the Electron binary.
  expect(r).toContain("npm ci");
  expect(r).toContain("node_modules/electron/install.js");
  expect(r).toContain("npm run check");
  expect(r).toContain("npm run build:desktop");

  const verify = job.steps.find((s) => /verify/i.test(s.name ?? ""));
  expect(verify, "a verification step").toBeTruthy();
  expect(verify!.run).toContain("plutil -lint");
  expect(verify!.run).toContain('test -f "$app/Contents/Resources/server/chief.mjs"');
  expect(verify!.run).toContain("codesign --verify --deep --strict");
  expect(verify!.run).toContain("Signature=adhoc");
  expect(verify!.run).toContain("hdiutil attach dist/chief.dmg");
  expect(verify!.run).toContain("shasum -a 256");

  const upload = job.steps.find((s) => String(s.uses ?? "").startsWith("actions/upload-artifact"));
  expect(upload, "an upload step").toBeTruthy();
  expect(String(upload!.with.path)).toContain("dist/chief-${{ needs.version.outputs.version }}-apple-silicon.dmg");
  expect(String(upload!.with.path)).toContain(".dmg.sha256");
  expect(upload!.with["if-no-files-found"]).toBe("error");
  const arch = job.steps.find((s) => /Apple silicon/i.test(s.name ?? ""));
  expect(arch, "an architecture check").toBeTruthy();
  expect(String(arch!.run)).toContain('uname -m');
  expect(String(arch!.run)).toContain("arm64");
});

/** Task 15.18: notices are generated into `dist/` from `package-lock.json`, so the build is run here. */
test("E15.18-1 the build generates the notices and ships them, and the tree has no list to maintain", async () => {
  expect(existsSync(join(ROOT_DIR, "THIRD-PARTY-NOTICES.md"))).toBe(false);
  expect(existsSync(join(ROOT_DIR, "NOTICE"))).toBe(false);

  // Not `npm run build`: that builds the web UI again, which empties packages/web/dist under other workers' pages (a reload got
  // "not found", seen twice as E15.126-1). Global setup has built it from the current sources.
  execSync("npm run build --workspace chief && npm run build --workspace desktop", { cwd: ROOT_DIR, stdio: "pipe" });
  const files = ["LICENSE", "THIRD-PARTY-NOTICES.md"];
  for (const f of files) {
    expect(existsSync(join(ROOT_DIR, "dist", f)), `dist/${f}`).toBe(true);
    expect(readFileSync(join(ROOT_DIR, "dist", f), "utf8").length, `dist/${f} is not empty`).toBeGreaterThan(100);
  }
// The app ships the whole server folder.
  for (const f of files) {
    expect(existsSync(join(ROOT_DIR, "dist/desktop/server", f)), `staged ${f}`).toBe(true);
    expect(readFileSync(join(ROOT_DIR, "dist/desktop/server", f), "utf8"), f).toBe(readFileSync(join(ROOT_DIR, "dist", f), "utf8"));
  }

  const notices = readFileSync(join(ROOT_DIR, "dist/THIRD-PARTY-NOTICES.md"), "utf8");
  const lock = JSON.parse(readFileSync(join(ROOT_DIR, "package-lock.json"), "utf8"));
  const runtime = Object.entries(lock.packages as Record<string, any>).filter(([p, m]) => p.startsWith("node_modules/") && !m.dev && !m.link);
  expect(runtime.length).toBeGreaterThan(50);
  for (const [path, meta] of runtime.slice(0, 10)) {
    const name = meta.name ?? path.replace(/^.*node_modules\//, "");
    expect(notices, `${name}@${meta.version}`).toContain(`\`${name}\` | ${meta.version}`);
  }
// The React Flow credit lives here now that the canvas badge is hidden (E15.9-1).
  expect(notices).toContain("`@xyflow/react`");
  expect(notices).toContain("`@xyflow/system`");
  expect(notices).toMatch(/### \d+\. MIT/);
  expect(notices).toContain("Permission is hereby granted, free of charge");
});

test("E15.19-1 every screenshot the README shows exists and is shown, and the dark-theme one is dark", () => {
  const readme = readFileSync(join(ROOT_DIR, "README.md"), "utf8");
// Each picture is a link around an image, so it appears twice in the markdown.
  const shown = [...new Set([...readme.matchAll(/\]\(docs\/screenshots\/([a-z-]+\.png)\)/g)].map((m) => m[1]))];
  for (const name of ["designer.png", "run-gate.png", "runs.png", "schedules.png", "settings.png"]) expect(shown, name).toContain(name);
  for (const name of shown) {
    const file = join(ROOT_DIR, "docs/screenshots", name);
    expect(existsSync(file), `docs/screenshots/${name}`).toBe(true);
    expect(readFileSync(file).length, name).toBeGreaterThan(20_000);
  }
  const files = readdirSync(join(ROOT_DIR, "docs/screenshots")).filter((f) => f.endsWith(".png"));
  expect(files.filter((f) => !shown.includes(f)), "screenshots the README does not show").toEqual([]);

// The light run list measures ~247 mean luminance; a dark frame cannot.
  expect(readme).toContain("in the dark theme");
// The page itself (ccwukong/chief-site) checks which screenshot it shows; here only the file is checked.
  const dark = pngLuminance(join(ROOT_DIR, "docs/screenshots/run-dark.png"));
  expect({ width: dark.width, height: dark.height }, "the same 1360×860 frame as the others, at 2x").toEqual({ width: 2720, height: 1720 });
  expect(dark.mean, "the dark screenshot's mean luminance").toBeLessThan(110);
  expect(dark.darkShare, "most of the dark screenshot is dark").toBeGreaterThan(0.5);
// The caption names a run in the panel over the list.
  const tool = readFileSync(join(ROOT_DIR, "e2e/tools/take-screenshots.mjs"), "utf8");
  expect(tool).toContain('[data-testid="run-panel-body"]');
// A PNG cannot be inspected for paths, so check the tool masks every path field and fails rather than publish one.
  for (const masked of ['[data-testid="setting-${name}-path"]', '[data-testid="mcp-command-line-${name}"]', "[data-testid=\"wf-base-dir\"]"]) {
    expect(tool, `the tool masks ${masked}`).toContain(masked);
  }
  expect(tool, "and refuses to publish a picture that still has one").toContain("would publish a machine path");
  expect(tool, "over the real home folder").toContain("homedir()");
  const light = pngLuminance(join(ROOT_DIR, "docs/screenshots/runs.png"));
  expect(light.mean, "the run list is the light theme").toBeGreaterThan(200);
});

test("E15.21-1 a build publishes the .dmg as a public release asset, and the changelog records the versions", () => {
  const wf = parse(readFileSync(join(ROOT_DIR, ".github/workflows/desktop.yml"), "utf8")) as {
    jobs: Record<string, { needs?: string; permissions?: Record<string, string>; steps: any[] }>;
  };
  const release = Object.entries(wf.jobs).find(([name]) => name === "release")?.[1];
  expect(release, "a release job").toBeTruthy();
  expect(JSON.stringify(release!.needs)).toContain("dmg");
  expect(release!.permissions).toEqual({ contents: "write" });
  const run = release!.steps.map((s) => String(s.run ?? "")).join("\n");
  const uses = release!.steps.map((s) => String(s.uses ?? ""));
  expect(uses.some((u) => u.includes("actions/download-artifact"))).toBe(true);
  expect(run).toContain("shasum -a 256 -c");
// E15.26-2 checks the asset name.
  expect(run).toContain("gh release create");
  expect(run).toContain("gh release upload");
  expect(run).toContain("--notes-file notes.md");
  const env = release!.steps.map((x) => String(x.env?.VERSION ?? "")).join(" ");
  expect(env).toContain("needs.version.outputs.version");

  const log = readFileSync(join(ROOT_DIR, "CHANGELOG.md"), "utf8");
  const versions = [...log.matchAll(/^## \[([^\]]+)\](?: — (\d{4}-\d{2}-\d{2}))?/gm)].map((m) => ({ name: m[1], date: m[2] }));
  expect(versions[0].name, "Unreleased comes first").toBe("Unreleased");
  expect(versions[0].date).toBeUndefined();
  const current = JSON.parse(readFileSync(join(ROOT_DIR, "packages/desktop/package.json"), "utf8")).version;
  const released = versions.slice(1);
  expect(released.map((v) => v.name), "the version the app reports is in the log").toContain(current);
  const dates = released.map((v) => v.date ?? "");
  expect(dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), "every version is dated").toBe(true);
  expect([...dates].sort().reverse(), "newest first").toEqual(dates);
  for (const section of ["### Added", "### Changed", "### Fixed"]) expect(log, section).toContain(section);
  expect(readFileSync(join(ROOT_DIR, "README.md"), "utf8")).toContain("CHANGELOG.md");
});

/** Task 15.26: a push to main builds only when the manifest's version is higher than the newest `v*` tag. */
test("E15.26-1 a push to main builds the app only when the manifest's version is higher than the newest tag", () => {
  const wf = workflow();
  expect((wf.on as any).push.branches).toEqual(["main"]);
  expect((wf.on as any).push.tags, "a tag is created by the workflow, so it cannot be its own trigger").toBeUndefined();
  expect(wf.on).toHaveProperty("workflow_dispatch");
  expect((wf.on as any).workflow_dispatch.inputs).toHaveProperty("version");

  const decide = (wf.jobs as any).version;
  expect(decide, "a version job").toBeTruthy();
  expect(decide["runs-on"]).toMatch(/^ubuntu/);
  expect(decide.outputs.build).toBeTruthy();
  expect(decide.outputs.version).toBeTruthy();
  const d = runs(decide).join("\n");
// Newest tag is version-sorted, not lexicographic.
  expect(d).toContain("packages/desktop/package.json");
  expect(d).toContain("git tag --list 'v*' --sort=-v:refname");
  expect(d).toContain("releases/tags/");
// Compared number by number: a string comparison ranks 0.9.0 above 0.10.0.
  expect(d).toContain("parseInt");
  expect(d).toContain("::notice title=No new version");

  expect((wf.jobs as any).dmg.if).toContain("needs.version.outputs.build == 'true'");
// `always()`: when the tag already exists the `tag` job is skipped, which would otherwise suppress the rebuild and publish.
  expect((wf.jobs as any).dmg.if).toContain("always()");
  const rel = (wf.jobs as any).release;
  expect(rel.if, "the publish runs after a rebuild of an existing tag").toContain("always()");
// `dmg.result` is what says the build made an artifact.
  expect(rel.if).toContain("needs.dmg.result == 'success'");
  expect((wf.jobs as any).dmg.needs).toContain("version");
  const tag = (wf.jobs as any).tag;
  expect(tag, "a tag job").toBeTruthy();
  expect(tag.permissions).toEqual({ contents: "write" });
  expect(runs(tag).join("\n")).toContain("git push origin");
  const writers = Object.entries(wf.jobs as Record<string, any>).filter(([, j]) => j.permissions?.contents === "write").map(([name]) => name).sort();
  expect(writers).toEqual(["release", "tag"]);
  expect((wf.jobs as any).dmg.permissions).toBeUndefined();
  expect((wf.jobs as any).dmg.environment, "no approval gate: raising the version is the decision").toBeUndefined();
// A tag without a release is retried (a build may have failed after tagging).
  expect(d).toContain("has no release");
});
test("E15.26-2 the download is named for its version and the Mac it is for, and old releases are pruned by hand", () => {
  const wf = workflow();
  const build = runs((wf.jobs as any).dmg).join("\n");
  const release = runs((wf.jobs as any).release).join("\n");
  const all = build + "\n" + release;

  expect(all).toContain("chief-${VERSION}-apple-silicon.dmg");
  expect(all, "no -latest asset").not.toMatch(/latest\.dmg/);
// The checksum names the same file, so `shasum -a 256 -c` verifies a copy in any folder.
  expect(build).toContain('"$asset.sha256"');
  expect(release).toContain("shasum -a 256 -c");

  expect(release).toContain('gh release create "$TAG"');
  expect(release).toContain("--title");
  expect(release).toContain("Chief ${VERSION}");
  expect(release).toContain("notes.md");
  expect(release).toContain("CHANGELOG.md");
  expect(release.split("\n").filter((l) => l.trim().startsWith("gh release delete"))).toEqual([]);
  expect(release).toContain("gh release delete <tag>");

// The landing page's link is checked in ccwukong/chief-site.
  expect(readFileSync(join(ROOT_DIR, "README.md"), "utf8")).toContain("https://github.com/ccwukong/chief/releases");
  expect(release, "no rolling `latest` asset").not.toContain("latest.dmg");
});

test("E15.28-1 no release asset is named after arm64: the file is chief-<version>-apple-silicon.dmg", () => {
  const wf = workflow();
  const assetNames = ["dmg", "release"].flatMap((job) =>
    (runs((wf.jobs as any)[job]).join("\n").match(/chief-[^\s"`']*\.dmg(?:\.sha256)?/g) ?? []),
  );
  expect(assetNames.length).toBeGreaterThan(0);
  for (const name of assetNames) {
    expect(name, `${name} is the versioned, Apple-silicon name`).toMatch(/^chief-(\$\{VERSION\}|<version>)-apple-silicon\.dmg(\.sha256)?$/);
    expect(name, `${name} is not named after arm64`).not.toContain("arm64");
  }

  const arch = (wf.jobs as any).dmg.steps.find((s: any) => /Apple silicon/i.test(s.name ?? ""));
  expect(arch, "an architecture check").toBeTruthy();
  expect(String(arch.run)).toContain('"arm64"');
  expect(String(arch.run)).toContain("uname -m");
  expect(runs((wf.jobs as any).dmg).join("\n")).toContain('case "$asset" in *arm64*)');

  for (const file of ["README.md", "docs/desktop.md"]) {
    expect(readFileSync(join(ROOT_DIR, file), "utf8"), file).toContain("Apple silicon");
  }
});


/** Task 15.29: tally commits ignore `downloads.json` by path in `ci.yml` and `desktop.yml`, not only by `[skip ci]`. */
test("E15.29-6 a tally commit keeps the ledger current, says [skip ci], and starts neither CI nor a build", () => {
  const tally = parse(readFileSync(join(ROOT_DIR, ".github/workflows/downloads.yml"), "utf8")) as {
    on: any; permissions: Record<string, string>; jobs: Record<string, { "runs-on": string; steps: any[] }>;
  };
  expect(tally.on.schedule?.[0]?.cron).toBeTruthy();
  expect(tally.on.release?.types).toEqual(["published"]);
  expect(tally.on).toHaveProperty("workflow_dispatch");
// A release published with the workflow's own token does not fire `release:`; chaining on `desktop` completing does.
  expect(tally.on.workflow_run?.workflows, "chained from the desktop workflow").toContain("desktop");
  expect(tally.on.workflow_run.types).toEqual(["completed"]);
  expect(tally.permissions).toEqual({ contents: "write" });
  const job = Object.values(tally.jobs)[0];
  expect(job["runs-on"]).toMatch(/^ubuntu/);
  const run = job.steps.map((s) => String(s.run ?? "")).join("\n");
  expect(run).toContain("gh api");
  expect(run).toContain("scripts/download-tally.mjs");
  expect(run).toContain("git diff --quiet -- downloads.json");
  expect(run).toContain("[skip ci]");
  expect(run).toContain("git push");
// Bookkeeping must not turn the repository red.
  expect(run).toContain("::notice");
// Same for a push refused by branch protection (`GH006`).
  expect(run, "a refused push is a notice").toMatch(/if ! git push[\s\S]*::notice[\s\S]*?exit 0/);

  for (const file of ["ci.yml", "desktop.yml"]) {
    const wf = parse(readFileSync(join(ROOT_DIR, ".github/workflows", file), "utf8")) as { on: any };
    expect(wf.on.push["paths-ignore"], `${file} ignores the ledger`).toContain("downloads.json");
  }
  const desktop = parse(readFileSync(join(ROOT_DIR, ".github/workflows/desktop.yml"), "utf8")) as { jobs: Record<string, any> };
  expect(desktop.jobs.version).toBeTruthy();

  expect(existsSync(join(ROOT_DIR, ".github/workflows/pages.yml")), "no Pages workflow left here").toBe(false);
  expect(readFileSync(join(ROOT_DIR, "docs/desktop.md"), "utf8")).toContain("gh workflow run downloads");
});

/** Task 15.30: push-only workflows cannot be started when pushes stop producing runs. */
test("E15.30-1 the CI gate and the app build can both be started by hand", () => {
  const ci = parse(readFileSync(join(ROOT_DIR, ".github/workflows/ci.yml"), "utf8")) as { on: any };
  const desktop = workflow();
// `workflow_dispatch` is what `gh workflow run <name>` needs.
  expect(Object.keys(ci.on)).toContain("workflow_dispatch");
  expect(Object.keys(desktop.on)).toContain("workflow_dispatch");
  expect(ci.on.push.branches).toContain("main");
  expect(desktop.on.push.branches).toContain("main");
  expect(Object.keys(desktop.on.workflow_dispatch.inputs)).toContain("version");
  for (const file of ["ci.yml", "desktop.yml"]) {
    const source = readFileSync(join(ROOT_DIR, ".github/workflows", file), "utf8");
    expect(source, file).toMatch(/gh workflow run|workflow_dispatch/);
  }
});

test("E15.50-1 main takes squash and merge only, and a pull request branch is rebased rather than merged", () => {
// The merge settings need an admin token to read; check the repository's own side instead.
  const agents = readFileSync(join(ROOT_DIR, "AGENTS.md"), "utf8");
  const contributing = readFileSync(join(ROOT_DIR, "CONTRIBUTING.md"), "utf8");
  for (const [name, text] of [["AGENTS.md", agents], ["CONTRIBUTING.md", contributing]] as const) {
    expect(text, `${name} says which merge method`).toMatch(/squash and merge/i);
    expect(text, `${name} says merge commits are off`).toMatch(/merge commit/i);
    expect(text, `${name} says to rebase`).toMatch(/rebas/i);
    expect(text, `${name} says main is linear`).toMatch(/linear history/i);
    expect(text, `${name} says the pull request title becomes the commit`).toMatch(/title/i);
  }

  const dir = join(ROOT_DIR, ".github/workflows");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))) {
    const text = readFileSync(join(dir, file), "utf8");
    expect(text, `${file} does not merge pull requests`).not.toMatch(/gh pr merge/);
    expect(text, `${file} does not ask for a merge commit`).not.toMatch(/--merge\b|--rebase\b/);
  }
});

test("E15.51-1 the suite's own environment is built and the two reds it hid are checked", () => {
// `npm run install:cli` (E15.37-1) and `chief` itself (E11.6-1) need the full bundle in the e2e job.
  const ci = readFileSync(join(ROOT_DIR, ".github/workflows/ci.yml"), "utf8");
  const at = ci.indexOf("\n  e2e:");
  expect(at, "the workflow still has an e2e job").toBeGreaterThan(0);
  const e2eJob = ci.slice(at);
  expect(e2eJob, "the e2e job builds the bundle, not only the UI").toMatch(/- run: npm run build$/m);
  expect(JSON.parse(readFileSync(join(ROOT_DIR, "package.json"), "utf8")).scripts.build, "build includes the CLI bundle").toContain("workspace chief");

// `preventScrolling={false}` alone is not enough: the zoom handler calls preventDefault first.
  const diagram = readFileSync(join(ROOT_DIR, "packages/web/src/run-diagram.tsx"), "utf8");
  expect(diagram).toContain("zoomOnScroll={false}");
  expect(diagram).toContain("preventScrolling={false}");
  expect(diagram, "dragging still pans").toContain("panOnDrag");

// A button whose action waits on the server shows a spinner (E9.41-3).
  const designer = readFileSync(join(ROOT_DIR, "packages/web/src/pages/designer.tsx"), "utf8");
  const clone = designer.slice(designer.indexOf('data-testid="btn-clone"') - 60, designer.indexOf('data-testid="btn-clone"') + 40);
  expect(clone, "Clone is an AsyncButton").toContain("AsyncButton");
});

test("E15.52-1 the e2e suite runs on a pull request or by hand, never on a push to main", () => {
// Squash-merge (15.50) means `main` gets exactly what the PR's suite ran; a direct push is verified via `gh workflow run ci`.
  const ci = parse(readFileSync(join(ROOT_DIR, ".github/workflows/ci.yml"), "utf8")) as {
    on: any;
    jobs: Record<string, { if?: string; "runs-on": string; steps: { run?: string }[] }>;
  };
  const suite = Object.values(ci.jobs).filter((j) => j.steps.some((s) => String(s.run ?? "").includes("npx playwright test")));
  expect(suite.length, "one job runs the suite").toBe(1);
  const e2e = suite[0] as { if?: string };
  expect(e2e.if, "the suite is conditioned").toBeTruthy();
  expect(e2e.if).toContain("pull_request");
  for (const branch of String(e2e.if).split("||")) expect(branch, "no branch of the condition is a push").not.toContain("push");

  const check = Object.values(ci.jobs).find((j) => j.steps.some((s) => String(s.run ?? "").includes("npm run check")))!;
  expect(check, "a job runs the check").toBeTruthy();
  expect(check.if, "the check has no condition, so it runs on a push").toBeUndefined();
  expect(ci.on.push.branches).toContain("main");

  expect(Object.keys(workflow().on)).toContain("push");

  const agents = readFileSync(join(ROOT_DIR, "AGENTS.md"), "utf8");
  expect(agents, "AGENTS.md states when the suite runs").toMatch(/e2e suite on a pull request or by hand/i);
});

test("E15.110-1 a manual workflow start does not run the e2e suite unless it asks", () => {
  const ci = parse(readFileSync(join(ROOT_DIR, ".github/workflows/ci.yml"), "utf8")) as {
    on: any;
    jobs: Record<string, { if?: string; steps: { run?: string }[] }>;
  };
  const suite = Object.values(ci.jobs).find((j) => j.steps.some((s) => String(s.run ?? "").includes("npx playwright test")))!;
  expect(suite, "the suite job exists").toBeTruthy();
  expect(suite.if, "a manual start needs the flag").toContain("inputs.e2e");
  expect(String(suite.if), "and `workflow_dispatch` alone is not enough").not.toMatch(/event_name == 'workflow_dispatch'/);
  expect(String(suite.if), "a pull request still runs it").toContain("pull_request");
  const dispatch = ci.on.workflow_dispatch;
  expect(dispatch?.inputs?.e2e?.default, "the flag defaults to false").toBe(false);
  expect(dispatch?.inputs?.e2e?.type, "and is a boolean, so it is passed as -f e2e=true").toBe("boolean");
  const check = Object.values(ci.jobs).find((j) => j.steps.some((s) => String(s.run ?? "").includes("npm run check")))!;
  expect(check.if, "the check has no condition").toBeUndefined();
  expect(ci.on.push.branches).toContain("main");
});

test("E15.53-1 the e2e suite is opt-in: it runs when the user asks, not after every change", () => {
  const agents = readFileSync(join(ROOT_DIR, "AGENTS.md"), "utf8");
// Flatten whitespace: the sentence matters, not where the line wraps.
  const step4 = agents.slice(agents.indexOf("4. **Do not run the e2e suite"), agents.indexOf("5. **Do not move on with a red case")).replace(/\s+/g, " ");
  expect(step4, "step 4 is the opt-in rule").not.toBe("");
  expect(step4).toMatch(/when the user asks/i);
  expect(step4).toMatch(/by default/i);
  expect(step4, "the reporting duty survives").toMatch(/Phase results/i);
  expect(step4, "a report says what was not run").toMatch(/which cases were run/i);
  expect(step4, "a manual workflow start is not a way round the rule").toMatch(/gh workflow run ci/i);
  expect(step4).toMatch(/-f e2e=true/);
  expect(agents).not.toMatch(/Run only the e2e cases that the change touches/);

  const plan = readFileSync(join(ROOT_DIR, "docs/e2e-test-plan.md"), "utf8");
  expect(plan).toContain("plan-coverage");
});

test("E15.54-1 the installer script fetches the published release, proves it, and needs no flag cleared afterwards", () => {
// `curl` does not set com.apple.quarantine, so Gatekeeper never checks the download.
  const script = readFileSync(join(ROOT_DIR, "scripts/install-app.sh"), "utf8");
  const flow = script.replace(/^\s*#.*$/gm, "");
  expect(script).toContain('chief-$VERSION-apple-silicon.dmg');
  expect(script).toContain("/releases/latest");
  expect(flow).toContain("shasum -a 256 -c");
  expect(script).toMatch(/no \.sha256 for .*refusing to install/);
// `hdiutil attach -mountpoint` fails on macOS 26 with "Device not configured".
  expect(flow).toContain("diskutil image attach");
  expect(flow.indexOf("diskutil image attach")).toBeLessThan(flow.indexOf("hdiutil attach"));
  expect(flow).toContain('quit app id "dev.chief.app"');
// The bundle is Chief.app from 0.5.0 (15.136); an upgrade replaces either spelling.
  expect(flow).toContain('rm -rf "$DEST/Chief.app" "$DEST/chief.app"');
  expect(flow).toMatch(/grep -ix 'chief\\.app'/);
  expect(script).toMatch(/still running; quit it/);
// The only xattr calls are a read (`-p`) and the text of a `say` for the person to run.
  expect(flow).not.toMatch(/^\s*xattr\s+-d/m);
  expect(script).toMatch(/carries the quarantine flag/);
  expect(script).toMatch(/arm64/);
  expect(script).toMatch(/unknown option/);
});

test("E15.58-1 a server's slug is turned into the name its CLI knows, for sign-in, sign-out and remove", async ({ chief }) => {
// The CLI needs its own name (`claude.ai Google Docs`), not chief's slug (`google-docs`).
  const srv = await chief.serve();
  try {
    const seed = spawnSync(process.execPath, ["-e", `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(join(chief.home, "chief.db"))});
      db.prepare("INSERT INTO agent__mcp_servers (adapter, folder, name, source, config_json, updated_at) VALUES (?,?,?,?,?,?)")
        .run("claude-code", ${JSON.stringify(chief.dir)}, "google-docs", "discovered", JSON.stringify({ cli_name: "claude.ai Google Docs", status: "needs-auth" }), new Date().toISOString());
      db.prepare("INSERT INTO agent__mcp_servers (adapter, folder, name, source, config_json, updated_at) VALUES (?,?,?,?,?,?)")
        .run("claude-code", ${JSON.stringify(chief.dir)}, "flag-row", "discovered", JSON.stringify({ cli_name: "--dangerous", status: "needs-auth" }), new Date().toISOString());
    `], { encoding: "utf8" });
    expect(seed.status, seed.stderr).toBe(0);

// The CLI's own name, as one argv element (no shell, no quoting).
    const login = await srv.api("POST", "/api/mcp/auth", { adapter: "claude-code", action: "login", name: "google-docs", dryRun: true });
    expect(login.body.command, "the CLI's own name, not the slug").toContain("claude.ai Google Docs");
    expect(login.body.command).not.toMatch(/mcp login google-docs/);
    const out = await srv.api("POST", "/api/mcp/auth", { adapter: "claude-code", action: "logout", name: "google-docs", dryRun: true });
    expect(out.body.command).toContain("claude.ai Google Docs");
    const rm = await srv.api("POST", "/api/mcp/apply", { adapter: "claude-code", action: "remove", name: "google-docs", dryRun: true });
    expect(rm.body.command).toContain("claude.ai Google Docs");

    const flag = await srv.api("POST", "/api/mcp/auth", { adapter: "claude-code", action: "login", name: "flag-row", dryRun: true });
    expect(flag.body.command, "the slug is used instead of a name starting with a dash").toContain("mcp login flag-row");

    const unknown = await srv.api("POST", "/api/mcp/auth", { adapter: "claude-code", action: "login", name: "slack", dryRun: true });
    expect(unknown.body.command).toContain("mcp login slack");
  } finally { await srv.stop(); }
});

test("E15.59-1 a sign-in is only reported done when the CLI's own list changed, and runs in the server's folder", async ({ chief }) => {
// The CLI prints "No MCP server named …" and exits 0, so the exit code is not the answer; this fake does the same.
  const fake = join(chief.dir, "refusing-claude.sh");
  writeFileSync(fake, "#!/bin/sh\necho 'No MCP server named \"github\". Configured servers: none'\nexit 0\n", { mode: 0o755 });
  const srv = await chief.serve({ env: { CHIEF_CLAUDE_BIN: fake } });
  try {
    const seed = spawnSync(process.execPath, ["-e", `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(join(chief.home, "chief.db"))});
      const now = new Date().toISOString();
      const put = db.prepare("INSERT INTO agent__mcp_servers (adapter, folder, name, source, config_json, updated_at) VALUES (?,?,?,?,?,?)");
      put.run("claude-code", ${JSON.stringify(chief.dir)}, "google-docs", "discovered", JSON.stringify({ cli_name: "claude.ai Google Docs", status: "needs-auth", scope: "connector" }), now);
      put.run("claude-code", ${JSON.stringify(chief.dir)}, "github", "discovered", JSON.stringify({ cli_name: "github", status: "failed", scope: "config" }), now);
    `], { encoding: "utf8" });
    expect(seed.status, seed.stderr).toBe(0);

// A connector is account-level and not in the CLI's list.
    const connector = await srv.api("POST", "/api/mcp/auth", { adapter: "claude-code", action: "login", name: "google-docs" });
    expect(connector.status).toBe(409);
    expect(String(connector.body.error)).toMatch(/connector of your Claude account/);

// The refusal arrives with exit code 0 and must still be reported as failed.
    const started = await srv.api("POST", "/api/mcp/auth", { adapter: "claude-code", action: "login", name: "github" });
    expect([200, 202]).toContain(started.status);
    const id = String(started.body.id);
    let flow: any = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      flow = (await srv.api("GET", `/api/mcp/auth/${id}`)).body;
      if (flow?.finishedAt) break;
    }
    expect(flow?.status, JSON.stringify(flow)).toBe("failed");
    expect(String(flow?.error)).toMatch(/No MCP server named|nothing changed/);
  } finally { await srv.stop(); }
});

test("E15.63-1 a connector is signed in at the account, so the card links there and chief offers no command for it", () => {
// A claude.ai connector is not in the CLI's configuration, so it can only be signed in at the account's page.
  const section = readFileSync(join(ROOT_DIR, "packages/web/src/pages/mcp-section.tsx"), "utf8");
  expect(section).toContain("https://claude.ai/customize/connectors");
  const link = section.slice(section.indexOf("settings-mcp-connectors-link"), section.indexOf("settings-mcp-connectors-link") + 400);
  expect(link).toContain('target="_blank"');
  expect(link).toContain('rel="noreferrer"');
  expect(link, "it says what the link is for: authenticating connections").toMatch(/authenticate them at claude\.ai/i);

  const guide = readFileSync(join(ROOT_DIR, "packages/web/src/mcp-guide.ts"), "utf8");
  expect(guide).toMatch(/connector[^"]*authenticated per connector at claude\.ai\/customize\/connectors/i);

  const claude = readFileSync(join(ROOT_DIR, "packages/chief/src/adapters/claude-code.ts"), "utf8");
  expect(claude).toContain('"mcp", "login"');
  expect(claude).toContain("--no-browser");
});

test("E15.68-1 shadcn's token names resolve onto chief's own palette, and the brand colour is not shadcn's accent", () => {
// Alias shadcn's token names onto chief's tokens rather than define a second palette (E15.8-3).
  const css = readFileSync(join(ROOT_DIR, "packages/web/src/styles.css"), "utf8");
  const root = css.slice(css.lastIndexOf("\n:root {"));
  for (const token of ["background", "foreground", "card", "popover", "primary", "secondary", "muted", "accent", "destructive", "border", "input", "ring"]) {
    const line = new RegExp(`--${token}:\\s*([^;]+);`).exec(root);
    expect(line, `--${token} is defined`).toBeTruthy();
    const value = line![1].trim();
    if (value.startsWith("var(--")) expect(css, `--${token} -> ${value} resolves`).toContain(`--${value.slice(6, -1)}:`);
  }
// The neutral primary (15.83) removed `--brand`.
  expect(css).not.toContain("--brand:");
  expect(/--accent:\s*var\(--color-slate-100\)/.test(root), "accent is a quiet surface").toBe(true);
  const app = readFileSync(join(ROOT_DIR, "packages/web/src/app.tsx"), "utf8");
  expect(app).toMatch(/bg-accent\b/);
  expect(app).not.toMatch(/\b(bg|text|border)-brand\b/);
  expect(readFileSync(join(ROOT_DIR, "packages/web/src/lib/utils.ts"), "utf8")).toContain("twMerge");
});

test("E15.140-1 the README has a GitHub Actions badge for every workflow, and none for a workflow that is gone", () => {
  const readme = readFileSync(join(ROOT_DIR, "README.md"), "utf8");
  const files = readdirSync(join(ROOT_DIR, ".github/workflows")).filter((f) => f.endsWith(".yml")).sort();
  const base = "https://github.com/ccwukong/chief/actions/workflows/";
  const badged = [...readme.matchAll(/\[!\[[^\]]*\]\(https:\/\/github\.com\/ccwukong\/chief\/actions\/workflows\/([^/]+)\/badge\.svg[^)]*\)\]\(([^)]+)\)/g)];
  expect(badged.map((m) => m[1]).sort(), "one badge per workflow file").toEqual(files);
  for (const [, file, link] of badged) expect(link, `${file}'s badge links to its runs`).toBe(base + file);
});
