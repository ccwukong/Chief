import { execSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { join } from "node:path";
import { CLI, FAKE_CLAUDE, fake, openInputSetPanel, saveAndStartInputSet } from "../helpers";
import { expect, test, APP_DIR, ELECTRON_BIN, ROOT_DIR, VERSION } from "./helpers";
/** Phase 10: the macOS desktop app. Cases launch the built app and run serially in one worker, sharing the build. */
test.describe.configure({ mode: "serial" });
test("E10.1-1 one window from the app's own server, and a second launch does not open another", async ({ desktop }) => {
  const d = await desktop.launch();
  expect(d.page.url()).not.toMatch(/^file:/);
  expect(await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))).toEqual(["Chief"]);
  await expect(d.page.getByRole("link", { name: "Today" }).first()).toBeVisible({ timeout: 15_000 });
  const meta = await d.api("/api/meta");
  expect(meta.api).toBeGreaterThanOrEqual(14);
  expect(meta.adapters.length).toBeGreaterThan(0);
  const url = d.page.url();
  const second = spawn(ELECTRON_BIN, [APP_DIR], { env: { ...desktop.env() }, stdio: "ignore" });
  const code = await new Promise<number | null>((res) => second.once("exit", res));
  expect(code).toBe(0);
  expect(d.app.windows().length).toBe(1);
  expect(d.page.url()).toBe(url);
  await expect.poll(() => d.log()).toContain("another Chief window is already open");
  expect(await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});
test("E10.1-2 the window comes back where it was, the menu is there, and the page has no node integration", async ({ desktop }) => {
  const first = await desktop.launch();
  expect(await first.page.evaluate(() => [typeof require, typeof process, typeof module].join(","))).toBe("undefined,undefined,undefined");
  expect(await first.app.evaluate(({ BrowserWindow }) => { const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(); return [p.nodeIntegration, p.contextIsolation]; })).toEqual([false, true]);
  // The app's own menu, not Electron's default (the whole of it is E10.8-2).
  const top = await first.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => i.label));
  expect(top).toEqual(["Chief", "File", "Edit", "View", "Window", "Help"]);
  // Wait until the whole rectangle is saved (y arrives last). It is fitted to the work area, since macOS clamps a taller window.
  const work = await first.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  const want = { x: work.x + 40, y: work.y + 40, width: Math.min(1040, work.width - 80), height: Math.min(700, work.height - 80) };
  await first.app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds(b), want);
  await expect.poll(async () => (await first.api("/api/drafts"))["desktop.window"]).toMatchObject(want);
  await first.quit();
  const again = await desktop.launch();
  await expect.poll(() => again.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())).toMatchObject(want);
});
/** Processes whose parent is `pid`: [pid, command]. */
const childrenOf = (pid: number): [number, string][] =>
  execSync("ps -axo pid=,ppid=,command=").toString().split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m && Number(m[2]) === pid).map((m) => [Number(m[1]), m[3]]);
const sidecarsOf = (pid: number) => childrenOf(pid).filter(([, cmd]) => /chief\.mjs serve --port 0 --no-open/.test(cmd));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
test("E10.2-1 one sidecar per app, on a port from its own stdout, over SSE", async ({ desktop, chief }) => {
  chief.importWorkflow(`name: one\nnodes:\n  - { id: a, type: agent, prompt: 'A ${fake({ sleep_ms: 1500, cost: 0.1, output: { answer: 42 } })}' }\n`);
  const d = await desktop.launch();
  const pid = d.app.process().pid!;
  const sidecars = sidecarsOf(pid);
  expect(sidecars.length).toBe(1);
  expect(d.log()).toContain(`Chief is serving on ${d.url}`);
  expect(d.log()).toContain(`server is up on ${d.url}`);
  expect(d.log()).toContain(`database ${join(chief.home, "chief.db")}`);
  expect(d.logPath).toBe(join(desktop.root, "logs", "chief.log"));
  // Updates without a reload (server-sent events).
  await d.page.goto(d.url + "/#/runs");
  await openInputSetPanel(d.page);
  await d.page.getByTestId("input-set-workflow").selectOption("one");
  await d.page.evaluate(() => { (window as any).__notReloaded = true; });
  // A new set is saved before a run starts from it (15.125, 18.6).
  await saveAndStartInputSet(d.page);
  await expect(d.page.getByTestId("run-title")).toContainText("Run #1 · one");
  // The row's test id is by node-run id; `data-node-id` is the workflow's own step id (the tab carries it too).
  await expect(d.page.locator('[data-testid^="node-run-"][data-node-id="a"]'), "the step's row follows the run without a reload").toHaveAttribute("data-status", "running");
  await expect(d.page.getByTestId("run-status")).toHaveText("completed");
  expect(await d.page.evaluate(() => (window as any).__notReloaded)).toBe(true);
  expect(sidecarsOf(pid).map(([p]) => p)).toEqual(sidecars.map(([p]) => p));
});
test("E10.2-2 quitting mid-run leaves the run interrupted and no agent CLI behind", async ({ desktop, chief }) => {
  chief.importWorkflow(`name: slow\nnodes:\n  - { id: a, type: agent, prompt: 'A ${fake({ sleep_ms: 60000, output: { answer: 1 } })}' }\n`);
  const d = await desktop.launch();
  const pid = d.app.process().pid!;
  const sidecar = sidecarsOf(pid)[0][0];
  const started = await fetch(d.url + "/api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workflow: "slow" }) });
  const runId = (await started.json()).run.id;
  await expect.poll(() => chief.calls().length, { timeout: 15_000 }).toBe(1);
  const agent = chief.calls()[0].pid;
  expect(alive(agent)).toBe(true);
  const t0 = Date.now();
  // A run is in flight, so Quit asks first; answer it.
  await d.app.evaluate(({ dialog }) => { (globalThis as any).__quitDetail = null; (dialog as any).showMessageBox = async (o: any) => { (globalThis as any).__quitDetail = o.detail; return { response: 0 }; }; });
  await d.quit();
  expect(Date.now() - t0).toBeLessThan(15_000);
  expect(d.log()).toContain("quitting with 1 run(s) in progress");
  await expect.poll(() => alive(sidecar)).toBe(false);
  await expect.poll(() => alive(agent), { timeout: 10_000 }).toBe(false);
  expect(existsSync(d.logPath)).toBe(true);
  const again = await desktop.launch();
  const run = await again.api(`/api/runs/${runId}`);
  expect(run.run.status).toBe("interrupted");
});
test("E10.2-3 a sidecar that dies is restarted, and the window says so", async ({ desktop, chief }) => {
  chief.importWorkflow(`name: quick\nnodes:\n  - { id: a, type: agent, prompt: 'A ${fake({ output: { ok: true } })}' }\n`);
  chief.run(["run", "quick"]);
  const d = await desktop.launch();
  await d.page.goto(d.url + "/#/runs");
  await expect(d.page.getByTestId("run-row-1")).toContainText("completed");
  const pid = d.app.process().pid!;
  const [old] = sidecarsOf(pid)[0];
  process.kill(old, "SIGKILL");
  await expect(d.page.getByTestId("desktop-status")).toContainText("The Chief server stopped");
  await expect.poll(() => sidecarsOf(pid).map(([p]) => p).filter((p) => p !== old).length, { timeout: 30_000 }).toBe(1);
  await expect(d.page.getByTestId("run-row-1")).toContainText("completed", { timeout: 30_000 });
  expect(d.page.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#\/runs/);
  expect(d.log()).toContain("server is back");
});
test("E10.2-4 a sidecar that cannot start shows its last lines, not a blank window", async ({ desktop }) => {
  // A file where the server's home should be: it cannot create the folder and ends at once.
  const blocked = join(desktop.root, "blocked-home");
  writeFileSync(blocked, "not a folder");
  const d = await desktop.launch({ env: { CHIEF_HOME: blocked }, waitForServer: false });
  await expect(d.page.getByTestId("desktop-status")).toContainText("could not start its server", { timeout: 30_000 });
  await expect(d.page.getByTestId("desktop-status-lines")).toContainText("EEXIST");
  await expect(d.page.getByTestId("desktop-status")).toContainText(d.logPath);
  expect(await d.page.locator("body").innerText()).not.toBe("");
  // It does not retry behind the person's back.
  await d.page.waitForTimeout(3500);
  expect(d.log().match(/starting .*chief\.mjs serve/g)?.length).toBe(1);
  expect(sidecarsOf(d.app.process().pid!).length).toBe(0);
});
test("E10.3-1 the app finds the agent CLI the login shell finds, and the same doctor agrees", async ({ desktop }) => {
  // A `claude` that only the person's own shell profile can find.
  const bin = join(desktop.root, "login-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const zshrc = join(desktop.fakeHome, ".zshrc");
  writeFileSync(zshrc, `export PATH="${bin}:${dirname(process.execPath)}:$PATH"\n`);
  // What Finder gives an app: no profile, a bare PATH, and no variable that points at the CLI.
  const finder = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", CHIEF_CLAUDE_BIN: undefined };
  const claudeOf = (doctor: any) => doctor.adapters.find((a: any) => a.name === "claude-code");
  const d = await desktop.launch({ env: finder });
  const inApp = claudeOf(await d.api("/api/doctor"));
  expect(inApp.found).toBe(true);
  expect(inApp.path).toBe(join(bin, "claude"));
  const env = { ...desktop.env() } as Record<string, string>;
  delete env.CHIEF_CLAUDE_BIN;
  const r = spawnSync("/bin/zsh", ["-ilc", `"${process.execPath}" "${CLI}" doctor --json`], { env, encoding: "utf8" });
  const inShell = claudeOf(JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))));
  expect(inApp).toMatchObject({ found: inShell.found, path: inShell.path, version: inShell.version, ok: inShell.ok });
  // Shell environment withheld, in a fresh home so the CLI path stored by the first launch cannot mask it.
  await d.quit();
  const fresh = join(desktop.root, "bare-home");
  mkdirSync(fresh, { recursive: true });
  const bare = await desktop.launch({ env: { ...finder, SHELL: "/usr/bin/false", CHIEF_HOME: fresh } });
  expect(claudeOf(await bare.api("/api/doctor")).found).toBe(false);
  expect(bare.log()).toContain("environment from the app's own environment");
});
test("E10.4-1 links go to the default browser, and the window cannot be navigated away", async ({ desktop, chief }) => {
  const reply = 'Done, see [the docs](https://example.test/docs).\n\n```json\n{"status": "ok", "side_effects": [{"kind": "doc", "ref": "d1", "url": "https://example.test/d1", "how_to_undo": "delete d1"}]}\n```';
  chief.importWorkflow(`name: links\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A ${fake({ text: reply })}' }\n`);
  const d = await desktop.launch();
  // The default browser is stubbed: what it would have been asked to open is recorded.
  await d.app.evaluate(({ shell }) => { (globalThis as any).__opened = []; (shell as any).openExternal = async (u: string) => { (globalThis as any).__opened.push(u); }; });
  const opened = () => d.app.evaluate(() => (globalThis as any).__opened as string[]);
  await fetch(d.url + "/api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workflow: "links" }) });
  await d.page.goto(d.url + "/#/runs/1");
  await expect(d.page.getByTestId("run-status")).toHaveText("completed");
  const home = d.page.url();
  await d.page.getByTestId("side-effects").getByRole("link", { name: "link" }).click();
  await expect.poll(opened).toEqual(["https://example.test/d1"]);
  const node = (await d.page.locator('[data-testid^="node-run-"][data-node-id="a"]').getAttribute("data-testid"))!.replace("node-run-", "");
  // A finished run may already show its last step's details; open the row only if it does not.
  if ((await d.page.getByTestId(`node-run-${node}`).getAttribute("aria-expanded")) !== "true") await d.page.getByTestId(`node-io-${node}`).click();
  await d.page.getByTestId("node-reply").getByRole("link", { name: "the docs" }).click();
  await expect.poll(opened).toEqual(["https://example.test/d1", "https://example.test/docs"]);
  expect(d.app.windows().length).toBe(1);
  expect(d.page.url()).toBe(home);
  // The window cannot navigate away; mailto: is refused and logged, file: is refused by Chromium itself.
  await d.page.evaluate(() => { location.href = "https://example.test/away"; });
  await d.page.evaluate(() => {
    for (const href of ["file:///etc/hosts", "mailto:someone@example.test"]) {
      const a = document.createElement("a");
      a.href = href; a.target = "_blank"; a.textContent = href; a.dataset.testid = "probe-link";
      document.body.append(a);
      a.click();
    }
  });
  await expect.poll(() => d.log()).toContain("refused to navigate the window to https://example.test/away");
  await expect.poll(() => d.log()).toContain("refused to open mailto:someone@example.test");
  expect(await opened()).toEqual(["https://example.test/d1", "https://example.test/docs"]);
  expect(d.app.windows().length).toBe(1);
  expect(d.page.url()).toBe(home);
});
test("E10.4-2 exporting a workflow asks where to save the file", async ({ desktop }) => {
  const d = await desktop.launch();
  await d.page.goto(d.url + "/#/designer");
  await d.page.getByTestId("btn-import").click();
  // The dialog opens on From templates since 0.5.1; the YAML box is the other tab (18.6).
  await d.page.getByTestId("import-tab-yaml").click();
  await d.page.getByTestId("import-yaml").fill("name: exported\nnodes:\n  - { id: only, type: agent, prompt: x }\n");
  await d.page.getByTestId("import-load").click();
  await d.page.getByTestId("btn-export").click();
  const shown = await d.page.getByTestId("export-yaml").inputValue();
  expect(shown).toContain("id: only");
  // The save dialog is stubbed: first the person cancels, then picks a file.
  const target = join(desktop.root, "chosen", "my-workflow.yaml");
  await d.app.evaluate(({ dialog }, target) => {
    const g = globalThis as any;
    g.__dialogs = [];
    g.__answers = [{ canceled: true }, { canceled: false, filePath: target }];
    (dialog as any).showSaveDialog = async (...a: any[]) => { g.__dialogs.push(a.map((x) => x?.defaultPath).filter(Boolean)[0]); return g.__answers.shift(); };
  }, target);
  const dialogs = () => d.app.evaluate(() => (globalThis as any).__dialogs as string[]);
  await d.page.getByTestId("export-download").click();
  await expect.poll(async () => (await dialogs()).length).toBe(1);
  expect(existsSync(target)).toBe(false);
  await d.page.getByTestId("export-download").click();
  await expect.poll(() => existsSync(target)).toBe(true);
  expect(readFileSync(target, "utf8")).toBe(shown);
  expect((await dialogs()).map((p) => p.split("/").pop())).toEqual(["exported.yaml", "exported.yaml"]);
  expect(existsSync(join(desktop.fakeHome, "Downloads", "exported.yaml"))).toBe(false);
  expect(d.app.windows().length).toBe(1);
});
test("E10.5-3 the desktop app keeps its state in ~/.chief, not in Application Support or the checkout", async ({ desktop }) => {
  // A fresh home, and no CHIEF_HOME: the paths the person's own machine would use.
  const home = join(desktop.fakeHome, "fresh");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, ".zshrc"), "");
  const checkout = (name: string) => join(ROOT_DIR, name);
  const before = existsSync(checkout(".chief"));
  const d = await desktop.launch({ env: { HOME: home, CHIEF_HOME: undefined } });
  await d.page.goto(d.url + "/#/settings");
  await d.api("/api/doctor");
  const state = join(home, ".chief");
  expect(existsSync(join(state, "state", "chief.db"))).toBe(true);
  expect(existsSync(join(state, "logs", "chief.log"))).toBe(true);
  expect(existsSync(join(state, "desktop"))).toBe(true);
  expect((await d.api("/api/meta")).workspace_dir).toBe(join(state, "workspace"));
  await d.quit();
  expect(readdirSync(home).filter((n) => n !== ".zshrc" && n !== ".chief").sort()).toEqual([]);
  expect(existsSync(checkout(".chief"))).toBe(before);
});
test("E10.5-1 the .dmg holds an ad-hoc signed app, and a copy of it outside the repo runs", async ({ desktop }) => {
  execSync("npm run package --workspace desktop", { cwd: ROOT_DIR, stdio: "pipe" });
  const app = join(ROOT_DIR, "dist/Chief.app");
  const plist = (key: string) => execSync(`plutil -extract ${key} raw -o - "${join(app, "Contents/Info.plist")}"`).toString().trim();
  expect(plist("CFBundleIdentifier")).toBe("dev.chief.app");
  expect(plist("CFBundleName")).toBe("Chief");
  expect(plist("CFBundleDisplayName")).toBe("Chief");
  expect(plist("CFBundleExecutable")).toBe("Chief");
  expect(plist("CFBundleShortVersionString")).toBe(VERSION);
  expect(execSync(`shasum "${join(app, "Contents/Resources", plist("CFBundleIconFile"))}"`).toString().split(" ")[0])
    .toBe(execSync(`shasum "${join(ROOT_DIR, "packages/desktop/assets/icon.icns")}"`).toString().split(" ")[0]);
  expect(existsSync(join(app, "Contents/Resources/server/chief.mjs"))).toBe(true);
  expect(readdirSync(join(app, "Contents/Resources/server/migrations")).filter((n) => n.endsWith(".sql")).length).toBeGreaterThanOrEqual(5);
  const sig = spawnSync("codesign", ["-dv", app], { encoding: "utf8" }).stderr;
  expect(sig).toContain("Signature=adhoc");
  expect(sig).toContain("TeamIdentifier=not set");
  expect(spawnSync("codesign", ["--verify", "--deep", "--strict", app]).status).toBe(0);
  const work = mkdtempSync(join(tmpdir(), "chief-dmg-"));
  const mount = join(work, "mnt");
  mkdirSync(mount);
  const dmg = join(ROOT_DIR, "dist/chief.dmg");
  expect(statSync(dmg).size).toBeGreaterThan(1_000_000);
  execSync(`hdiutil attach "${dmg}" -mountpoint "${mount}" -nobrowse -readonly -quiet`);
  const copy = join(work, "Applications", "Chief.app");
  try {
    expect(existsSync(join(mount, "Chief.app/Contents/MacOS/Chief"))).toBe(true);
    expect(lstatSync(join(mount, "Applications")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(mount, "Applications"))).toBe("/Applications");
    mkdirSync(join(work, "Applications"));
    execSync(`ditto "${join(mount, "Chief.app")}" "${copy}"`);
  } finally {
    spawnSync("hdiutil", ["detach", mount, "-quiet", "-force"]);
  }
  try {
    const d = await desktop.launch({ executable: join(copy, "Contents/MacOS/Chief") });
    await expect(d.page.getByRole("link", { name: "Today" }).first()).toBeVisible({ timeout: 20_000 });
    expect(d.log()).toContain(join(copy, "Contents/Resources/server/chief.mjs"));
    expect((await d.api("/api/meta")).adapters.length).toBeGreaterThan(0);
    const view = await d.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((i) => i.label === "View")!.submenu!.items.map((i) => i.label));
    expect(view).not.toContain("Toggle Developer Tools");
    await d.quit();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
test("E15.31-1 the .dmg is an installer: its name and background say drag, and Applications is beside the app", async () => {
  execSync("npm run package --workspace desktop", { cwd: ROOT_DIR, stdio: "pipe" });
  const dmg = join(ROOT_DIR, "dist/chief.dmg");
  const work = mkdtempSync(join(tmpdir(), "chief-dmg-layout-"));
  const mount = join(work, "mnt");
  const background = "dmg-background.png";
  mkdirSync(mount);
  try {
    execSync(`hdiutil attach "${dmg}" -mountpoint "${mount}" -nobrowse -readonly -quiet`);
    // Finder may never run the layout script (CI, headless), so the volume name carries the hint.
    const name = execSync(`diskutil info -plist "${mount}" | plutil -extract VolumeName raw -o - -`).toString().trim();
    expect(name.toLowerCase()).toContain("applications");
    expect(readdirSync(mount).filter((n) => !n.startsWith(".")).sort()).toEqual(["Applications", "Chief.app"]);
    expect(existsSync(join(mount, "Chief.app/Contents/MacOS/Chief"))).toBe(true);
    expect(lstatSync(join(mount, "Applications")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(mount, "Applications"))).toBe("/Applications");
    // A committed asset, not generated: the build must work where no browser can draw text.
    expect(statSync(join(ROOT_DIR, "packages/desktop/assets", background)).size).toBeGreaterThan(1_000);
    expect(existsSync(join(mount, ".background", background))).toBe(true);
    // Finder draws the picture at its pixel size at 72 dpi, so it must match the window exactly.
    const size = execSync(`sips -g pixelWidth -g pixelHeight -g dpiWidth "${join(ROOT_DIR, "packages/desktop/assets", background)}"`).toString();
    const dim = (key: string) => Number(new RegExp(`${key}:\\s*([\\d.]+)`).exec(size)?.[1]);
    expect([dim("pixelWidth"), dim("pixelHeight"), dim("dpiWidth")]).toEqual([600, 400, 72]);
    expect(existsSync(join(ROOT_DIR, "packages/desktop/assets/dmg-background.html"))).toBe(true);
    // Only Finder writes the layout file, so a build machine may not have one.
    if (existsSync(join(mount, ".DS_Store"))) expect(statSync(join(mount, ".DS_Store")).size).toBeGreaterThan(0);
  } finally {
    spawnSync("hdiutil", ["detach", mount, "-quiet", "-force"]);
    rmSync(work, { recursive: true, force: true });
  }
});
/** Vite is the web package's dependency and need not be hoisted to the root. */
const VITE_BIN = join(dirname(createRequire(join(ROOT_DIR, "packages/web/package.json")).resolve("vite/package.json")), "bin/vite.js");
/** A port nothing holds: bound once to learn its number, then released for the process that will use it. */
const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((res) => probe.listen(0, "127.0.0.1", res));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((res) => probe.close(() => res()));
  return port;
};
test("E10.7-1 the development mode shows the given page and starts no server of its own", async ({ desktop }) => {
  // A stand-in for Vite: `npm run dev:desktop` runs the real one, but what the app must do with the URL is the same.
  const page = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>dev</title><p data-testid=\"dev-page\">from the dev server</p>");
  });
  await new Promise<void>((res) => page.listen(0, "127.0.0.1", res));
  const port = (page.address() as AddressInfo).port;
  try {
    const d = await desktop.launch({ env: { CHIEF_DESKTOP_DEV_URL: `http://127.0.0.1:${port}` } });
    expect(d.page.url()).toBe(`http://127.0.0.1:${port}/`);
    await expect(d.page.getByTestId("dev-page")).toHaveText("from the dev server");
    expect(d.log()).toContain("development mode");
    expect(sidecarsOf(d.app.process().pid!).length).toBe(0);
    const reloaded = d.page.waitForEvent("load", { timeout: 15_000 });
    await d.app.evaluate(({ Menu }) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
        for (const i of items) { if (i.label === "Restart Server") return i; const f = i.submenu && find(i.submenu.items); if (f) return f; }
      };
      find(Menu.getApplicationMenu()!.items)!.click();
    });
    await reloaded;
    await expect(d.page.getByTestId("dev-page")).toHaveText("from the dev server");
    expect(d.log()).toContain("development mode: reloading the page");
    expect(sidecarsOf(d.app.process().pid!).length).toBe(0);
  } finally {
    await new Promise<void>((res) => page.close(() => res()));
  }
});
test("E10.7-2 the development proxy reaches the API as the API's own host and origin", async () => {
  // The server accepts only its own Host and Origin, so the proxy must stand in for both or every write is a 403.
  let seen: { host?: string; origin?: string } = {};
  const api = createServer((req, res) => {
    seen = { host: req.headers.host, origin: req.headers.origin };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');
  });
  await new Promise<void>((res) => api.listen(0, "127.0.0.1", res));
  const apiPort = (api.address() as AddressInfo).port;
  const webPort = await freePort();
  const web = spawn(process.execPath, [VITE_BIN, "--port", String(webPort), "--strictPort"], {
    cwd: join(ROOT_DIR, "packages/web"),
    env: { ...process.env, CHIEF_DEV_API: `http://127.0.0.1:${apiPort}` },
    stdio: "ignore",
  });
  try {
    const base = `http://127.0.0.1:${webPort}`;
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (web.exitCode !== null) throw new Error(`vite exited (code ${web.exitCode}) before it answered`);
      try { if ((await fetch(`${base}/`)).ok) break; } catch { /* not up yet */ }
      if (Date.now() > deadline) throw new Error(`vite did not answer on ${base} within 60 s`);
      await new Promise((res) => setTimeout(res, 250));
    }
    const res = await fetch(`${base}/api/meta`, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(seen).toEqual({ host: `127.0.0.1:${apiPort}`, origin: `http://127.0.0.1:${apiPort}` });
  } finally {
    web.kill("SIGTERM");
    await new Promise<void>((res) => api.close(() => res()));
  }
});
test("E15.3-1 closing the window keeps chief, its runs and its scheduler alive until Quit", async ({ desktop, chief }) => {
  chief.importWorkflow(`name: slow\nnodes:\n  - { id: a, type: agent, prompt: 'A ${fake({ sleep_ms: 4000, output: { answer: 1 } })}' }\n`);
  chief.importWorkflow(`name: tick\nnodes:\n  - { id: a, type: agent, prompt: 'A ${fake({ output: { tick: true } })}' }\n`);
  const d = await desktop.launch({ env: { CHIEF_SCHEDULER_TICK_MS: "1000" } });
  const pid = d.app.process().pid!;
  const sidecar = sidecarsOf(pid)[0][0];
  const start = (workflow: string) => fetch(d.url + "/api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workflow }) }).then((r) => r.json());
  const slow = await start("slow");
  const page = d.page.url();
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await expect.poll(() => d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => [w.isVisible(), w.isDestroyed()]))).toEqual([[false, false]]);
  expect(alive(sidecar)).toBe(true);
  await expect.poll(() => d.log()).toContain("Chief keeps running in the background");
  await expect.poll(async () => (await d.api(`/api/runs/${slow.run.id}`)).run.status, { timeout: 30_000 }).toBe("completed");
  const created = await fetch(d.url + "/api/schedules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workflow: "tick", cron: "* * * * *" }) });
  expect(created.status).toBe(201);
  await expect.poll(async () => (await d.api("/api/runs?workflow=tick")).filter((r: any) => r.status === "completed").length, { timeout: 60_000 }).toBe(1);
  await d.app.evaluate(({ app }) => app.emit("activate"));
  await expect.poll(() => d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()))).toEqual([true]);
  expect(d.page.url()).toBe(page);
  await start("slow");
  await d.app.evaluate(({ app, dialog }) => {
    (globalThis as any).__questions = 0;
    (dialog as any).showMessageBox = async () => { (globalThis as any).__questions++; return { response: 1 }; };
    app.quit();
  });
  await expect.poll(() => d.app.evaluate(() => (globalThis as any).__questions)).toBe(1);
  expect(d.log()).toContain("quit cancelled: 1 run(s) in progress");
  expect(alive(sidecar)).toBe(true);
  await d.app.evaluate(({ dialog }) => { (dialog as any).showMessageBox = async () => ({ response: 0 }); });
  await d.quit();
  await expect.poll(() => alive(sidecar), { timeout: 15_000 }).toBe(false);
  expect(d.log()).toContain("quitting with 1 run(s) in progress");
});
test("E15.112-1 closing the window from fullscreen gives up the Space and hides the window", async ({ desktop }) => {
  // A window in native fullscreen owns a Space; it must leave fullscreen before hiding, or the Space is left black.
  const d = await desktop.launch();
  const winState = () => d.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return { full: w.isFullScreen(), visible: w.isVisible(), destroyed: w.isDestroyed() };
  });
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(true));
  // The transition is asynchronous; wait for it rather than for a timer.
  await expect.poll(winState, { timeout: 15_000 }).toMatchObject({ full: true, visible: true });

  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await expect.poll(winState, { timeout: 15_000 }).toEqual({ full: false, visible: false, destroyed: false });
  expect((await d.api("/api/meta")).api, "the server still answers").toBeGreaterThan(0);

  await d.app.evaluate(({ app }) => app.emit("activate"));
  await expect.poll(winState, { timeout: 15_000 }).toMatchObject({ full: false, visible: true });
  expect(d.page.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
});

test("E10.8-1 the development loop runs chief, not Electron, in the menu bar and the Dock", async ({ desktop }) => {
  // macOS names the app menu and Dock icon from the bundle, so the loop launches a renamed copy of Electron.app.
  const apiPort = await freePort();
  const webPort = await freePort();
  const dev = spawn(process.execPath, [join(ROOT_DIR, "packages/desktop/scripts/dev.ts")], {
    cwd: ROOT_DIR,
    env: { ...desktop.env(), CHIEF_DEV_API: `http://127.0.0.1:${apiPort}`, CHIEF_DEV_WEB_PORT: String(webPort) },
    stdio: "ignore",
  });
  const children: number[] = [];
  try {
    const logPath = join(desktop.root, "logs", "chief.log");
    const appLog = () => (existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
    await expect.poll(appLog, { timeout: 120_000 }).toContain(`development mode: showing http://127.0.0.1:${webPort}`);
    const kids = spawnSync("pgrep", ["-P", String(dev.pid)], { encoding: "utf8" });
    children.push(...(kids.stdout ?? "").trim().split("\n").map(Number).filter(Boolean));
    const commands = children.map((pid) => spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
    expect(commands.length).toBeGreaterThanOrEqual(3);
    expect(commands.filter((c) => c.includes(join(ROOT_DIR, "dist/desktop-dev/Chief.app/Contents/MacOS/Chief"))).length).toBe(1);
    expect(commands.some((c) => c.includes("node_modules/electron/dist/Electron.app"))).toBe(false);
    const bundle = join(ROOT_DIR, "dist/desktop-dev/Chief.app");
    const plist = (key: string) => execSync(`plutil -extract ${key} raw -o - "${join(bundle, "Contents/Info.plist")}"`).toString().trim();
    expect(plist("CFBundleName")).toBe("Chief");
    expect(plist("CFBundleDisplayName")).toBe("Chief");
    expect(plist("CFBundleExecutable")).toBe("Chief");
    expect(existsSync(join(bundle, "Contents/MacOS/Chief"))).toBe(true);
    expect(execSync(`shasum "${join(bundle, "Contents/Resources/icon.icns")}"`).toString().split(" ")[0])
      .toBe(execSync(`shasum "${join(ROOT_DIR, "packages/desktop/assets/icon.icns")}"`).toString().split(" ")[0]);
    // Changing the plist and the executable breaks Electron's signature, and Apple silicon refuses that.
    expect(spawnSync("codesign", ["--verify", "--deep", "--strict", bundle]).status).toBe(0);
  } finally {
    dev.kill("SIGTERM");
    await expect.poll(() => dev.signalCode !== null || dev.exitCode !== null, { timeout: 30_000 }).toBe(true);
    for (const pid of children) await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
  }
});
test("E10.8-2 the app menu is chief's own, and its items do what they say", async ({ desktop }) => {
  const d = await desktop.launch();
  const menu = await d.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items
    .map((i) => [i.label, (i.submenu?.items ?? []).map((s) => s.label || `(${s.type})`)] as [string, string[]]));
  const top = Object.fromEntries(menu);
  expect(Object.keys(top)).toEqual(["Chief", "File", "Edit", "View", "Window", "Help"]);
  for (const want of ["About Chief", "Settings…", "Services", "Hide Chief", "Hide Others", "Show All", "Quit Chief"]) expect(top.Chief, want).toContain(want);
  for (const want of ["Open in Browser", "Restart Server", "Close Window"]) expect(top.File, want).toContain(want);
  for (const want of ["Reload Page", "Actual Size", "Zoom In", "Zoom Out", "Toggle Full Screen"]) expect(top.View, want).toContain(want);
  for (const want of ["Minimize", "Zoom", "Bring All to Front"]) expect(top.Window, want).toContain(want);
  for (const want of ["Copy Diagnostics", "Reveal Log in Finder"]) expect(top.Help, want).toContain(want);
  // A staged run may have the developer tools; the release menu does not.
  expect(top.View).toContain("Toggle Developer Tools");
  const about = await d.app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const i of items) { if (i.label === "About Chief") return i; const f = i.submenu && find(i.submenu.items); if (f) return f; }
    };
    const item = find(Menu.getApplicationMenu()!.items)!;
    return { role: item.role, click: typeof item.click };
  });
  expect(about).toEqual({ role: "about", click: "function" });
  await d.app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const i of items) { if (i.label === "Settings…") return i; const f = i.submenu && find(i.submenu.items); if (f) return f; }
    };
    find(Menu.getApplicationMenu()!.items)!.click();
  });
  await expect(d.page.getByTestId("page-settings")).toBeVisible({ timeout: 15_000 });
  expect(d.page.url()).toBe(`${d.url}/#/settings`);
  await d.app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const i of items) { if (i.label === "Copy Diagnostics") return i; const f = i.submenu && find(i.submenu.items); if (f) return f; }
    };
    find(Menu.getApplicationMenu()!.items)!.click();
  });
  const copied = await d.app.evaluate(({ clipboard }) => clipboard.readText());
  const electron = await d.app.evaluate(() => process.versions.electron);
  expect(copied).toContain(`Chief ${VERSION}`);
  expect(copied).toContain(`Electron ${electron}`);
  expect(copied).toContain(`state ${desktop.root}`);
  expect(copied).toContain(`log ${d.logPath}`);
});
