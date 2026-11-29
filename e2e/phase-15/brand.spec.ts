import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, ROOT_DIR, test } from "../helpers";

/**
 * The product is written "Chief" (15.134): wherever a person reads it as a name. The command a person types is still
 * `chief`, so the CLI's usage line is the control — the rename must not have reached it.
 */
test("E15.134-1 the app is written Chief, and the command is still chief", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(srv.url + "/#/runs");
    await expect(page).toHaveTitle(/^Chief\b/);
    await expect(page.getByTestId("brand")).toHaveAttribute("title", "Chief");
    await expect(page.getByTestId("brand")).toContainText("Chief");
    await expect(page.getByTestId("nav-assistant")).toHaveAttribute("title", "Chief bot");
    await page.getByTestId("nav-assistant").click();
    await expect(page.getByRole("complementary", { name: "Chief bot" })).toBeVisible();
  } finally {
    await srv.stop();
  }
  const help = chief.run(["--help"]);
  expect(help.stdout + help.stderr).toContain("Usage: chief <command>");
});

/**
 * The bundle is `Chief.app` (15.136): macOS takes the name in the menu bar, the Dock and Finder from the bundle, never
 * from anything the app draws, so the rename has to reach the packaging, the installer and the CI check. The packaged
 * bundle itself is checked by the desktop cases (E10.5-1, E15.31-1, E10.8-1), which need a built app.
 */
test("E15.136-1 the macOS bundle is Chief.app, and the installer replaces either spelling", () => {
  const read = (p: string) => readFileSync(join(ROOT_DIR, p), "utf8");
  const build = read("packages/desktop/scripts/build.ts");
  expect(build).toContain('name: "Chief", executableName: "Chief"');
  expect(build).toContain('const VOLUME = "Chief — drag to Applications"');
  expect(build).toContain('appBundleId: "dev.chief.app"'); // the same app to macOS: permissions carry over
  expect(read("packages/desktop/scripts/dev-bundle.ts")).toContain('const NAME = "Chief"');
  expect(read("packages/desktop/assets/dmg-background.html")).toContain("Drag Chief into Applications");
  const ci = read(".github/workflows/desktop.yml");
  expect(ci).toContain("app=dist/Chief.app");
  expect(ci).toContain('= "Chief"');
  const install = read("scripts/install-app.sh");
  expect(install).toContain('rm -rf "$DEST/Chief.app" "$DEST/chief.app"');
  expect(install).toContain("pgrep -ix chief");
  // The download keeps its name, so every link to a release still works.
  expect(install).toContain('ASSET="chief-$VERSION-apple-silicon.dmg"');
  expect(read("README.md")).toContain("xattr -dr com.apple.quarantine /Applications/Chief.app");
});
