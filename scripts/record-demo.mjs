#!/usr/bin/env node
/**
 * Record a 25-30s product demo video of chief's local Web UI using Playwright + ffmpeg.
 *
 * Uses the stand-in fake Claude CLI and an isolated temporary state directory so the
 * recording is fast, deterministic, and touches no real user data.
 *
 * Outputs:
 *   - ../chief-site/assets/chief-demo.mp4        (H.264, yuv420p, faststart, no audio, < 2.5 MB)
 *   - ../chief-site/assets/chief-demo-poster.png (crisp PNG frame of the DAG + Gate state)
 *   - docs/screenshots/chief-demo.gif            (2-pass palette GIF, 12 fps, 960px wide)
 *
 * Run from the chief repository root:
 *   node scripts/record-demo.mjs
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * The demo, since Phase 17: **pick a template, run it, answer its gate, read what it did** — the shortest way from
 * nothing to a finished run, and the part of the app a newcomer meets first (asked 2026-12-01: *"i want the landing
 * page to stress on the workflow templates import feature"*). Until then it opened on Chief bot building a workflow.
 *
 * The list is the templates repository's own: the same categories and names, served from this machine as the one
 * `index.json` chief reads. The template that is loaded is `daily-slack`, whose file is this repository's
 * `examples/daily-slack.yaml` — what the published template was made from.
 */
const TEMPLATES = { version: 1, categories: [
  { name: "Productivity", templates: [{ name: "daily-slack", description: "Summarise the last day of Slack, pick what to act on, do it with your approval, collect feedback." }] },
  { name: "Lifestyle", templates: [{ name: "trip-planner", description: "Brainstorm trip highlights, pick your favourites, and get a day-by-day itinerary." }] },
  { name: "Education", templates: [{ name: "study-plan", description: "Write a week-by-week study plan, approve or change it, then take a short self-quiz on week one." }] },
  { name: "Engineering", templates: [
    { name: "daily-github", description: "Review requests and mentions on GitHub, then act on the ones you pick." },
    { name: "daily-jira", description: "Jira tickets assigned to you or waiting on you, then act on the ones you pick." },
    { name: "feature-to-jira", description: "Review one feature's requirements with their author until signed off, then plan it in Jira as an epic, stories and subtasks, revise with the team, and estimate." },
  ] },
  { name: "Research", templates: [{ name: "topic-brief", description: "Research a topic on the web, choose the angle, and get a one-page brief with sources." }] },
  { name: "Finance", templates: [{ name: "peter-lynch-stock-analysis", description: "Analyse one stock ticker with Peter Lynch's six categories and checklists, and get a verdict with the evidence behind it." }] },
] };
for (const c of TEMPLATES.categories) for (const t of c.templates) t.folder = `${c.name}/${t.name}`;
const templatesServer = createServer((req, res) => {
  if (req.url === "/index.json") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(TEMPLATES)); }
  if (req.url === "/Productivity/daily-slack/daily-slack.yaml") { res.writeHead(200, { "Content-Type": "text/plain" }); return res.end(readFileSync(join(root, "examples/daily-slack.yaml"))); }
  res.writeHead(404); res.end("not found");
});
await new Promise((ok) => templatesServer.listen(0, "127.0.0.1", ok));

const ITEMS = [
  { title: "Review the pull request for the export API", kind: "code-review", priority: "P1", url: "https://example.test/pr/12" },
  { title: "Reply to Dana about the release date", kind: "other", priority: "P1", url: "https://example.test/thread/881" },
  { title: "Write the ADR for the queue migration", kind: "doc", priority: "P2", url: "https://example.test/thread/902" },
  { title: "Update the ticket for the login bug", kind: "jira", priority: "P3", url: "https://example.test/browse/APP-431" },
];
const rulesPath = join(workDir, "rules.json");
writeFileSync(
  rulesPath,
  JSON.stringify([
    {
      match: "Summarise what happened in my Slack",
      turns: [{
        sleep_ms: 1400,
        text: "Four things need you today. The pull request and the reply to Dana are the urgent ones.\n\n```json\n" + JSON.stringify({ summary: "A quiet day: one review, one reply, one document and one ticket.", items: ITEMS, side_effects: [] }, null, 2) + "\n```",
        cost: 0.04,
        tokens: { in: 6400, out: 480 },
      }],
    },
    { match: "Action item:", turns: [{ sleep_ms: 1100, output: { result: "Done. Nothing was posted without asking." }, cost: 0.03, tokens: { in: 4100, out: 390 } }] },
  ]),
);

const serverEnv = {
  ...process.env,
  CHIEF_HOME: stateDir,
  CHIEF_TEMPLATES_RAW: `http://127.0.0.1:${templatesServer.address().port}`,
  CHIEF_CLAUDE_BIN: join(root, "e2e/fixtures/fake-claude.ts"),
  CHIEF_CODEX_BIN: "/nonexistent/codex",
  CHIEF_GROK_BIN: "/nonexistent/grok",
  CHIEF_TAKEAWAYS: "off",
  CHIEF_ANTIGRAVITY_BIN: "/nonexistent/agy",
  CHIEF_OPENCODE_BIN: "/nonexistent/opencode",
  CHIEF_HERMES_BIN: "/nonexistent/hermes",
  FAKE_CLAUDE_STATE: fakeStateDir,
  FAKE_CLAUDE_RULES: rulesPath,
  CHIEF_MCP_POLL_MS: "40",
  CHIEF_NO_SEED: "1",
  CHIEF_NO_UPDATE_CHECK: "1",
};

const cliPath = join(root, "packages/chief/src/cli.ts");
// 8080 is where a person's own Chief usually is; `DEMO_PORT` records beside it without stopping it.
const DEMO_PORT = process.env.DEMO_PORT ?? "8080";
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

  const page = await context.newPage();
  const video = page.video();

  // 1. Open Workflows › Design on an empty canvas.
  await page.goto(`${baseUrl}/#/designer`, { waitUntil: "networkidle" });
  await page.locator('[data-testid="palette"][data-ready="true"]').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1100);

  // 2. Import: the templates there are, by category. Look down the list, then pick one.
  await page.locator('[data-testid="btn-import"]').click();
  const list = page.locator('[data-testid="import-template-list"]');
  await list.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1300);
  await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }));
  await page.waitForTimeout(1500);
  await list.evaluate((el) => el.scrollTo({ top: 0, behavior: "smooth" }));
  await page.waitForTimeout(900);
  await page.locator('[data-testid="import-template-option-daily-slack"]').click();
  await page.waitForTimeout(800);

  // 3. Load it: the template's steps are on the canvas, ready to read before anything runs. Hold 1500ms+.
  await page.locator('[data-testid="import-template-load"]').click();
  await page.locator('[data-testid="flow-node-plan"]').waitFor({ timeout: 20_000 });
  await page.locator('[data-testid="designer-status"][data-state="saved"]').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1900);

  // 4. Run it, and let it go until it stops at its gate: the items it found, for you to choose from.
  await page.locator('[data-testid="btn-run"]').click();
  const firstItem = page.locator('[data-testid="gate-item-0"]');
  await firstItem.waitFor({ timeout: 20_000 });
  await page.locator('[data-testid="gate-select-submit"]').scrollIntoViewIfNeeded();
  await page.mouse.move(10, 10);
  await page.waitForTimeout(400);

  // Capture crisp PNG poster frame of the run stopped at its gate.
  await page.screenshot({ path: outPoster });
  console.log(`Captured poster frame: ${outPoster}`);

  // Hold 2000ms so the gate is unmistakable.
  await page.waitForTimeout(2000);

  // 5. Choose two items and submit; the work is done for each, and the run asks how it went.
  await firstItem.click();
  await page.waitForTimeout(500);
  await page.locator('[data-testid="gate-item-1"]').click();
  await page.waitForTimeout(650);
  await page.locator('[data-testid="gate-select-submit"]').click();
  const done = page.locator('[data-testid="gate-option-done"]');
  await done.waitFor({ timeout: 30_000 });
  await done.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await done.click();

  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="run-status"]');
      return el && /completed/i.test(el.textContent ?? "");
    },
    { timeout: 20_000 },
  );
  // End on the top of the finished run: its status and its result.
  await page.evaluate(() => document.querySelector('[data-testid="run-title"]')?.scrollIntoView({ block: "center", behavior: "smooth" }));
  await page.waitForTimeout(2400);

  await context.close();
  rawWebmPath = await video.path();
  await browser.close();
} finally {
  templatesServer.close();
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

// Remove temporary .webm and palette files.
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
