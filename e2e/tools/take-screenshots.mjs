// README screenshots (15.19) into docs/screenshots/, from a throw-away chief with the fake agent CLIs.
// Run from the repo root after `npm run build:web`:
//
//   node e2e/tools/take-screenshots.mjs [work-folder]
import { chromium } from "@playwright/test";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoRules, demoWorkflows } from "../fixtures/demo.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** Binary names for masked paths (`~/.local/bin/claude`). */
const CLI_BIN = { "claude-code": "claude", codex: "codex", "grok-build": "grok", antigravity: "agy", opencode: "opencode" };
const work = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "chief-shots-")));
const out = join(root, "docs/screenshots");
const flow = join(work, "flows", "daily-slack");
for (const d of [out, flow, join(work, "state")]) mkdirSync(d, { recursive: true });

const ITEMS = [
  { title: "Review the pull request for the export API", kind: "code-review", priority: "P1", url: "https://example.test/pr/12" },
  { title: "Reply to Dana about the release date", kind: "other", priority: "P1", url: "https://example.test/thread/881" },
  { title: "Write the ADR for the queue migration", kind: "doc", priority: "P2", url: "https://example.test/thread/902" },
  { title: "Update the ticket for the login bug", kind: "jira", priority: "P3", url: "https://example.test/browse/APP-431" },
];
const rules = join(work, "rules.json");
/** chief bot's scripted answer; the designer applies its `chief-workflow` block to the canvas. */
const BUILT = {
  name: "weekly-review",
  nodes: [
    { id: "collect", type: "agent", prompt: "Collect this week's shipped changes from the repository and the team's notes." },
    { id: "draft", type: "agent", prompt: "Write the review from:\n{{nodes.collect.output}}" },
    { id: "approve", type: "gate", kind: "ask", prompt: "Show me the draft and ask whether to publish it." },
  ],
  edges: [{ from: "collect", to: "draft" }, { from: "draft", to: "approve" }],
  inputs: {},
};
const block = (tag, value) => "```" + tag + "\n" + JSON.stringify(value, null, 2) + "\n```";
writeFileSync(rules, JSON.stringify([
  ...demoRules(),
  { match: "Summarise what happened in my Slack", turns: [{ text: "Four things need you today. The pull request and the reply to Dana are the urgent ones.\n\n```json\n" + JSON.stringify({ summary: "A quiet day: one review request, one question about the release, and two follow-ups.", items: ITEMS }) + "\n```", cost: 0.21, tokens: { in: 18400, out: 950 } }] },
  { match: "Action item:", turns: [{ output: { result: "Done. Nothing was posted without asking." }, cost: 0.08, tokens: { in: 6200, out: 410 } }] },
  {
    match: "Build a weekly review",
    turns: [{
      text: "Built it: three steps on the canvas — collect what shipped, draft the review from it, then a gate so you approve before anything is published.\n\n" + block("chief-workflow", BUILT),
      cost: 0.03,
      tokens: { in: 4200, out: 620 },
    }],
  },
]));

/** The templates repository's `index.json`, served locally for the Import dialog. */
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
  res.writeHead(404); res.end("not found");
});
await new Promise((ok) => templatesServer.listen(0, "127.0.0.1", ok));

/** What a run taught, for a workflow that learns from its runs. */
const TAKEAWAY = {
  outcome: "Four things needed you; the pull request and the reply to Dana were handled, with nothing posted unasked.",
  learn: [{
    idea: "A request that names a date is the one that turns urgent without warning.",
    why: "The two items you picked both carried a deadline in someone else's words; the two you left had none.",
    here: "Dana's release-date question and the export API review were P1; the ADR and the ticket were not.",
    next: "When you triage, look for a date in the message before you look at who sent it.",
    step: "plan",
  }, {
    idea: "Say what you want done with a message, and the reply writes itself.",
    why: "The items you sent back had no request in them; the ones that went through said who should do what.",
    here: "The reply to Dana was approved as written, because the question had one answer.",
    next: "Before you ask for a draft, name the outcome you want from it.",
    step: "act",
  }],
  check: [{ q: "Two messages arrive: a director asks for thoughts, a teammate asks for a number by Thursday. Which first?", a: "The teammate's: it has a date, and the date is what makes it urgent." }],
  points: [{ text: "Four items were found: one code review, one reply, one ADR, one ticket.", step: "plan" }, { text: "You picked the review and the reply; both were done after asking you.", step: "act" }],
  decisions: [{ text: "You chose two of the four items and left the ADR and the ticket.", step: "choose" }],
  open: ["The ADR for the queue migration and the login bug ticket are still open."], lessons: [], new_since_last: [],
};
const env = {
  ...process.env,
  CHIEF_TEMPLATES_RAW: `http://127.0.0.1:${templatesServer.address().port}`,
  CHIEF_HOME: join(work, "state"),
  CHIEF_CLAUDE_BIN: join(root, "e2e/fixtures/fake-claude.ts"),
  CHIEF_CODEX_BIN: join(root, "e2e/fixtures/fake-codex.ts"),
  CHIEF_GROK_BIN: join(root, "e2e/fixtures/fake-grok.ts"),
  CHIEF_TAKEAWAYS: "off",
  CHIEF_READY_CHECK: "off",
  CHIEF_EXPLAIN: "off",
  CHIEF_ANTIGRAVITY_BIN: join(root, "e2e/fixtures/fake-antigravity.ts"),
  CHIEF_OPENCODE_BIN: join(root, "e2e/fixtures/fake-opencode.ts"),
  CODEX_HOME: join(work, "codex-home"),
  GROK_HOME: join(work, "grok-home"),
  OPENCODE_CONFIG: join(work, "opencode.json"),
  FAKE_AGY_MCP: join(work, "agy-mcp.json"),
  FAKE_CLAUDE_STATE: join(work, "fake-state"),
  FAKE_CLAUDE_RULES: rules,
  CHIEF_MCP_POLL_MS: "40",
};
const cli = join(root, "packages/chief/src/cli.ts");
copyFileSync(join(root, "examples/daily-slack.yaml"), join(flow, "daily-slack.yaml"));
for (const file of [...demoWorkflows(join(work, "flows")), join(flow, "daily-slack.yaml")]) {
  const imported = spawnSync(process.execPath, [cli, "workflow", "import", file], { env, encoding: "utf8" });
  if (imported.status !== 0) throw new Error("import failed:\n" + imported.stdout + imported.stderr);
}

const server = spawn(process.execPath, [cli, "serve", "--port", "0"], { env });
let log = "";
server.stdout.on("data", (d) => (log += d));
server.stderr.on("data", (d) => (log += d));
const until = async (fn, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error("timed out\n" + log); await new Promise((r) => setTimeout(r, 100)); } };
const url = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]);
const api = async (method, path, body) => (await fetch(url + path, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined })).json();
const waitRun = (id, status) => until(async () => { const d = await api("GET", `/api/runs/${id}`); return d.run?.status === status ? d : null; });

try {
  const first = (await api("POST", "/api/runs", { workflow: "daily-slack" })).run.id;
  let d = await waitRun(first, "waiting_gate");
  await api("POST", `/api/gates/${d.gates.find((g) => g.status === "waiting").id}/answer`, { answer: { mode: "one-by-one", selected: [0, 1] } });
  await until(async () => ["waiting_gate", "completed", "failed"].includes((await api("GET", `/api/runs/${first}`)).run.status) && (await api("GET", `/api/runs/${first}`)).node_runs.length > 2);
  const second = (await api("POST", "/api/runs", { workflow: "daily-slack" })).run.id;
  await waitRun(second, "waiting_gate");
  const finish = async (id) => {
    for (;;) {
      const r = await api("GET", `/api/runs/${id}`);
      if (r.run.status === "completed") return;
      const g = r.gates.find((x) => x.status === "waiting");
      if (g) await api("POST", `/api/gates/${g.id}/answer`, { answer: g.kind === "select" ? { mode: "one-by-one", selected: [0, 1] } : g.kind === "approve" ? { decision: "approve" } : { option: "done", text: "" } });
      await new Promise((ok) => setTimeout(ok, 300));
    }
  };
  await finish(first);
  const third = (await api("POST", "/api/runs", { workflow: "daily-slack" })).run.id;
  await waitRun(third, "waiting_gate");
  await finish(third);
  const { readFileSync } = await import("node:fs");
  const all = JSON.parse(readFileSync(rules, "utf8"));
  // First, and over_directive: these prompts quote the runs' prompts, which earlier rules would match.
  all.unshift({ match: "writing the takeaway", over_directive: true, turns: [{ output: TAKEAWAY }] });
  writeFileSync(rules, JSON.stringify(all));
  await api("POST", `/api/runs/${first}/takeaway`);
  await until(async () => (await api("GET", `/api/runs/${first}/takeaway`)).takeaway?.status === "ready");
  for (const text of ["Leave out threads I have already answered.", "Put anything with a date in it first."]) await api("POST", "/api/workflows/daily-slack/notes", { text });
  // Results to read on Today, and one schedule in words on a workflow's page.
  const brief = (await api("POST", "/api/runs", { workflow: "topic-brief", inputs: { brief: { topic: "heat pumps" } } })).run.id;
  await waitRun(brief, "completed");
  const weekly = (await api("POST", "/api/runs", { workflow: "weekly-update", inputs: { update: { project: "export", length: "half a page" } } })).run.id;
  const asked = await waitRun(weekly, "waiting_gate");
  await api("POST", `/api/gates/${asked.gates.find((g) => g.status === "waiting").id}/answer`, { answer: { mode: "one-by-one", selected: [0, 2] } });
  await waitRun(weekly, "completed");
  // 21.1: the weekday one catches up after the Mac slept, so the picture shows the option ticked.
  await api("POST", "/api/schedules", { workflow: "daily-slack", cron: "30 8 * * 1-5", inputs: {}, missed: "catch-up" });
  const off = await api("POST", "/api/schedules", { workflow: "daily-slack", cron: "0 18 * * 5", inputs: {} });
  await api("PATCH", `/api/schedules/${off.id}`, { enabled: false });
  await api("POST", "/api/schedules", { workflow: "weekly-update", cron: "0 16 * * 5", inputs: { update: { project: "export", length: "half a page" } } });

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2 });
  // As a person sees a run: Playwright otherwise starts with "How it ran" open (25.5).
  await page.addInitScript(() => sessionStorage.setItem("chief-run-fold", "closed"));
  /** Masks local paths before a published screenshot; `assertNothingPersonal` then fails on any that remain. */
  const tidy = () => page.evaluate((bins) => {
    const setValue = (sel, value) => { const el = document.querySelector(sel); if (el) el.value = value; };
    const setText = (sel, value) => { const el = document.querySelector(sel); if (el) el.textContent = value; };
    setValue('[data-testid="wf-base-dir"]', "~/.chief/workspace/daily-slack");
    setText('[data-testid="palette-mcp-folder"]', "in ~/.chief/workspace/daily-slack");
    for (const el of document.querySelectorAll('[data-testid="assistant-folder"]')) el.textContent = "in ~/.chief/workspace";
    for (const [name, bin] of Object.entries(bins)) setValue(`[data-testid="setting-${name}-path"]`, `~/.local/bin/${bin}`);
    // MCP command boxes start with the CLI's path; replace only that.
    for (const [name, bin] of Object.entries(bins)) {
      const box = document.querySelector(`[data-testid="mcp-command-line-${name}"]`);
      if (box && box.value) box.value = box.value.replace(/^\S*\/(\S+)/, `~/.local/bin/${bin}`);
    }
    const hint = document.querySelector('[data-testid="setting-workspace-dir"]')?.closest("label")?.querySelector("span.block");
    if (hint) hint.textContent = "Base directory for workflows created in the designer. Empty: ~/.chief/workspace";
  }, CLI_BIN);

  // The work folder is checked too: a temporary path (/var/folders/…) reached the published run-dark.png through Chief
  // bot's footer when only the home folder and the checkout were looked for.
  // What the picture holds is what is checked: fields and text inside the viewport (a path further down the page is
  // not published).
  const assertNothingPersonal = () => page.evaluate(([home, checkout, scratch, scratchReal]) => {
    const bad = [];
    const paths = [[home, "the home folder"], [checkout, "the checkout path"], [scratch, "the work folder"], [scratchReal, "the work folder"]];
    const inView = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    for (const el of document.querySelectorAll("input, textarea")) {
      const v = String(el.value ?? "");
      if (!inView(el.getBoundingClientRect())) continue;
      for (const [p] of paths) if (v.includes(p)) { bad.push(`${el.dataset.testid ?? el.tagName} = ${v}`); break; }
    }
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const hit = paths.find(([p]) => n.textContent.includes(p));
      if (!hit) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      if ([...range.getClientRects()].some(inView)) bad.push(`text in view contains ${hit[1]}: ${n.textContent.trim().slice(0, 120)}`);
    }
    return [...new Set(bad)];
  }, [homedir(), root, work, realpathSync(work)]);

  const shot = async (name) => {
    await tidy();
    const bad = await assertNothingPersonal();
    if (bad.length) throw new Error(`${name} would publish a machine path:\n  ${bad.join("\n  ")}\nMask it in tidy() before taking the picture.`);
    await page.screenshot({ path: join(out, name) });
    console.log("wrote", join("docs/screenshots", name));
  };

  await page.goto(`${url}/#/today`);
  await page.locator(`[data-testid="today-ready-${weekly}"]`).waitFor();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  // The box has the focus; a key pressed while this runs once ended up in the picture.
  await page.locator('[data-testid="today-ask"]').fill("");
  await shot("today.png");

  await page.goto(`${url}/#/workflows/weekly-update`);
  await page.locator('[data-testid="workflow-last"]').waitFor();
  await page.waitForTimeout(400);
  await shot("workflow.png");

  await page.goto(`${url}/#/designer/daily-slack`);
  await page.locator('[data-testid="palette"][data-ready="true"]').waitFor();
  await page.locator('.react-flow__node:has([data-testid="flow-node-plan"])').click();
  await page.locator('[data-testid="node-prompt"]').waitFor();
  await page.waitForTimeout(700);
  await shot("designer.png");

  await page.goto(`${url}/#/runs/${second}`);
  await page.locator('[data-testid="gate-notice"]').waitFor();
  await page.locator('[data-reason="node"]').scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
  await shot("run-gate.png");

  await page.goto(`${url}/#/runs`);
  await page.locator(`[data-testid="run-row-${second}"]`).waitFor();
  await page.setViewportSize({ width: 1360, height: 520 });
  await page.waitForTimeout(300);
  await shot("runs.png");

  await page.setViewportSize({ width: 1360, height: 760 });
  await page.goto(`${url}/#/schedules`);
  await page.locator('[data-testid="schedule-row-1"]').waitFor();
  // The list with its rows, not the form above it.
  await page.locator('[data-testid="schedule-row-2"]').evaluate((el) => el.scrollIntoView({ block: "end" }));
  await page.waitForTimeout(400);
  await shot("schedules.png");

  await page.goto(`${url}/#/settings/agents`);
  await page.locator('[data-testid="providers"]').waitFor();
  await page.locator('[data-testid="provider-claude-code"]').click();
  await page.waitForTimeout(900); // CLI detection
  await shot("settings.png");

  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto(`${url}/#/designer`);
  await page.locator('[data-testid="btn-import"]').click();
  await page.locator('[data-testid="import-template-option-feature-to-jira"]').waitFor();
  await page.locator('[data-testid="import-template-option-daily-slack"]').click();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
  await shot("templates.png");
  await page.locator('[data-testid="modal-close"]').click();

  await page.goto(`${url}/#/workflows/daily-slack`);
  await page.locator('[data-testid="workflow-notes"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot("remembers.png");

  await api("DELETE", "/api/assistant");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${url}/#/designer`);
  await page.locator('[data-testid="assistant-question"]').waitFor();
  await page.locator('[data-testid="assistant-question"]').fill("Build a weekly review: collect what shipped, draft it, and let me approve before it is published.");
  await page.locator('[data-testid="assistant-send"]').click();
  await page.locator('[data-testid="flow-node-collect"]').waitFor({ timeout: 20_000 });
  // The palette's MCP count, not "…": the servers are read a moment after the page.
  await page.locator('[data-testid="palette"][data-ready="true"]').waitFor();
  await page.waitForTimeout(1200);
  // The answer lies over the foot of the canvas: move the steps up, so that all of them are in the picture.
  await page.mouse.move(300, 560);
  await page.mouse.down();
  await page.mouse.move(300, 310, { steps: 8 });
  await page.mouse.up();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
  await shot("chief-bot.png");

  // The theme is read before first render, so reload: a hash `goto` is a same-document navigation.
  await api("PUT", "/api/settings", { theme: "dark" });
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto(`${url}/#/workflows/weekly-update`);
  await page.goto(`${url}/#/runs/${weekly}`);
  await page.reload();
  // The caption needs the panel over the list, not the standalone `#/runs/<id>/full` page.
  await page.locator('[data-testid="run-panel-body"]').waitFor();
  await page.locator('[data-testid="run-status"]').waitFor();
  // Chief bot stays open from the shot before (its state is kept): close it, so the run's panel is over the list.
  if (await page.locator('[data-testid="assistant-close"]').isVisible()) await page.locator('[data-testid="assistant-close"]').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.waitForTimeout(800);
  await shot("run-dark.png");
  await api("PUT", "/api/settings", { theme: "light" });
  await browser.close();
} finally {
  templatesServer.close();
  server.kill("SIGTERM");
}
