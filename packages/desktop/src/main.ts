import { app, BrowserWindow, clipboard, dialog, Menu, nativeTheme, screen, session, shell, type MenuItemConstructorOptions, type Rectangle } from "electron";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chiefRoot, logFile, profileDir } from "./locations.ts";
import { Log } from "./log.ts";
import { loginEnvironment } from "./login-env.ts";
import { decideNavigation, decideWindowOpen, readDataUrl } from "./navigation.ts";
import { Sidecar, SidecarError } from "./sidecar.ts";
import { statusPage } from "./status-page.ts";
import { downloadPage, downloadScript } from "./download-page.ts";
import { checkForUpdate, downloadDmg, downloadState, type Release } from "./update.ts";
/** Main process: a window over a `chief serve` it starts itself (dev plan §3). The page is loaded over HTTP and has no Node. */
const root = chiefRoot();
// Keeps Electron's profile under ~/.chief, not Application Support.
app.setPath("userData", profileDir(root));
app.setName("Chief");
const log = new Log(logFile(root));
const WINDOW_KEY = "desktop.window";
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
let win: BrowserWindow | null = null;
let sidecar: Sidecar | null = null;
let serverEnv: NodeJS.ProcessEnv = process.env;
let lastPath = "/";
let quitting = false;
let confirmingQuit = false;
let restarts = 0;
let restarting = false;
function serverScript(): string {
  if (process.env.CHIEF_DESKTOP_SERVER) return process.env.CHIEF_DESKTOP_SERVER;
  const packaged = join(process.resourcesPath, "server", "chief.mjs");
  return existsSync(packaged) ? packaged : join(app.getAppPath(), "..", "server", "chief.mjs");
}
const origin = () => (sidecar?.port ? `http://127.0.0.1:${sidecar.port}` : "");
/** Set by `npm run dev:desktop` to the Vite page; the window then starts no server of its own. */
const devUrl = process.env.CHIEF_DESKTOP_DEV_URL?.trim() ?? "";
const appOrigin = () => origin() || (devUrl ? new URL(devUrl).origin : "");
function homeUrl(): string {
  if (devUrl) return devUrl + (lastPath === "/" ? "" : lastPath);
  return origin() ? `${origin()}${lastPath}` : "";
}
function show(page: string) {
  win?.loadURL(page).catch(() => { /* replaced by a newer page while loading */ });
  if (win && !win.isVisible()) win.show();
}
function openInApp(path: string) {
  const base = devUrl || origin();
  if (base) show(`${base}${path}`);
}
// Window geometry is stored server-side as a draft.
interface Saved { x: number; y: number; width: number; height: number; maximized?: boolean }
async function loadBounds(): Promise<Saved | null> {
  try {
    const res = await fetch(`${origin()}/api/drafts`, { signal: AbortSignal.timeout(3000) });
    const v = (await res.json())?.[WINDOW_KEY];
    return v && [v.x, v.y, v.width, v.height].every(Number.isFinite) ? v : null;
  } catch { return null; }
}
async function saveBounds() {
  if (!win || win.isDestroyed() || !sidecar?.port) return;
  const b = win.getNormalBounds();
  const value: Saved = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
  try {
    await fetch(`${origin()}/api/drafts/${encodeURIComponent(WINDOW_KEY)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value }), signal: AbortSignal.timeout(3000) });
  } catch { /* the server is gone; the next launch uses the default */ }
}
/** A saved position is used only while it is still on a screen (a monitor may have been disconnected). */
function visible(b: Rectangle): boolean {
  const d = screen.getDisplayMatching(b).workArea;
  return b.x + b.width > d.x + 60 && b.x < d.x + d.width - 60 && b.y >= d.y - 5 && b.y < d.y + d.height - 60;
}
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 480, minHeight: 400, show: false, title: "Chief", backgroundColor: nativeTheme.shouldUseDarkColors ? PAGE_DARK : PAGE_LIGHT,
    // Inset titlebar (15.130): traffic lights sit inside the 72 px left rail.
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 10, y: 12 } } : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  const w = win;
  w.on("page-title-updated", (e) => e.preventDefault());
  let timer: NodeJS.Timeout | undefined;
  const later = () => { clearTimeout(timer); timer = setTimeout(() => void saveBounds(), 400); };
  w.on("resize", later);
  w.on("move", later);
  w.on("closed", () => { win = null; });
  /**
   * Closing hides the window; only Quit stops the server. A native-fullscreen window must leave its Space
   * before `hide()`, or macOS leaves a black Space; `setFullScreen(false)` is async, so hide on `leave-full-screen`.
   */
  const hideToBackground = () => {
    w.hide();
    void saveBounds();
    log.note("window closed; Chief keeps running in the background (runs and schedules continue until Quit)");
  };
  let leavingFullScreen = false;
  w.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    if (leavingFullScreen) return; // a second ⌘W while the Space is closing is not a second close
    if (!w.isFullScreen()) { hideToBackground(); return; }
    leavingFullScreen = true;
    w.once("leave-full-screen", () => {
      leavingFullScreen = false;
      if (!win || win.isDestroyed() || quitting) return;
      hideToBackground();
    });
    w.setFullScreen(false);
  });
  const wc = w.webContents;
  wc.on("did-navigate", (_e, url) => remember(url));
  wc.on("did-navigate-in-page", (_e, url) => remember(url));
  wc.setWindowOpenHandler(({ url }) => {
    const d = decideWindowOpen(url, appOrigin());
    if (d.action === "external") { log.note(`opened in the default browser: ${d.url}`); void shell.openExternal(d.url); }
    else if (d.action === "allow") w.loadURL(url).catch(() => { /* replaced by a newer page */ });
    else if (d.action === "refuse") log.note(`refused to open ${url}: ${d.reason}`);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    const d = decideNavigation(url, appOrigin());
    if (d.action === "allow") return;
    e.preventDefault();
    log.note(`refused to navigate the window to ${url}: ${d.reason}`);
  });
  return w;
}
function remember(url: string) {
  const app = appOrigin();
  if (!app || !url.startsWith(app)) return;
  lastPath = url.slice(app.length) || "/";
}
function watchDownloads() {
  session.defaultSession.on("will-download", (event, item) => {
    const name = item.getFilename() || "download";
    const url = item.getURL();
    const data = url.startsWith("data:") ? readDataUrl(url) : null;
    if (!data) { item.setSaveDialogOptions({ defaultPath: join(app.getPath("downloads"), name) }); return; }
    // The designer's Download is a data: URL; write the bytes ourselves after a save dialog.
    event.preventDefault();
    void (async () => {
      const r = await dialog.showSaveDialog(win ?? undefined as any, { defaultPath: join(app.getPath("downloads"), name) });
      if (r.canceled || !r.filePath) { log.note(`download of ${name} cancelled`); return; }
      try {
        mkdirSync(dirname(r.filePath), { recursive: true });
        writeFileSync(r.filePath, data);
        log.note(`saved ${name} to ${r.filePath}`);
      } catch (e: any) {
        log.note(`could not save ${name} to ${r.filePath}: ${e?.message}`);
        void dialog.showMessageBox({ type: "error", message: `Could not save ${name}`, detail: String(e?.message ?? e) });
      }
    })();
  });
}
function newSidecar(): Sidecar {
  return new Sidecar({
    runtime: process.execPath, script: serverScript(), env: serverEnv, log,
    onLost: (why) => void recoverFromLoss(why.lines),
  });
}
/** Window background while the page loads, so it never flashes the other theme (15.8). */
const PAGE_LIGHT = "#f6f7f9";
const PAGE_DARK = "#080c12";
async function boot(): Promise<boolean> {
  if (devUrl) {
    log.note(`development mode: showing ${devUrl} and starting no server of its own`);
    show(homeUrl());
    await applyWindowTheme();
    return true;
  }
  sidecar = newSidecar();
  const slow = setTimeout(() => show(statusPage({ title: "Starting Chief…", message: "Starting the Chief server.", busy: true })), 1500);
  try {
    await sidecar.start();
  } catch (e) {
    clearTimeout(slow);
    const lines = e instanceof SidecarError ? e.lines : [String((e as Error)?.message ?? e)];
    log.note(`the server did not start: ${(e as Error).message}`);
    show(statusPage({ title: "Chief could not start its server", message: (e as Error).message, lines, logPath: log.file }));
    return false;
  }
  clearTimeout(slow);
  restarts = 0;
  const saved = await loadBounds();
  if (saved && win) {
    const b = { x: saved.x, y: saved.y, width: saved.width, height: saved.height };
    if (visible(b)) win.setBounds(b); else win.setSize(b.width, b.height);
    if (saved.maximized) win.maximize();
  }
  show(`${origin()}${lastPath}`);
  await applyWindowTheme();
  return true;
}
/** The server ended on its own: restart it with backoff and return to the same page. */
async function recoverFromLoss(lines: string[]) {
  if (quitting || restarting) return;
  restarting = true;
  try {
    for (const wait of BACKOFF_MS) {
      show(statusPage({ title: "The Chief server stopped", message: `Starting it again in ${wait / 1000} s. Runs that were in progress are marked interrupted and can be resumed.`, lines, logPath: log.file, busy: true }));
      await new Promise((r) => setTimeout(r, wait));
      if (quitting) return;
      sidecar = newSidecar();
      try {
        await sidecar.start();
        restarts++;
        log.note(`server is back (restart ${restarts})`);
        show(`${origin()}${lastPath}`);
        return;
      } catch (e) {
        lines = e instanceof SidecarError ? e.lines : [String((e as Error)?.message ?? e)];
      }
    }
    show(statusPage({ title: "Chief could not bring its server back", message: "It stopped and did not start again after several tries.", lines, logPath: log.file }));
  } finally { restarting = false; }
}
function revealWindow() {
  if (!win) {
    if (!app.isReady()) return;
    createWindow();
    show(homeUrl() || statusPage({ title: "Chief", message: "Starting…", busy: true }));
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
/** Quit interrupts running runs, so confirm when any are running; runs waiting at a gate do not count. */
async function confirmAndQuit(): Promise<void> {
  confirmingQuit = true;
  try {
    const running = await runningCount();
    if (!quitting && running > 0) {
      const { response } = await dialog.showMessageBox({
        type: "warning",
        message: `${running} run${running === 1 ? " is" : "s are"} in progress.`,
        detail: "Quitting stops the Chief server and interrupts " + (running === 1 ? "that run" : "those runs") + ". They can be resumed next time; schedules stop until Chief runs again.",
        buttons: ["Quit Anyway", "Keep Running"],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (response !== 0) {
        log.note(`quit cancelled: ${running} run(s) in progress`);
        return;
      }
    }
    quitting = true;
    if (running > 0) log.note(`quitting with ${running} run(s) in progress; they are marked interrupted`);
    await saveBounds();
    await sidecar?.stop();
    app.exit(0);
  } finally {
    confirmingQuit = false;
  }
}
/** Syncs `nativeTheme.themeSource` and the window background with Settings › Appearance (15.8, 15.130). */
async function applyWindowTheme(): Promise<void> {
  const base = devUrl || origin();
  if (!base || !win || win.isDestroyed()) return;
  let theme = "system";
  try {
    const res = await fetch(`${base}/api/settings`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) theme = String(((await res.json()) as Record<string, unknown>).theme ?? "system");
  } catch { /* the server is not up yet: the system's setting is the guess */ }
  const source = theme === "dark" || theme === "light" || theme === "system" ? theme : "system";
  nativeTheme.themeSource = source;
  const dark = source === "dark" || (source === "system" && nativeTheme.shouldUseDarkColors);
  win.setBackgroundColor(dark ? PAGE_DARK : PAGE_LIGHT);
}
function watchThemeChanges() {
  session.defaultSession.webRequest.onCompleted(
    { urls: ["http://127.0.0.1:*/api/settings*", "http://localhost:*/api/settings*"] },
    (details) => {
      if (details.method === "PUT" || details.method === "PATCH") void applyWindowTheme();
    },
  );
  nativeTheme.on("updated", () => {
    if (!win || win.isDestroyed()) return;
    if (nativeTheme.themeSource === "system") {
      win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? PAGE_DARK : PAGE_LIGHT);
    }
  });
}
async function restartServer() {
  if (restarting) return;
  if (devUrl) {
    log.note("development mode: reloading the page; the server is the development loop's");
    win?.webContents.reload();
    return;
  }
  restarting = true;
  try {
    show(statusPage({ title: "Restarting the Chief server…", message: "Stopping the server and starting it again.", busy: true }));
    await sidecar?.stop();
  } finally { restarting = false; }
  await boot();
}
function diagnostics(): string {
  return [
    `Chief ${app.getVersion()}`,
    `Electron ${process.versions.electron}, Node ${process.versions.node}, Chromium ${process.versions.chrome}`,
    `macOS ${process.getSystemVersion()}`,
    `state ${root}`,
    `log ${log.file}`,
    `app ${app.isPackaged ? `packaged (${app.getAppPath()})` : `development (${app.getAppPath()})`}`,
    `page ${homeUrl() || "(no server)"}`,
  ].join("\n");
}
function buildMenu() {
  const version = app.getVersion();
  // No copyright line here: the notice travels in the bundled `LICENSE` (Contents/Resources/server/LICENSE).
  app.setAboutPanelOptions({
    applicationName: "Chief",
    applicationVersion: version,
    credits: "A local-first workflow orchestrator for agent CLIs. Apache-2.0.",
  });
  const template: MenuItemConstructorOptions[] = [
    {
      label: "Chief",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Check for Updates…", click: () => void checkForUpdates({ manual: true }) },
        { type: "separator" },
        { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => openInApp("/#/settings") },
        // Schedules fire only while Chief runs (15.6). Off by default.
        {
          label: "Start Chief at Login", type: "checkbox", checked: app.getLoginItemSettings().openAtLogin,
          click: (item) => { app.setLoginItemSettings({ openAtLogin: item.checked }); log.note(`start at login: ${item.checked ? "on" : "off"}`); },
        },
        { type: "separator" },
        { role: "services", submenu: [] },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: "Open in Browser", accelerator: "Shift+CmdOrCtrl+O", click: () => { const url = homeUrl(); if (url) void shell.openExternal(url); } },
        { type: "separator" },
        { label: "Restart Server", accelerator: "Shift+CmdOrCtrl+R", click: () => void restartServer() },
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload", label: "Reload Page" },
        { type: "separator" },
        { role: "resetZoom", label: "Actual Size" },
        { role: "zoomIn", label: "Zoom In" },
        { role: "zoomOut", label: "Zoom Out" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ type: "separator" } as const, { role: "toggleDevTools" } as const]),
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "Copy Diagnostics", click: () => clipboard.writeText(diagnostics()) },
        { label: "Reveal Log in Finder", click: () => shell.showItemInFolder(log.file) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  app.dock?.setMenu(Menu.buildFromTemplate([
    { label: "Open Chief", click: () => revealWindow() },
    { type: "separator" },
    { role: "quit", label: "Quit Chief" },
  ]));
}
/** Offers the newest release's .dmg; no silent install (see update.ts). `CHIEF_NO_UPDATE_CHECK=1` skips the automatic check. */
let checking = false;
async function checkForUpdates(opts: { manual?: boolean } = {}): Promise<void> {
  if (checking) return;
  if (!opts.manual && process.env.CHIEF_NO_UPDATE_CHECK) return;
  const current = app.getVersion();
  checking = true;
  try {
    const release = await checkForUpdate(current, { url: process.env.CHIEF_UPDATE_URL || undefined });
    if (!release) {
      if (opts.manual) await dialog.showMessageBox({ type: "info", message: `Chief ${current} is the newest version.`, detail: "You are up to date.", buttons: ["OK"] });
      return;
    }
    log.note(`Chief ${release.version} is available (this is ${current})`);
    const { response } = await dialog.showMessageBox({
      type: "info",
      message: `Chief ${release.version} is available.`,
      detail: `You have ${current}. Chief will download the installer and open it: drag Chief onto Applications, replacing the old copy. Your workflows, runs and settings stay in ~/.chief and are not touched.`,
      buttons: ["Download and Open", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
    await offerDownload(release);
  } catch (e: any) {
    log.note(`could not check for updates: ${e?.message ?? e}`);
    if (opts.manual) await dialog.showMessageBox({ type: "warning", message: "Could not check for updates.", detail: String(e?.message ?? e), buttons: ["OK"] });
  } finally {
    checking = false;
  }
}
/** 26.17: a window of its own, so it is there whatever page Chief is on and when its window is closed; the Dock icon shows it too. */
function showDownload(version: string) {
  const stop = new AbortController();
  const parent = win && win.isVisible() && !win.isDestroyed() ? win.getBounds() : null;
  const size = { width: 420, height: 116 };
  const w = new BrowserWindow({
    ...size, useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, title: "Chief update", show: false,
    ...(parent ? { x: Math.round(parent.x + (parent.width - size.width) / 2), y: Math.round(parent.y + parent.height / 3) } : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? PAGE_DARK : PAGE_LIGHT,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  w.on("page-title-updated", (e) => e.preventDefault());
  let over = false;
  const bar = (v: number) => { if (win && !win.isDestroyed()) win.setProgressBar(v); };
  w.on("closed", () => { clearTimeout(timer); bar(-1); if (!over) stop.abort(); });
  const loaded = w.loadURL(downloadPage()).then(() => { if (!w.isDestroyed()) w.show(); }).catch(() => { /* closed while it loaded */ });
  const started = Date.now();
  let latest: [number, number | null] = [0, null], timer: NodeJS.Timeout | undefined;
  const draw = () => {
    timer = undefined;
    const s = downloadState(version, ...latest, Date.now() - started);
    bar(s.percent === null ? 2 : s.percent / 100);
    void loaded.then(() => { if (!w.isDestroyed()) return w.webContents.executeJavaScript(downloadScript(s)); }).catch(() => { /* closed meanwhile */ });
  };
  return {
    signal: stop.signal,
    update(got: number, total: number | null) {
      // A chunk arrives hundreds of times a second; the window is redrawn ten times, always with the newest.
      latest = [got, total];
      timer ??= setTimeout(draw, 100);
    },
    done() { over = true; clearTimeout(timer); if (!w.isDestroyed()) w.destroy(); bar(-1); },
  };
}
async function offerDownload(release: Release): Promise<void> {
  const dir = app.getPath("downloads");
  const shown = showDownload(release.version);
  try {
    shown.update(0, null);
    const file = await downloadDmg(release, dir, { onProgress: shown.update, signal: shown.signal });
    shown.done();
    log.note(`downloaded ${file.name} to ${dir}`);
    const err = await shell.openPath(file.path);
    if (err) throw new Error(err);
  } catch (e: any) {
    shown.done();
    if (shown.signal.aborted) { log.note(`download of Chief ${release.version} cancelled`); return; }
    log.note(`could not download Chief ${release.version}: ${e?.message ?? e}`);
    await dialog.showMessageBox({
      type: "warning",
      message: `Could not download Chief ${release.version}.`,
      detail: `${e?.message ?? e}\n\nThe release page opens instead, where the installer can be downloaded by hand.`,
      buttons: ["Open Release Page", "OK"],
      defaultId: 0,
      cancelId: 1,
    }).then(({ response }) => { if (response === 0) void shell.openExternal(release.page); });
  }
}
async function runningCount(): Promise<number> {
  const base = devUrl || origin();
  if (!base) return 0;
  try {
    const res = await fetch(`${base}/api/runs?limit=200`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return 0;
    const runs = (await res.json()) as { status: string }[];
    return runs.filter((r) => r.status === "running").length;
  } catch { return 0; }
}
if (!app.requestSingleInstanceLock()) {
  // A second instance would mean two servers and schedulers over one database.
  log.note("another Chief window is already open; leaving it to that one");
  app.exit(0);
} else {
  app.on("second-instance", () => {
    revealWindow();
  });
  app.on("before-quit", (e) => {
    if (quitting || confirmingQuit) return;
    e.preventDefault();
    void confirmAndQuit();
  });
  // Closing the window is not quitting: the server, runs and scheduler keep going until Quit.
  app.on("window-all-closed", () => { /* macOS keeps the app running; nothing to do */ });
  app.on("activate", () => {
    if (!app.isReady()) return;
    if (!win) { createWindow(); show(homeUrl() || statusPage({ title: "Chief", message: "Starting…", busy: true })); return; }
    revealWindow();
  });
  void app.whenReady().then(async () => {
    log.note(`Chief ${app.getVersion()} starting (Electron ${process.versions.electron}, Node ${process.versions.node}); state in ${root}`);
    buildMenu();
    watchDownloads();
    watchThemeChanges();
    createWindow();
    if (!devUrl) {
      const login = await loginEnvironment(process.env);
      log.note(`environment from ${login.from}`);
      serverEnv = login.env;
    }
    await boot();
    // Last, so a slow or failing check never delays startup.
    void checkForUpdates();
  });
}
