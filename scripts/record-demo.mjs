#!/usr/bin/env node
/**
 * Records a 25-30s demo of the web UI (Playwright + ffmpeg) with the fake Claude CLI and a temporary state dir.
 *
 * Outputs:
 *   - ../chief-site/assets/chief-demo.mp4        (H.264, yuv420p, faststart, no audio, < 2.5 MB)
 *   - ../chief-site/assets/chief-demo-poster.png (crisp PNG frame of the run at its question)
 *   - docs/screenshots/chief-demo.gif            (2-pass palette GIF, 12 fps, 960px wide)
 *
 * Run from the chief repository root:
 *   node scripts/record-demo.mjs
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoRules, demoWorkflows } from "../e2e/fixtures/demo.mjs";

if (process.platform === "darwin" && process.arch === "arm64" && !process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE) {
  process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = "mac15-arm64";
}

const { chromium } = await import("@playwright/test");

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const siteAssetsDir = resolve(root, "../chief-site/assets");
const readmeAssetsDir = join(root, "docs/screenshots");
const videoTmpDir = join(root, "tmp/demo-video");

const outMp4 = join(siteAssetsDir, "chief-demo.mp4");
const outPoster = join(siteAssetsDir, "chief-demo-poster.png");
const outGif = join(readmeAssetsDir, "chief-demo.gif");

function checkCommand(cmd) {
  const res = spawnSync(cmd, ["-version"], { stdio: "ignore" });
  if (res.error || res.status !== 0) {
    throw new Error(`${cmd} is required but was not found on PATH.`);
  }
}

function runFfmpeg(args) {
  const res = spawnSync("ffmpeg", args, { stdio: "pipe", encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed (exit ${res.status}):\n${res.stderr}`);
  }
}

function probeDuration(filePath) {
  const res = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
    { encoding: "utf8" },
  );
  if (res.status !== 0) return null;
  const secs = Number(res.stdout.trim());
  return Number.isFinite(secs) ? secs : null;
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

checkCommand("ffmpeg");
checkCommand("ffprobe");

for (const dir of [siteAssetsDir, readmeAssetsDir]) {
  mkdirSync(dir, { recursive: true });
}
rmSync(videoTmpDir, { recursive: true, force: true });
mkdirSync(videoTmpDir, { recursive: true });

const workDir = mkdtempSync(join(tmpdir(), "chief-demo-state-"));
const stateDir = join(workDir, "home");
const fakeStateDir = join(workDir, "fake-state");
mkdirSync(stateDir, { recursive: true });
mkdirSync(fakeStateDir, { recursive: true });

const rulesPath = join(workDir, "rules.json");
writeFileSync(rulesPath, JSON.stringify(demoRules(true)));

const serverEnv = {
  ...process.env,
  CHIEF_HOME: stateDir,
  CHIEF_CLAUDE_BIN: join(root, "e2e/fixtures/fake-claude.ts"),
  CHIEF_CODEX_BIN: "/nonexistent/codex",
  CHIEF_GROK_BIN: "/nonexistent/grok",
  CHIEF_TAKEAWAYS: "off",
  CHIEF_READY_CHECK: "off",
  CHIEF_EXPLAIN: "off",
  CHIEF_ANTIGRAVITY_BIN: "/nonexistent/agy",
  CHIEF_OPENCODE_BIN: "/nonexistent/opencode",
  FAKE_CLAUDE_STATE: fakeStateDir,
  FAKE_CLAUDE_RULES: rulesPath,
  CHIEF_MCP_POLL_MS: "40",
  CHIEF_NO_SEED: "1",
  CHIEF_NO_UPDATE_CHECK: "1",
};

const cliPath = join(root, "packages/chief/src/cli.ts");
// Set `DEMO_PORT` to record beside a Chief already on 8080.
const DEMO_PORT = process.env.DEMO_PORT ?? "8080";
for (const file of demoWorkflows(workDir)) {
  const res = spawnSync(process.execPath, [cliPath, "workflow", "import", file], { env: serverEnv, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`import failed:\n${res.stdout}${res.stderr}`);
}
const server = spawn(process.execPath, [cliPath, "serve", "--port", DEMO_PORT, "--no-open"], {
  cwd: root,
  env: serverEnv,
  stdio: ["ignore", "pipe", "pipe"],
});

let serverLog = "";
server.stdout.on("data", (chunk) => { serverLog += chunk; });
server.stderr.on("data", (chunk) => { serverLog += chunk; });

async function waitUntil(fn, timeoutMs = 20_000) {
  const start = Date.now();
  for (;;) {
    const val = await fn();
    if (val) return val;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out after ${timeoutMs}ms.\nServer output:\n${serverLog}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function stopServer() {
  if (server.exitCode !== null) return;
  await new Promise((resolveStop) => {
    const timer = setTimeout(() => {
      server.kill("SIGKILL");
      resolveStop();
    }, 5000);
    server.once("close", () => {
      clearTimeout(timer);
      resolveStop();
    });
    server.kill("SIGTERM");
  });
}

let rawWebmPath = null;

try {
  const baseUrl = await waitUntil(() => {
    if (server.exitCode !== null) throw new Error(`chief serve exited early (${server.exitCode}):\n${serverLog}`);
    return serverLog.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] ?? null;
  });

  console.log(`Local Web UI ready at ${baseUrl}`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    recordVideo: {
      dir: videoTmpDir,
      size: { width: 1280, height: 800 },
    },
  });

  // As a person sees a run: Playwright otherwise starts with "How it ran" open (25.5).
  await context.addInitScript(() => sessionStorage.setItem("chief-run-fold", "closed"));
  // The folder under Chief bot's box is this script's temporary one.
  await context.addInitScript(() => addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = '[data-testid="assistant-folder"] { visibility: hidden }';
    document.head.append(style);
  }));
  // One result already on Today, so the page is not empty when it opens.
  await fetch(`${baseUrl}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workflow: "topic-brief", inputs: { brief: { topic: "heat pumps" } } }) });
  await waitUntil(async () => (await (await fetch(`${baseUrl}/api/runs/1`)).json()).run?.status === "completed");

  const page = await context.newPage();
  const video = page.video();
  const tid = (id) => page.locator(`[data-testid="${id}"]`);

  // 1. Today: say it in your own words.
  await page.goto(`${baseUrl}/#/today`, { waitUntil: "networkidle" });
  await tid("today-ready-1").waitFor();
  await page.waitForTimeout(1600);
  await tid("today-ask").click();
  await page.keyboard.type("Write this week's update for the export project", { delay: 45 });
  await page.waitForTimeout(700);
  await page.keyboard.press("Enter");

  // 2. Chief bot answers with the run, its value filled in. Start is the person's.
  await tid("assistant-run-start").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(2200);
  await tid("assistant-run-start").click();
  await tid("run-title").waitFor();
  await page.waitForTimeout(600);
  await tid("assistant-close").click();

  // 3. The question, at the top of the run.
  await tid("gate-item-0").waitFor({ timeout: 20_000 });
  await page.mouse.move(10, 10);
  await page.waitForTimeout(500);
  await page.screenshot({ path: outPoster });
  console.log(`Captured poster frame: ${outPoster}`);
  await page.waitForTimeout(1500);
  await tid("gate-item-0").click();
  await page.waitForTimeout(500);
  await tid("gate-item-2").click();
  await page.waitForTimeout(700);
  await tid("gate-select-submit").click();

  // 4. The result, then a schedule from it.
  await tid("run-result").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(3000);
  await tid("schedule-this-when-days").selectOption("5");
  await page.waitForTimeout(700);
  await tid("schedule-this-when-time").fill("16:00");
  await page.waitForTimeout(800);
  await tid("schedule-this-add").click();
  await page.locator('[data-testid="schedule-this"][data-scheduled="true"]').waitFor();
  await page.waitForTimeout(2200);

  // 5. Back to Today: the result to read, and when it runs next.
  await tid("nav-today").click();
  await tid("today-ready-2").waitFor();
  await page.waitForTimeout(2800);

  await context.close();
  rawWebmPath = await video.path();
  await browser.close();
} finally {
  await stopServer();
  rmSync(workDir, { recursive: true, force: true });
}

if (!rawWebmPath || !existsSync(rawWebmPath)) {
  throw new Error("Playwright did not produce a recorded .webm file.");
}

// 3. Post-process with ffmpeg: trim initial loading frames (-ss 1) and export MP4 + 2-pass GIF.
console.log("Encoding MP4...");
runFfmpeg([
  "-ss", "1",
  "-i", rawWebmPath,
  "-c:v", "libx264",
  "-pix_fmt", "yuv420p",
  "-crf", "22",
  "-movflags", "+faststart",
  "-an",
  "-y",
  outMp4,
]);

const palettePath = join(videoTmpDir, "palette.png");
const gifFilter = "fps=12,scale=960:-1:flags=lanczos";

console.log("Encoding 2-pass GIF...");
runFfmpeg([
  "-ss", "1",
  "-i", rawWebmPath,
  "-vf", `${gifFilter},palettegen=stats_mode=diff`,
  "-y",
  palettePath,
]);
runFfmpeg([
  "-ss", "1",
  "-i", rawWebmPath,
  "-i", palettePath,
  "-lavfi", `${gifFilter} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=5`,
  "-y",
  outGif,
]);

rmSync(videoTmpDir, { recursive: true, force: true });
const tmpParent = join(root, "tmp");
try {
  // Remove chief/tmp only if empty.
  rmSync(tmpParent, { recursive: false });
} catch {
  // Non-empty or already removed.
}

console.log("\nDemo assets generated:");
for (const file of [outMp4, outPoster, outGif]) {
  const size = statSync(file).size;
  const dur = file.endsWith(".png") ? null : probeDuration(file);
  const durStr = dur != null ? `${dur.toFixed(1)}s` : "still image";
  console.log(`  - ${file} (${durStr}, ${formatBytes(size)})`);
}

const mp4Size = statSync(outMp4).size;
if (mp4Size > 2.5 * 1024 * 1024) {
  throw new Error(`MP4 exceeded 2.5 MB target (${formatBytes(mp4Size)}).`);
}
