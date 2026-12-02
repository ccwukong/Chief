/**
 * Development only: a renamed copy of Electron.app with chief's icon. macOS takes the menu-bar name from
 * the bundle (`CFBundleName`/executable), never from `app.setName`. Re-signed ad hoc after editing, since
 * Apple silicon will not start an app with a broken signature. Reused until Electron or the icon changes.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NAME = "Chief";

export interface DevBundleOptions {
  electronApp: string;
  /** e.g. `dist/desktop-dev/Chief.app`. */
  out: string;
  icon: string;
  electronVersion: string;
}

const plist = (app: string) => join(app, "Contents/Info.plist");
const digest = (file: string) => createHash("sha1").update(readFileSync(file)).digest("hex");

function run(command: string, args: string[]): { ok: boolean; output: string } {
  const r = spawnSync(command, args, { encoding: "utf8" });
  return { ok: r.status === 0, output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

function fresh({ out, icon, electronVersion }: DevBundleOptions): boolean {
  try {
    const marker = JSON.parse(readFileSync(join(out, "Contents/Resources/chief-dev.json"), "utf8"));
    // Name is in the marker: on a case-insensitive disk a pre-0.5.0 `MacOS/chief` would match `MacOS/Chief`.
    return marker.electron === electronVersion && marker.icon === digest(icon) && marker.name === NAME && existsSync(join(out, `Contents/MacOS/${NAME}`));
  } catch { return false; }
}

export function ensureDevBundle(opts: DevBundleOptions): string {
  const executable = join(opts.out, `Contents/MacOS/${NAME}`);
  if (fresh(opts)) return executable;

  rmSync(opts.out, { recursive: true, force: true });
  // APFS clone keeps framework symlinks intact; `ditto` when dist is on another volume.
  if (!run("cp", ["-cR", opts.electronApp, opts.out]).ok && !run("ditto", [opts.electronApp, opts.out]).ok) {
    throw new Error(`could not copy ${opts.electronApp} to ${opts.out}`);
  }
  renameSync(join(opts.out, "Contents/MacOS/Electron"), executable);
  const info = plist(opts.out);
  for (const [key, value] of [["CFBundleName", NAME], ["CFBundleDisplayName", NAME], ["CFBundleExecutable", NAME], ["CFBundleIdentifier", "dev.chief.app"]] as const) {
    const r = run("plutil", ["-replace", key, "-string", value, info]);
    if (!r.ok) throw new Error(`could not set ${key} in ${info}: ${r.output}`);
  }
  if (!run("plutil", ["-replace", "CFBundleIconFile", "-string", "icon.icns", info]).ok) throw new Error(`could not set the icon in ${info}`);
  const iconOut = join(opts.out, "Contents/Resources/icon.icns");
  const copied = run("cp", [opts.icon, iconOut]);
  if (!copied.ok) throw new Error(`could not copy ${opts.icon}: ${copied.output}`);
  writeFileSync(join(opts.out, "Contents/Resources/chief-dev.json"), JSON.stringify({ electron: opts.electronVersion, icon: digest(opts.icon), name: NAME }) + "\n");
  const signed = run("codesign", ["--force", "--deep", "--sign", "-", opts.out]);
  if (!signed.ok) throw new Error(`the renamed bundle could not be signed ad hoc: ${signed.output}`);
  return executable;
}
