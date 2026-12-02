/**
 *   node scripts/build.ts            stage `dist/desktop/app/` (main process) and `dist/desktop/server/` (CLI bundle + migrations)
 *   node scripts/build.ts --package  stage, then `dist/Chief.app` (ad-hoc signed) and `dist/chief.dmg`
 * Requires `npm run build` first; the app runs the CLI bundle with `ELECTRON_RUN_AS_NODE=1`.
 */
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");
const root = resolve(pkg, "../..");
const dist = join(root, "dist");
const stage = join(dist, "desktop");
const bundle = join(dist, "chief.mjs");
if (!existsSync(bundle)) {
  console.error("dist/chief.mjs is missing. Run `npm run build` first (or `npm run build:desktop`, which does).");
  process.exit(1);
}
const version: string = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).version;
const electronVersion: string = JSON.parse(readFileSync(join(root, "node_modules/electron/package.json"), "utf8")).version;
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, "app"), { recursive: true });
await build({
  entryPoints: [join(pkg, "src/main.ts")], bundle: true, platform: "node", format: "cjs", target: "node22",
  outfile: join(stage, "app/main.cjs"), external: ["electron"], sourcemap: false,
});
writeFileSync(join(stage, "app/package.json"), JSON.stringify({ name: "chief", productName: "Chief", version, main: "main.cjs", description: "Chief for macOS", license: "Apache-2.0" }, null, 2) + "\n");
  cpSync(bundle, join(stage, "server/chief.mjs"));
  cpSync(join(dist, "migrations"), join(stage, "server/migrations"), { recursive: true });
  // Licence files ship in Contents/Resources/server/ (15.18).
  for (const name of ["LICENSE", "THIRD-PARTY-NOTICES.md"]) {
    if (existsSync(join(dist, name))) cpSync(join(dist, name), join(stage, "server", name));
  }
console.log(`staged ${stage} (app/main.cjs, server/chief.mjs, ${version})`);

interface Attachment {
  /** e.g. `/dev/disk5`; empty when `hdiutil info` names none. */
  device: string;
  /** e.g. `/Volumes/Chief — drag to Applications 1`; empty once released. */
  mount: string;
}

/**
 * `null` when not attached. Matched by image path, never by volume name: a second volume with the same
 * name mounts as `… 1`, and matching or detaching by name would hit the other disk.
 */
function attachment(image: string): Attachment | null {
  const info = spawnSync("hdiutil", ["info", "-plist"], { encoding: "utf8", timeout: 60_000 });
  if (info.status === 0) {
    const json = spawnSync("plutil", ["-convert", "json", "-o", "-", "-"], { encoding: "utf8", input: info.stdout ?? "", timeout: 60_000 });
    if (json.status === 0) {
      try {
        const parsed = JSON.parse(json.stdout || "{}") as {
          images?: { "image-path"?: string; "system-entities"?: { "dev-entry"?: string; "mount-point"?: string }[] }[];
        };
        const found = parsed.images?.find((i) => i["image-path"] === image);
        if (!found) return null;
        const entities = found["system-entities"] ?? [];
        const mounted = entities.find((e) => e["mount-point"]);
        return { device: entities[0]?.["dev-entry"] ?? mounted?.["dev-entry"] ?? "", mount: mounted?.["mount-point"] ?? "" };
      } catch {
        // Fall back to the text output below.
      }
    }
  }
  const blocks = (spawnSync("hdiutil", ["info"], { encoding: "utf8", timeout: 60_000 }).stdout ?? "").split(/^=+$/m);
  const block = blocks.find((b) => b.split("\n").some((l) => /^\s*image-path\s*:/.test(l) && l.slice(l.indexOf(":") + 1).trim() === image));
  if (!block) return null;
  return { device: /\/dev\/disk\d+/.exec(block)?.[0] ?? "", mount: /\/Volumes\/[^\t\n]+/.exec(block)?.[0].trim() ?? "" };
}

/** The volume was still being released; worth a retry. */
class TransientImageError extends Error {}

/**
 * `dist/chief.dmg`: Chief.app beside an `Applications` symlink, with the drag hint in the volume name and
 * the committed background picture. The Finder layout step needs a display session and may fail (CI).
 */
function makeDmg(): void {
  const app = join(dist, "Chief.app");
  const dmg = join(dist, "chief.dmg");
  // Window coordinates; assets/dmg-background.png is drawn for exactly these positions.
  const VOLUME = "Chief — drag to Applications";
  const WINDOW = { left: 200, top: 120, right: 800, bottom: 520 };
  const ICON_SIZE = 128;
  const CHIEF_AT = { x: 170, y: 190 };
  const APPLICATIONS_AT = { x: 460, y: 190 };
  const layout = join(stage, "dmg");
  rmSync(layout, { recursive: true, force: true });
  mkdirSync(join(layout, ".background"), { recursive: true });
  symlinkSync("/Applications", join(layout, "Applications"));
  // Finder's `.DS_Store` references the picture, so it must stay inside the image.
  const backgroundName = "dmg-background.png";
  const background = join(pkg, "assets", backgroundName);
  if (!existsSync(background)) throw new Error(`${background} is missing: the installer's background picture is a committed asset (docs/desktop.md).`);
  cpSync(background, join(layout, ".background", backgroundName));
  // `verbatimSymlinks`: a rewritten framework link invalidates the signature.
  cpSync(app, join(layout, "Chief.app"), { recursive: true, verbatimSymlinks: true });
  console.log(`staged the install folder ${layout} (Chief.app, Applications → /Applications, .background/${backgroundName})`);

  const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const output = (r: SpawnSyncReturns<string>) => `${r.stderr ?? ""}${r.stdout ?? ""}`.trim();
  const transient = (r: SpawnSyncReturns<string>) => /Resource\s+(temporarily\s+unavailable|busy)|couldn.t unmount .*- Resource busy/i.test(output(r));
  const step = (what: string, r: SpawnSyncReturns<string>): void => {
    if (r.status === 0) return;
    const detail = output(r) || r.error?.message || "";
    const message = `${what} failed${detail ? `: ${detail}` : ""}`;
    throw transient(r) ? new TransientImageError(message) : new Error(message);
  };

  // Generous: a loaded CI runner can take tens of seconds to release the volume.
  const ATTACH_WAIT_MS = 20_000;
  const DETACH_GENTLE_MS = 12_000;
  const DETACH_TOTAL_MS = 45_000;
  const CONVERT_RELEASE_MS = 45_000;
  const IMAGE_BUDGET_MS = 240_000;

  /** Error with evidence: hdiutil's own message and what `lsof` finds holding the volume. */
  const whyStillAttached = (image: string, at: Attachment, said: string, elapsed: number): TransientImageError => {
    const where = at.device || at.mount;
    const probe = where ? spawnSync("hdiutil", ["detach", where], { encoding: "utf8", timeout: 120_000 }) : null;
    const holders = at.mount
      ? (spawnSync("lsof", ["+c", "0", "+D", at.mount], { encoding: "utf8", timeout: 120_000 }).stdout ?? "").trim()
      : "";
    // Keep both: the loop's last output may be just a deprecation warning.
    const spoken = [...new Set([said, probe ? output(probe) : ""].map((s) => s.trim()).filter(Boolean))].join("\n");
    return new TransientImageError([
      `hdiutil detach failed after ${secs(elapsed)}: ${where || image}${at.mount ? ` (${at.mount})` : ""} is still attached to ${image}`,
      spoken ? `hdiutil said: ${spoken}` : "",
      holders ? `processes holding it (lsof):\n${holders.split("\n").slice(0, 12).join("\n")}` : "lsof found no process holding a file in it",
    ].filter(Boolean).join("\n"));
  };

  /**
   * Returns only once `hdiutil info` no longer lists the image (unmounted is not released; `convert` fails
   * until it is). Detaches by device; `-force` only after DETACH_GENTLE_MS.
   */
  const detach = (image: string): void => {
    const started = Date.now();
    let said = "";
    for (;;) {
      const at = attachment(image);
      if (!at) {
        console.log(`hdiutil detach: released after ${secs(Date.now() - started)}`);
        return;
      }
      const where = at.device || at.mount;
      if (!where) throw new TransientImageError(`hdiutil detach failed: ${image} is attached but hdiutil info names neither a device nor a mount point for it`);
      const elapsed = Date.now() - started;
      if (elapsed >= DETACH_TOTAL_MS) {
        const why = whyStillAttached(image, at, said, elapsed);
        // The probe in whyStillAttached is itself a detach attempt and may have succeeded.
        if (!attachment(image)) {
          console.log(`hdiutil detach: released after ${secs(Date.now() - started)}`);
          return;
        }
        throw why;
      }
      const forced = elapsed >= DETACH_GENTLE_MS;
      const r = spawnSync("hdiutil", ["detach", where, ...(forced ? ["-force"] : [])], { encoding: "utf8", timeout: 120_000 });
      const text = output(r);
      if (text) said = text;
      pause(forced ? 1_000 : 250);
    }
  };

  const buildImage = (attempt: number): void => {
    const scratch = mkdtempSync(join(tmpdir(), "chief-dmg-"));
    const rw = join(scratch, "chief-rw.dmg");
    const started = Date.now();
    try {
      const createStart = Date.now();
      step(`hdiutil create (attempt ${attempt})`, spawnSync("hdiutil", ["create", "-volname", VOLUME, "-srcfolder", layout, "-ov", "-format", "UDRW", "-fs", "HFS+", rw], { encoding: "utf8", timeout: 600_000 }));
      console.log(`hdiutil create: ${secs(Date.now() - createStart)} → ${rw}`);

      const attachStart = Date.now();
      step(`hdiutil attach (attempt ${attempt})`, spawnSync("hdiutil", ["attach", "-readwrite", "-noverify", "-noautoopen", rw], { encoding: "utf8", timeout: 120_000 }));
      // Attach success is not the mount; the mount point (maybe `… 1`) comes from `hdiutil info`.
      let at: Attachment | null = null;
      for (let waited = 0; waited < ATTACH_WAIT_MS; waited += 250) {
        at = attachment(rw);
        if (at?.mount) break;
        pause(250);
      }
      if (!at?.mount) throw new TransientImageError(`hdiutil attach reported success but ${rw} is not mounted after ${secs(ATTACH_WAIT_MS)}`);
      const mount = at.mount;
      console.log(`hdiutil attach: ${secs(Date.now() - attachStart)} → ${mount} (${at.device || "no device named"})`);
      const disk = basename(mount);
      try {
        // Needs Finder and the automation permission; failure is only a warning.
        const script = [
          'tell application "Finder"',
          `  tell disk "${disk}"`,
          "    open",
          "    set current view of container window to icon view",
          "    set toolbar visible of container window to false",
          "    set statusbar visible of container window to false",
          `    set the bounds of container window to {${WINDOW.left}, ${WINDOW.top}, ${WINDOW.right}, ${WINDOW.bottom}}`,
          "    set theViewOptions to the icon view options of container window",
          "    set arrangement of theViewOptions to not arranged",
          `    set icon size of theViewOptions to ${ICON_SIZE}`,
          `    set background picture of theViewOptions to file ".background:${backgroundName}"`,
          `    set position of item "Chief.app" of container window to {${CHIEF_AT.x}, ${CHIEF_AT.y}}`,
          `    set position of item "Applications" of container window to {${APPLICATIONS_AT.x}, ${APPLICATIONS_AT.y}}`,
          "    update without registering applications",
          "    delay 1",
          "    close",
          "  end tell",
          "end tell",
        ].join("\n");
        const look = spawnSync("osascript", ["-e", script], { encoding: "utf8", timeout: 60_000 });
        if (look.status !== 0) {
          const detail = (look.error?.message ?? String(look.stderr || look.stdout || "")).trim();
          console.warn(`warning: Finder did not lay out the installer window${detail ? `: ${detail}` : ""}. The volume still says "${VOLUME}" and holds Chief.app and the Applications shortcut.`);
        }
        spawnSync("sync", [], { timeout: 30_000 });
      } finally {
        detach(rw);
      }

      // Only "Resource temporarily unavailable" (image still being released) is retried.
      const convertStart = Date.now();
      let conv = spawnSync("hdiutil", ["convert", rw, "-format", "UDZO", "-ov", "-o", dmg], { encoding: "utf8", timeout: 600_000 });
      while (conv.status !== 0 && transient(conv) && Date.now() - convertStart < CONVERT_RELEASE_MS) {
        pause(1_000);
        conv = spawnSync("hdiutil", ["convert", rw, "-format", "UDZO", "-ov", "-o", dmg], { encoding: "utf8", timeout: 600_000 });
      }
      if (conv.status !== 0) {
        const detail = output(conv) || conv.error?.message || "";
        const message = `hdiutil convert failed${detail ? `: ${detail}` : ""}`;
        if (transient(conv)) throw new TransientImageError(`${message} (after ${secs(Date.now() - convertStart)} waiting for the image to be released)`);
        throw new Error(message);
      }
      console.log(`hdiutil convert: ${secs(Date.now() - convertStart)} → ${dmg}`);
      console.log(`made ${dmg} in ${secs(Date.now() - started)} (attempt ${attempt})`);
    } finally {
      // Best effort; must not mask the original error.
      const left = attachment(rw);
      const target = left ? left.device || left.mount : "";
      if (target) spawnSync("hdiutil", ["detach", target, "-force"], { encoding: "utf8", timeout: 120_000 });
      if (!target) {
        rmSync(scratch, { recursive: true, force: true });
      } else if (attachment(rw)) {
        // Never delete the image behind a still-mounted volume.
        console.warn(`warning: ${rw} is still attached as ${target} (attempt ${attempt}); its scratch folder ${scratch} is left in place rather than deleting the image behind a mounted volume`);
      } else {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  };

  // Retries only TransientImageError, with a fresh scratch image, within IMAGE_BUDGET_MS.
  const deadline = Date.now() + IMAGE_BUDGET_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      buildImage(attempt);
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!(err instanceof TransientImageError) || Date.now() + 40_000 > deadline) throw err;
      console.warn(`warning: ${message}\nwarning: making the disk image again in a fresh scratch folder (attempt ${attempt + 1})`);
      pause(2_000);
    }
  }
}

if (process.argv.includes("--package")) {
  const { packager } = await import("@electron/packager");
  rmSync(join(dist, "Chief.app"), { recursive: true, force: true });
  rmSync(join(dist, "chief.app"), { recursive: true, force: true }); // the bundle's name before 0.5.0, on a case-sensitive disk
  rmSync(join(dist, "chief.dmg"), { force: true });
  const out = join(dist, "desktop-package");
  rmSync(out, { recursive: true, force: true });
  const icon = join(pkg, "assets/icon.icns");
  const [appPath] = await packager({
    dir: join(stage, "app"), out, name: "Chief", executableName: "Chief", platform: "darwin", arch: process.arch as "arm64" | "x64", overwrite: true,
    appBundleId: "dev.chief.app", appVersion: version, electronVersion, appCategoryType: "public.app-category.developer-tools",
    ...(existsSync(icon) ? { icon } : {}), extraResource: [join(stage, "server")],
    prune: false, asar: false, quiet: true,
  });
  // Rename, not copy: the frameworks contain symlinks.
  renameSync(join(appPath, "Chief.app"), join(dist, "Chief.app"));
  rmSync(out, { recursive: true, force: true });
  // Ad-hoc signature (dev plan §3 "Distribution"): Apple silicon will not start an unsigned app.
  const sign = spawnSync("codesign", ["--force", "--deep", "--sign", "-", join(dist, "Chief.app")], { encoding: "utf8" });
  if (sign.status !== 0) { console.error(sign.stderr || sign.stdout); process.exit(1); }
  try {
    makeDmg();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  console.log(`built ${join(dist, "Chief.app")} and ${join(dist, "chief.dmg")}`);
}
