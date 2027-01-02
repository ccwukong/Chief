import type { Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chooseWorkflow, expect, fake, FAKE_ANTIGRAVITY, FAKE_CODEX, FAKE_GROK, FAKE_OPENCODE, ROOMY_LAYOUT_KEYS, ROOT_DIR, showInput, showSettings, showStep, showStepClosed, test as base, type Server, roomyLayout, openInputSetPanel, gotoRuns, saveAndStartInputSet, pressRun, openBot } from "../helpers";

const test = base.extend<{ boot: (opts?: { env?: Record<string, string>; compact?: boolean }) => Promise<Server> }>({
  boot: async ({ chief }, use) => {
    const started: Server[] = [];
    await use(async (opts) => { const s = await chief.serve(opts); started.push(s); if (!opts?.compact) await roomyLayout(s); return s; });
    for (const s of started) await s.stop();
  },
});

const tid = (page: Page, id: string) => page.getByTestId(id);
const wfTab = (page: Page) => tid(page, "tab-workflow").click();
const stepTab = (page: Page) => tid(page, "tab-step").click();
const flowNode = (page: Page, id: string) => page.locator(`.react-flow__node:has([data-testid="flow-node-${id}"])`);
/** Drag a palette entry onto the canvas; repeated only if no node appeared (a mouse drag can miss with several windows open). */
async function drop(page: Page, palette: string, x: number, y: number) {
  // The MCP servers arrive after the page; until then the entries below them still move.
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  const nodes = page.locator(".react-flow__node");
  const before = await nodes.count();
  for (let attempt = 0; attempt < 3; attempt++) {
    await tid(page, palette).dragTo(tid(page, "canvas"), { targetPosition: { x, y } });
    try { await expect(nodes).toHaveCount(before + 1, { timeout: 1500 }); return; } catch { /* try again */ }
  }
  await expect(nodes).toHaveCount(before + 1);
}
/** Drop an Agent block restricted to one MCP server; the node is named after the server. */
async function dropAgentWith(page: Page, server: string, x: number, y: number) {
  await drop(page, "palette-agent", x, y);
  await tid(page, "node-id").fill(server);
  await tid(page, "node-mcp-all").uncheck();
  await tid(page, `node-mcp-${server}`).check();
}
async function connect(page: Page, from: string, to: string) {
  const a = await flowNode(page, from).locator(".react-flow__handle-bottom").boundingBox();
  const b = await flowNode(page, to).locator(".react-flow__handle-top").boundingBox();
  await page.mouse.move(a!.x + a!.width / 2, a!.y + a!.height / 2);
  await page.mouse.down();
  await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2, { steps: 12 });
  await page.mouse.up();
}
/** The shell remembers which workflow is open. That is not an unsaved designer edit. */
const SHELL_WORKFLOW_DRAFTS = ["runs:workflow", "schedule:new:workflow", "workflow:last"];
const drafts = async (page: Page, srv: Server) => {
  await page.waitForFunction(() => !(window as any).__chiefDraftWrites);
  // The layout choices every case starts with are stored as drafts too; leave them out.
  return Object.keys((await srv.api("GET", "/api/drafts")).body).filter((k) => !ROOMY_LAYOUT_KEYS.includes(k) && !SHELL_WORKFLOW_DRAFTS.includes(k)).sort();
};
/** Reload once what was typed has been handed to the server. */
const refresh = async (page: Page) => {
  await page.waitForFunction(() => !(window as any).__chiefDraftWrites);
  await page.reload();
};
/** There is no Save button: wait until autosave reports the canvas stored as the workflow. */
async function saved(page: Page, name: string, version?: number) {
  const st = tid(page, "autosave-status");
  await expect(st).toHaveAttribute("data-dirty", "false", { timeout: 15_000 });
  await expect(st).toHaveAttribute("data-state", "saved");
  await expect(st).toContainText(version ? `${name} v${version}` : name);
}
/** Wait until autosave has found the canvas is not a valid workflow yet. */
const blocked = (page: Page) => expect(tid(page, "autosave-status")).toHaveAttribute("data-state", "blocked", { timeout: 15_000 });
const newWorkflow = async (page: Page, name: string, baseDir?: string) => {
  await tid(page, "btn-new").click();
  await expect(tid(page, "new-wf-panel")).toBeVisible();
  await tid(page, "new-wf-name").fill(name);
  if (baseDir) await tid(page, "new-wf-base-dir").fill(baseDir);
  await tid(page, "new-wf-create").click();
  await expect(tid(page, "new-wf-panel")).toHaveCount(0);
};
const importYaml = async (page: Page, yaml: string) => {
  await tid(page, "btn-import").click();
  await tid(page, "import-tab-yaml").click();
  await tid(page, "import-yaml").fill(yaml);
  await tid(page, "import-load").click();
  await expect(tid(page, "import-modal")).toHaveCount(0);
};

test("E9.1-2 the web UI has no backlog", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/");
  await expect(tid(page, "nav-workflows")).toBeVisible();
  await expect(tid(page, "nav-backlog")).toHaveCount(0);
  await expect(page.getByText(/backlog/i)).toHaveCount(0);
  await page.goto(srv.url + "/#/backlog");
  await expect(page.getByText("Page not found.")).toBeVisible();
  await page.goto(srv.url + "/#/designer");
  await drop(page, "palette-gate", 300, 200);
  await tid(page, "node-kind").selectOption("select");
  await expect(tid(page, "side-panel")).not.toContainText(/backlog/i);
});

test("E9.2-8 the run page replays the recorded messages step by step", async ({ chief, boot, page }) => {
  const tools = [{ name: "mcp__claude_ai_Slack__slack_search_channels", input: { query: "general" }, result: "found #general" }];
  chief.importWorkflow(`
name: replayed
nodes:
  - { id: plan, type: agent, mcp: [slack], prompt: 'Plan the day ${fake({ tools, output: { summary: "quiet" } })}' }
  - { id: broken, type: script, run: nope.sh }
edges: [plan -> broken]
`);
  chief.file("nope.sh", "echo 'cannot continue' >&2\nexit 3\n");
  chief.importWorkflow("name: other\nnodes:\n  - { id: z, type: agent, prompt: other }\n");
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "replayed" });
  await srv.api("POST", "/api/runs", { workflow: "other" });
  await chief.until(async () => (await srv.api("GET", "/api/runs/1")).body.run.status === "failed");
  const total = (await srv.api("GET", "/api/runs/1/transcript")).body.length;

  await gotoRuns(page, srv.url);
  await expect(tid(page, "run-row-2")).toBeVisible();
  await chooseWorkflow(page, "replayed");
  await expect(tid(page, "run-row-2")).toHaveCount(0);
  await expect(tid(page, "run-row-1")).toBeVisible();
  await tid(page, "run-row-1").click();

  await expect(tid(page, "replay-count")).toHaveText(`(${total} recorded messages)`);
  await expect(tid(page, "replay-position")).toHaveText(`1 / ${total}`);
  await expect(tid(page, "replay-kind")).toHaveText("run_input");
  await expect(tid(page, "replay-prev")).toBeDisabled();

  const kinds: string[] = [];
  for (let i = 0; i < total; i++) {
    kinds.push((await tid(page, "replay-kind").textContent())!);
    if (kinds.at(-1) === "prompt") break;
    await tid(page, "replay-next").click();
  }
  expect(kinds.slice(0, 5)).toEqual(["run_input", "run_started", "node_running", "command", "prompt"]);
  await expect(tid(page, "replay-content")).toContainText("Plan the day");
  await expect(tid(page, "replay-content")).toContainText("Output contract");
  await expect(tid(page, "replay-head")).toContainText("→ to worker");
  await expect(tid(page, "replay-head")).toContainText("node plan");

  await page.locator('[data-testid^="replay-row-"][data-kind="tool_use"]').click();
  await expect(tid(page, "replay-content")).toContainText('"query": "general"');
  await expect(tid(page, "replay-head")).toContainText("slack_search_channels");
  await tid(page, "replay-next").click();
  await expect(tid(page, "replay-kind")).toHaveText("tool_result");
  await expect(tid(page, "replay-content")).toHaveText("found #general");
  await tid(page, "replay-prev").click();
  await expect(tid(page, "replay-kind")).toHaveText("tool_use");

  await tid(page, "replay-node").selectOption("broken");
  await expect(page.locator('[data-testid^="replay-row-"]')).toHaveCount(6);
  await page.locator('[data-testid^="replay-row-"][data-kind="stderr"]').click();
  await expect(tid(page, "replay-content")).toHaveText("cannot continue");
  await page.locator('[data-testid^="replay-row-"][data-kind="node_failed"]').click();
  await expect(tid(page, "replay-content")).toContainText("script exited with code 3");

  await tid(page, "replay-node").selectOption("");
  await page.locator('[data-testid^="replay-row-"]').nth(total - 3).click();
  await tid(page, "replay-play").click();
  await expect(tid(page, "replay-position")).toHaveText(`${total} / ${total}`, { timeout: 10_000 });
  await expect(tid(page, "replay-kind")).toHaveText("run_failed");
  await expect(tid(page, "replay-next")).toBeDisabled();
});

test("E9.3-1 designer edits are kept across a refresh, valid or not", async ({ chief, boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await dropAgentWith(page, "slack", 320, 160);
  await tid(page, "node-id").fill("plan");
  await tid(page, "node-prompt").fill("Summarise my Slack.\nSecond line that must not be lost.");
  await wfTab(page);
  await tid(page, "wf-inputs").fill('{"hours": 8}');
  await tid(page, "wf-base-dir").fill(chief.dir);

  await blocked(page);
  await expect(tid(page, "validation-errors")).toContainText("Give the workflow a name");
  await expect(tid(page, "validation-errors")).toContainText("Name field at the top of this page");
  await expect(tid(page, "wf-name")).toHaveAttribute("aria-invalid", "true");
  expect(await drafts(page, srv)).toEqual(["designer:__new__"]);
  expect((await srv.api("GET", "/api/workflows")).body).toEqual([]);
  await refresh(page);
  await expect(tid(page, "draft-notice")).toHaveCount(0);
  await expect(tid(page, "flow-node-plan")).toBeVisible();
  await wfTab(page);
  await expect(tid(page, "wf-inputs")).toHaveValue('{"hours": 8}');
  await flowNode(page, "plan").click();
  await expect(tid(page, "node-prompt")).toHaveValue("Summarise my Slack.\nSecond line that must not be lost.");
  await expect(tid(page, "node-mcp-slack")).toBeChecked();

  await wfTab(page);
  await tid(page, "wf-name").fill("drafted");
  await saved(page, "drafted", 1);
  expect(await drafts(page, srv)).toEqual([]);
  expect((await srv.api("GET", "/api/workflows/drafted")).body.definition.nodes[0].prompt).toContain("Second line that must not be lost.");
  await refresh(page);
  await expect(tid(page, "flow-node-plan")).toBeVisible();
  await expect(tid(page, "draft-notice")).toHaveCount(0);

  await flowNode(page, "plan").click();
  await tid(page, "node-prompt").fill("");
  await drop(page, "palette-gate", 320, 420);
  await blocked(page);
  expect(await drafts(page, srv)).toEqual(["designer:drafted"]);
  await refresh(page);
  await expect(tid(page, "draft-notice")).toHaveCount(0);
  await expect(tid(page, "flow-node-gate")).toBeVisible();
  await flowNode(page, "plan").click();
  await expect(tid(page, "node-prompt")).toHaveValue("");
  await blocked(page);
  const kept = (await srv.api("GET", "/api/workflows/drafted")).body.definition;
  expect(kept.nodes).toHaveLength(1);
  expect(kept.nodes[0].prompt).toContain("Second line that must not be lost.");

  // Undoing the two edits puts the canvas back to the stored workflow, with no working copy left.
  await expect(tid(page, "draft-discard")).toHaveCount(0);
  await expect(tid(page, "flow-node-gate")).toBeVisible();
  await flowNode(page, "gate").click();
  await tid(page, "node-delete").click();
  await expect(tid(page, "flow-node-gate")).toHaveCount(0);
  await flowNode(page, "plan").click();
  await tid(page, "node-prompt").fill("Summarise my Slack.\nSecond line that must not be lost.");
  await saved(page, "drafted", 1);
  expect(await drafts(page, srv)).toEqual([]);
});

test("E9.3-2 gate answers in progress survive a refresh and are cleared once sent", async ({ chief, boot, page }) => {
  chief.importWorkflow(`
name: gates
inputs: { items: [{ title: "First", priority: P1 }, { title: "Second", priority: P2 }, { title: "Third", priority: P0 }] }
nodes:
  - { id: pick, type: gate, kind: select, from: "{{inputs.items}}" }
  - { id: ok, type: gate, kind: approve, value: "Original announcement text" }
  - { id: fb, type: gate, kind: input, options: [done, redo] }
  - { id: end, type: agent, prompt: 'got {{nodes.ok.output.value}} / {{nodes.fb.output.text}} / {{nodes.pick.output.selected}}' }
edges: [pick -> ok, ok -> fb, fb -> end]
`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "gates" });
  await page.goto(srv.url + "/#/runs/1");

  await tid(page, "gate-item-0").check();
  await tid(page, "gate-item-2").check();
  await tid(page, "gate-priority-cutoff").fill("P1");
  await refresh(page);
  await expect(tid(page, "gate-item-0")).toBeChecked();
  await expect(tid(page, "gate-item-1")).not.toBeChecked();
  await expect(tid(page, "gate-item-2")).toBeChecked();
  await expect(tid(page, "gate-priority-cutoff")).toHaveValue("P1");
  await tid(page, "gate-select-submit").click();

  await tid(page, "gate-edit").click(); // the proposal is shown for reading, and the box to edit it is one click away
  await expect(tid(page, "gate-value")).toHaveValue("Original announcement text");
  await tid(page, "gate-value").fill("A long, carefully edited announcement\nthat took a while to write.");
  await tid(page, "gate-text").fill("please keep the second line");
  await refresh(page);
  await expect(tid(page, "gate-value")).toHaveValue("A long, carefully edited announcement\nthat took a while to write.");
  await expect(tid(page, "gate-text")).toHaveValue("please keep the second line");
  await tid(page, "gate-approve").click();

  await expect(tid(page, "gate-option-done")).toBeVisible();
  await expect(tid(page, "gate-text")).toHaveValue("");
  await tid(page, "gate-text").fill("Feedback typed before an accidental refresh.");
  await refresh(page);
  await expect(tid(page, "gate-text")).toHaveValue("Feedback typed before an accidental refresh.");
  await tid(page, "gate-option-done").click();
  await expect(tid(page, "run-status")).toHaveText("completed");

  const prompt = chief.calls()[0].prompt;
  expect(prompt).toContain("that took a while to write.");
  expect(prompt).toContain("Feedback typed before an accidental refresh.");
  expect(prompt).toContain('"title": "Third"');
  expect(prompt).not.toContain('"title": "Second"');
  expect((await drafts(page, srv)).filter((k) => k.startsWith("gate:"))).toEqual([]);
});

test("E9.3-3 a collection being prepared, settings and import text survive a refresh", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: alpha\nnodes:\n  - { id: a, type: agent, prompt: 'hi {{inputs.who}}' }\n");
  chief.importWorkflow("name: beta\ninputs: { who: nobody }\nnodes:\n  - { id: a, type: agent, prompt: 'hello {{inputs.who}}' }\n");
  const srv = await boot();

  await page.goto(srv.url + "/#/runs");
  await openInputSetPanel(page);
  await tid(page, "input-set-workflow").selectOption("beta");
  await tid(page, "input-set-name").fill("The whole team");
  await tid(page, "new-run-inputs-view-json").click();
  await tid(page, "new-run-inputs").fill('{"who": "the whole team"}');
  await refresh(page);
  await openInputSetPanel(page);
  // A new form's draft is kept per workflow (15.129), so it comes back once beta is chosen again (18.6).
  await tid(page, "input-set-workflow").selectOption("beta");
  await expect(tid(page, "input-set-name")).toHaveValue("The whole team");
  await tid(page, "new-run-inputs-view-json").click();
  await expect(tid(page, "new-run-inputs")).toHaveValue('{"who": "the whole team"}');

  await saveAndStartInputSet(page);
  await expect(tid(page, "run-status")).toHaveText("completed");
  expect(chief.calls()[0].prompt).toContain("hello the whole team");
  // Starting a run leaves the page on its Runs tab; the collection is on the other one.
  await page.goto(srv.url + "/#/runs");
  await tid(page, "runs-tab-input-sets").click();
  await expect(tid(page, "input-set-row-1")).toContainText("The whole team");
  await expect(tid(page, "input-set-filled-1")).toHaveText("1 of 1 field");

  await page.goto(srv.url + "/#/settings");
  await expect(tid(page, "setting-output-size-limit")).toHaveValue("20000");
  await tid(page, "setting-output-size-limit").fill("5000");
  await tid(page, "setting-workspace-dir").fill("~/draft-test");
  await expect(tid(page, "settings-status")).toHaveAttribute("data-state", "saved");
  await expect.poll(async () => (await srv.api("GET", "/api/settings")).body).toMatchObject({ "output-size-limit": 5000, "workspace-dir": "~/draft-test" });
  await refresh(page);
  await expect(tid(page, "setting-output-size-limit")).toHaveValue("5000");
  await expect(tid(page, "setting-workspace-dir")).toHaveValue("~/draft-test");
  await tid(page, "setting-output-size-limit").fill("fifty");
  await expect(tid(page, "settings-status")).toHaveAttribute("data-state", "invalid");
  await refresh(page);
  await expect(tid(page, "setting-output-size-limit")).toHaveValue("fifty");
  await expect(tid(page, "settings-status")).toHaveAttribute("data-state", "invalid");
  await expect(tid(page, "error")).toContainText("output size limit must be a whole number");
  expect((await srv.api("GET", "/api/settings")).body["output-size-limit"]).toBe(5000);
  await tid(page, "setting-output-size-limit").fill("6000");
  await expect(tid(page, "settings-status")).toHaveAttribute("data-state", "saved");
  await expect.poll(async () => (await srv.api("GET", "/api/settings")).body["output-size-limit"]).toBe(6000);
  expect((await drafts(page, srv)).filter((k) => k.startsWith("settings"))).toEqual([]);

  await page.goto(srv.url + "/#/designer");
  await tid(page, "btn-import").click();
  await tid(page, "import-tab-yaml").click();
  await tid(page, "import-yaml").fill("name: half-pasted\nnodes:\n  - id: a");
  await refresh(page);
  await tid(page, "btn-import").click();
  await expect(tid(page, "import-yaml")).toHaveValue("name: half-pasted\nnodes:\n  - id: a");
});

test("E9.4-1 every connection is an arrow and the nodes that run first are marked", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await importYaml(page, `
name: arrows
nodes:
  - { id: first, type: agent, prompt: a }
  - { id: second, type: agent, prompt: b }
  - { id: third, type: agent, prompt: c }
  - { id: alone, type: agent, prompt: d }
edges: [first -> second, second -> third]
`);
  const paths = page.locator(".react-flow__edge-path");
  await expect(paths).toHaveCount(2);
  for (const marker of await paths.evaluateAll((els) => els.map((e) => e.getAttribute("marker-end")))) expect(marker).toMatch(/^url\(.+\)$/);
  const id = (await paths.first().getAttribute("marker-end"))!.match(/#([^'")]+)/)![1];
  await expect(page.locator(`marker[id="${id}"]`)).toHaveCount(1);
  const y = async (n: string) => (await flowNode(page, n).boundingBox())!.y;
  expect(await y("first")).toBeLessThan(await y("second"));
  expect(await y("second")).toBeLessThan(await y("third"));

  await expect(tid(page, "runs-first-first")).toHaveText("runs first");
  await expect(tid(page, "runs-first-alone")).toBeVisible();
  await expect(tid(page, "runs-first-second")).toHaveCount(0);
  await expect(tid(page, "runs-first-third")).toHaveCount(0);

  // Retried: with several browser windows open a mouse drag can miss its target.
  await expect(async () => {
    await connect(page, "third", "alone");
    await expect(paths).toHaveCount(3, { timeout: 1500 });
  }).toPass({ timeout: 20_000 });
  for (const marker of await paths.evaluateAll((els) => els.map((e) => e.getAttribute("marker-end")))) expect(marker).toMatch(/^url\(.+\)$/);
  await expect(tid(page, "runs-first-alone")).toHaveCount(0);
  await page.locator(".react-flow__pane").click({ position: { x: 8, y: 8 } });
  await stepTab(page);
  await expect(tid(page, "panel-empty")).toContainText("the arrow points to the node that runs after");
});

test("E9.5-4 the model is chosen from a dropdown filled by the node's agent CLI", async ({ chief, boot, page }) => {
  const srv = await boot({ env: { CHIEF_GROK_BIN: FAKE_GROK } });
  await page.goto(srv.url + "/#/designer");
  await drop(page, "palette-agent", 320, 180);
  const model = tid(page, "node-model");
  await expect(model).toHaveAttribute("data-loaded", "true");
  expect(await model.evaluate((el) => el.tagName)).toBe("SELECT");
  await expect(model).toHaveAttribute("data-adapter", "claude-code");
  expect(await model.locator("option").evaluateAll((os) => os.map((o) => [(o as HTMLOptionElement).value, o.textContent]))).toEqual([
    ["", "Default (recommended) (claude-fable-5-1)"], ["opus", "Opus 5.5 (claude-opus-5-5)"], ["sonnet", "Sonnet 5.5 (claude-sonnet-5-5)"], ["haiku", "Haiku 5.5 (claude-haiku-5-5)"],
  ]);
  await model.selectOption("haiku");
  await tid(page, "node-id").fill("a");
  await tid(page, "node-prompt").fill("hello");
  await wfTab(page);
  await tid(page, "wf-name").fill("models");
  await tid(page, "wf-base-dir").fill(chief.dir);
  await saved(page, "models", 1);
  expect((await srv.api("GET", "/api/workflows/models")).body.definition.nodes[0].model).toBe("haiku");
  await stepTab(page);
  await tid(page, "node-model").selectOption("opus");
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/models")).body.definition.nodes[0].model).toBe("opus");
  await saved(page, "models", 1);
  await tid(page, "node-model").selectOption("haiku");
  await saved(page, "models", 1);

  await wfTab(page);
  await tid(page, "wf-agent").selectOption("grok-build");
  await flowNode(page, "a").click();
  await expect(tid(page, "node-model")).toHaveAttribute("data-adapter", "grok-build");
  await expect(tid(page, "node-model")).toHaveAttribute("data-loaded", "true");
  const grok = await tid(page, "node-model").locator("option").evaluateAll((os) => os.map((o) => [(o as HTMLOptionElement).value, o.textContent]));
  expect(grok).toEqual([["", "CLI default"], ["grok-build", "grok-build"], ["grok-build-fast", "grok-build-fast"], ["grok-code-1", "grok-code-1"], ["haiku", "haiku (not offered by grok-build)"]]);
  await wfTab(page);
  await tid(page, "wf-agent").selectOption("codex");
  await flowNode(page, "a").click();
  await expect(tid(page, "node-model")).toHaveAttribute("data-loaded", "true");
  await expect(tid(page, "side-panel")).toContainText("CLI not installed");

  // A model from an imported file is kept even if the CLI does not list it.
  await newWorkflow(page, "legacy");
  await importYaml(page, "name: legacy\nnodes:\n  - id: each\n    type: map\n    over: [1]\n    node: { type: agent, prompt: 'x {{item}}', model: claude-old-1 }\n");
  await flowNode(page, "each").click();
  await expect(tid(page, "inner-model")).toHaveAttribute("data-loaded", "true");
  await expect(tid(page, "inner-model")).toHaveValue("claude-old-1");
  await expect(tid(page, "inner-model").locator("option:checked")).toHaveText("claude-old-1 (not offered by claude-code)");
  await tid(page, "inner-model").selectOption("opus");
  await wfTab(page);
  await tid(page, "wf-base-dir").fill(chief.dir);
  await saved(page, "legacy", 1);
  expect((await srv.api("GET", "/api/workflows/legacy")).body.definition.nodes[0].node.model).toBe("opus");
});

test("E9.6-3 the working copy is stored in chief's database, not in the browser", async ({ boot, page, browser }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await drop(page, "palette-agent", 320, 180);
  await tid(page, "node-id").fill("draft-node");
  await tid(page, "node-prompt").fill("Typed in the first browser.");
  await blocked(page);
  expect(await drafts(page, srv)).toEqual(["designer:__new__"]);

  expect(await page.evaluate(() => Object.keys(localStorage).length + Object.keys(sessionStorage).length)).toBe(0);
  const stored = (await srv.api("GET", "/api/drafts")).body["designer:__new__"];
  expect(stored.definition.nodes).toEqual([expect.objectContaining({ id: "draft-node", prompt: "Typed in the first browser." })]);

  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    await second.goto(srv.url + "/#/designer");
    await expect(tid(second, "flow-node-draft-node")).toBeVisible();
    await flowNode(second, "draft-node").click();
    await expect(tid(second, "node-prompt")).toHaveValue("Typed in the first browser.");
    await tid(second, "node-delete").click();
    await expect(tid(second, "canvas-empty")).toBeVisible();
    expect(await drafts(second, srv)).toEqual([]);
  } finally { await other.close(); }
  await page.reload();
  await expect(tid(page, "canvas-empty")).toBeVisible();
  await expect(tid(page, "draft-notice")).toHaveCount(0);
});

const storedDraft = async (page: Page, srv: Server, key = "designer:__new__") => {
  await page.waitForFunction(() => !(window as any).__chiefDraftWrites);
  return (await srv.api("GET", "/api/drafts")).body[key]?.definition as { nodes: any[]; edges: any[] } | undefined;
};

test("E9.7-1 every drop, move, connection and deletion on the canvas is stored in the database at once", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "autosave-status")).toHaveAttribute("data-state", "empty");
  expect(await storedDraft(page, srv)).toBeUndefined();

  await drop(page, "palette-agent", 300, 120);
  let d = (await storedDraft(page, srv))!;
  expect(d.nodes.map((n) => n.id)).toEqual(["agent"]);
  await blocked(page);
  await expect(tid(page, "autosave-status")).toContainText("Your changes are stored");
  await drop(page, "palette-gate", 300, 380);
  d = (await storedDraft(page, srv))!;
  expect(d.nodes.map((n) => n.id)).toEqual(["agent", "gate"]);

  const before = d.nodes[0].position;
  const box = (await flowNode(page, "agent").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 140, box.y + box.height / 2 + 30, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await storedDraft(page, srv))!.nodes[0].position.x).toBeGreaterThan(before.x + 80);
  const moved = (await storedDraft(page, srv))!.nodes[0].position;

  await expect(async () => {
    await connect(page, "agent", "gate");
    await expect(page.locator(".react-flow__edge")).toHaveCount(1, { timeout: 1500 });
  }).toPass({ timeout: 20_000 });
  expect((await storedDraft(page, srv))!.edges).toEqual([{ from: "agent", to: "gate" }]);

  await refresh(page);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  d = (await storedDraft(page, srv))!;
  expect(d.nodes[0].position).toEqual(moved);
  expect(d.edges).toEqual([{ from: "agent", to: "gate" }]);
  await expect(tid(page, "runs-first-agent")).toBeVisible();

  // Clicked via its element: its middle on screen depends on the zoom, and a node may lie on top of it.
  await page.locator(".react-flow__edge").first().dispatchEvent("click");
  await expect(page.locator(".react-flow__edge.selected")).toHaveCount(1);
  await page.keyboard.press("Backspace");
  await expect(page.locator(".react-flow__edge")).toHaveCount(0);
  expect((await storedDraft(page, srv))!.edges).toEqual([]);
  await flowNode(page, "gate").click();
  await tid(page, "node-delete").click();
  await expect(tid(page, "flow-node-gate")).toHaveCount(0);
  expect((await storedDraft(page, srv))!.nodes.map((n) => n.id)).toEqual(["agent"]);

  await flowNode(page, "agent").click();
  await tid(page, "node-delete").click();
  await expect(tid(page, "canvas-empty")).toBeVisible();
  expect(await storedDraft(page, srv)).toBeUndefined();
  await expect(tid(page, "autosave-status")).toHaveAttribute("data-state", "empty");
});

test("E9.7-2 canvas changes to an existing workflow update the workflow itself at once", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: flow\nnodes:\n  - { id: a, type: agent, prompt: first, position: { x: 100, y: 60 } }\n  - { id: b, type: agent, prompt: second, position: { x: 100, y: 300 } }\n");
  const srv = await boot();
  await page.goto(srv.url + "/#/designer/flow");
  await expect(tid(page, "flow-node-a")).toBeVisible();
  await saved(page, "flow", 1);

  await expect(async () => {
    await connect(page, "a", "b");
    await expect(page.locator(".react-flow__edge")).toHaveCount(1, { timeout: 1500 });
  }).toPass({ timeout: 20_000 });
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/flow")).body.definition.edges).toEqual([{ from: "a", to: "b" }]);
  await saved(page, "flow", 1);
  expect(await storedDraft(page, srv, "designer:flow")).toBeUndefined();
  const id = (await srv.api("POST", "/api/runs", { workflow: "flow" })).body.run.id;
  await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");
  expect(chief.calls().map((c) => c.prompt.split("\n")[0])).toEqual(["first", "second"]);

  await flowNode(page, "a").click();
  await tid(page, "node-prompt").fill("");
  await blocked(page);
  expect((await storedDraft(page, srv, "designer:flow"))!.nodes[0].prompt ?? "").toBe("");
  expect((await srv.api("GET", "/api/workflows/flow")).body.definition.nodes[0].prompt).toBe("first");
  await tid(page, "workflows-tab-runs").click();
  await expect(tid(page, "wf-picker")).toHaveAttribute("data-value", "flow");
  await tid(page, "runs-tab-runs").click();
  await expect(tid(page, "new-run-unsaved")).toContainText("not a valid workflow yet");

  await page.goto(srv.url + "/#/designer/flow");
  await flowNode(page, "a").click();
  await tid(page, "node-prompt").fill("first, edited");
  await saved(page, "flow", 2);
  expect(await storedDraft(page, srv, "designer:flow")).toBeUndefined();
  await tid(page, "workflows-tab-runs").click();
  await expect(tid(page, "wf-picker")).toHaveAttribute("data-value", "flow");
  await tid(page, "runs-tab-runs").click();
  await expect(tid(page, "new-run-unsaved")).toHaveCount(0);
});

test("E9.8-1 a selected connection is clearly highlighted and can be deleted", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  // Wait for the canvas to restore its draft, or the restored empty canvas can replace the import.
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  await importYaml(page, "name: pick-edge\nnodes:\n  - { id: first, type: agent, prompt: a }\n  - { id: second, type: agent, prompt: b }\n  - { id: third, type: agent, prompt: c }\nedges: [first -> second, second -> third]\n");
  /** The canvas's working copy, kept under the workflow's name once it has one. */
  const draft = async () => {
    await page.waitForFunction(() => !(window as any).__chiefDraftWrites);
    const all = (await srv.api("GET", "/api/drafts")).body as any;
    return (all["designer:pick-edge"] ?? all["designer:__new__"])?.definition as { edges: any[] } | undefined;
  };
  const edges = page.locator(".react-flow__edge");
  await expect(edges).toHaveCount(2);
  const look = (i: number) => edges.nth(i).locator(".react-flow__edge-path").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { stroke: cs.stroke, width: parseFloat(cs.strokeWidth), marker: el.getAttribute("marker-end") };
  });
  const idle = await look(0);
  expect(idle.stroke).toBe("rgb(51, 65, 85)");
  expect(idle.width).toBe(2);
  await expect(tid(page, "edge-panel")).toHaveCount(0);

  await edges.nth(0).click({ force: true });
  await expect(edges.nth(0)).toHaveClass(/selected/);
  const picked = await look(0);
  expect(picked.stroke).toBe("rgb(37, 99, 235)");
  expect(picked.width).toBe(4);
  expect(picked.marker).not.toBe(idle.marker);
  const markerId = picked.marker!.match(/#([^'")]+)/)![1];
  expect(await page.locator(`marker[id="${markerId}"] polyline`).evaluate((el) => getComputedStyle(el).fill)).toBe("rgb(37, 99, 235)");
  expect(await look(1)).toEqual(idle);
  await expect(tid(page, "edge-label")).toHaveText("first → second");
  await expect(tid(page, "edge-panel")).toContainText("“second” runs after “first” has completed.");

  await page.locator(".react-flow__pane").click({ position: { x: 8, y: 8 } });
  await expect(tid(page, "edge-panel")).toHaveCount(0);
  expect(await look(0)).toEqual(idle);

  await edges.nth(1).click({ force: true });
  await expect(tid(page, "edge-label")).toHaveText("second → third");
  expect((await look(1)).stroke).toBe("rgb(37, 99, 235)");
  expect((await look(0)).stroke).toBe("rgb(51, 65, 85)");

  await tid(page, "edge-delete").click();
  await expect(edges).toHaveCount(1);
  await expect.poll(async () => (await draft())?.edges).toEqual([{ from: "first", to: "second" }]);
  await expect(tid(page, "edge-panel")).toHaveCount(0);
  await edges.nth(0).click({ force: true });
  await expect(tid(page, "edge-label")).toHaveText("first → second");
  await page.keyboard.press("Backspace");
  await expect(edges).toHaveCount(0);
  await expect.poll(async () => (await draft())?.edges).toEqual([]);
  await flowNode(page, "first").click();
  await expect(tid(page, "node-id")).toHaveValue("first");
  await expect(tid(page, "edge-panel")).toHaveCount(0);
});

test("E9.9-1 the page says so when the server behind it is older", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  await expect(tid(page, "stale-server")).toHaveCount(0);
  expect((await srv.api("GET", "/api/meta")).body.api).toBeGreaterThanOrEqual(9);

  // An older server: no API level and no /api/models.
  await page.route("**/api/meta", async (route) => {
    const res = await route.fetch();
    const { api: _api, ...old } = await res.json();
    await route.fulfill({ response: res, json: old });
  });
  await page.route("**/api/models*", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.reload();
  await expect(tid(page, "stale-server")).toContainText("The Chief server that is running is older than this page.");
  await expect(tid(page, "stale-server")).toContainText("chief serve");
  await drop(page, "palette-agent", 320, 180);
  await expect(tid(page, "node-model")).toHaveAttribute("data-loaded", "true");
  await expect(tid(page, "node-model")).toHaveAttribute("data-count", "0");
  await expect(tid(page, "node-model-error")).toContainText("The model list could not be read from the Chief server (not found)");
  await expect(tid(page, "node-model-error")).toContainText("restart chief serve");
});

test("E9.9-2 a node can use another agent CLI, and its model list follows", async ({ chief, boot, page }) => {
  const srv = await boot({ env: { CHIEF_GROK_BIN: FAKE_GROK } });
  await page.goto(srv.url + "/#/designer");
  const values = () => tid(page, "node-model").locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));

  await drop(page, "palette-agent", 320, 120);
  await tid(page, "node-id").fill("with-grok");
  await tid(page, "node-prompt").fill("one");
  await expect(tid(page, "node-agent")).toHaveValue("");
  await expect(tid(page, "node-agent").locator("option")).toHaveText(["workflow’s (claude-code)", "claude-code", "codex", "grok-build", "antigravity", "opencode"]);
  await expect(tid(page, "node-model")).toHaveAttribute("data-count", "3");
  expect(await values()).toEqual(["", "opus", "sonnet", "haiku"]);
  await tid(page, "node-model").selectOption("opus");

  await tid(page, "node-agent").selectOption("grok-build");
  await expect(tid(page, "node-model")).toHaveAttribute("data-adapter", "grok-build");
  await expect(tid(page, "node-model")).toHaveAttribute("data-count", "3");
  expect(await values()).toEqual(["", "grok-build", "grok-build-fast", "grok-code-1"]);
  await expect(tid(page, "node-model")).toHaveValue("");
  await tid(page, "node-model").selectOption("grok-build-fast");

  await drop(page, "palette-agent", 320, 380);
  await tid(page, "node-id").fill("with-claude");
  await tid(page, "node-prompt").fill("two");
  await expect(tid(page, "node-model")).toHaveAttribute("data-adapter", "claude-code");
  await tid(page, "node-model").selectOption("haiku");

  await wfTab(page);
  await tid(page, "wf-name").fill("mixed");
  await tid(page, "wf-base-dir").fill(chief.dir);
  await saved(page, "mixed", 1);
  const nodes = (await srv.api("GET", "/api/workflows/mixed")).body.definition.nodes;
  expect(nodes[0]).toMatchObject({ id: "with-grok", agent: "grok-build", model: "grok-build-fast" });
  expect(nodes[1]).toMatchObject({ id: "with-claude", model: "haiku" });
  expect(nodes[1].agent).toBeUndefined();
  const id = (await srv.api("POST", "/api/runs", { workflow: "mixed" })).body.run.id;
  await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");
  expect(chief.calls().map((c) => [c.cli ?? "claude", c.argv[c.argv.indexOf("--model") + 1]])).toEqual([["grok-build", "grok-build-fast"], ["claude", "haiku"]]);
});

test("E9.10-1 there is no Save button: a workflow built in the designer exists as soon as it is valid", async ({ chief, boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await expect(page.getByRole("button", { name: /save|validate/i })).toHaveCount(0);
  await expect(tid(page, "autosave-status")).toContainText("everything is saved automatically");

  await dropAgentWith(page, "slack", 320, 140);
  await tid(page, "node-id").fill("plan");
  await tid(page, "node-prompt").fill(`Plan the day ${fake({ output: { ok: true } })}`);
  await tid(page, "node-model").selectOption("sonnet");
  await wfTab(page);
  await tid(page, "wf-name").fill("auto");
  await tid(page, "wf-inputs").fill('{"who": "me"}');
  await tid(page, "wf-base-dir").fill(chief.dir);
  await saved(page, "auto", 1);
  await expect(page).toHaveURL(/#\/designer\/auto$/);
  const def = (await srv.api("GET", "/api/workflows/auto")).body.definition;
  expect(def).toMatchObject({ name: "auto", inputs: { who: "me" }, nodes: [{ id: "plan", model: "sonnet", mcp: ["slack"] }] });

  const node = async () => (await srv.api("GET", "/api/workflows/auto")).body.definition.nodes[0];
  await stepTab(page);
  await tid(page, "node-model").selectOption("haiku");
  await expect.poll(async () => (await node()).model).toBe("haiku");
  await tid(page, "node-mcp-atlassian").check();
  await expect.poll(async () => (await node()).mcp).toEqual(["slack", "atlassian"]);
  // 18.11: nothing to choose for tools; the step stores none.
  await expect(tid(page, "node-tools")).toContainText("The agent CLI's own");
  expect((await node()).tools).toBeUndefined();
  await wfTab(page);
  await tid(page, "wf-inputs").fill('{"who": "you"}');
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/auto")).body.definition.inputs).toEqual({ who: "you" });
  await saved(page, "auto", 1);

  await stepTab(page);
  await tid(page, "node-model").selectOption("opus");
  await pressRun(page);
  await expect(page).toHaveURL(/#\/runs\/1$/);
  await expect(tid(page, "run-status")).toHaveText("completed");
  expect(chief.calls()[0].argv[chief.calls()[0].argv.indexOf("--model") + 1]).toBe("opus");

  await tid(page, "nav-settings").click();
  await expect(tid(page, "setting-default-adapter")).toBeVisible();
  await expect(page.getByRole("button", { name: /save/i })).toHaveCount(0);
});

test("E9.10-2 typing a new name renames the workflow instead of creating copies", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: taken\nnodes:\n  - { id: z, type: agent, prompt: other }\n");
  const srv = await boot();
  const names = async () => (await srv.api("GET", "/api/workflows")).body.map((w: any) => w.name);
  await page.goto(srv.url + "/#/designer");
  await drop(page, "palette-agent", 320, 160);
  await tid(page, "node-prompt").fill("hello");
  await wfTab(page);
  await tid(page, "wf-base-dir").fill(chief.dir);
  // Typed one character at a time: every intermediate name must be the same workflow.
  await tid(page, "wf-name").pressSequentially("alpha", { delay: 250 });
  await saved(page, "alpha", 1);
  expect(await names()).toEqual(["alpha", "taken"]);
  const run = (await srv.api("POST", "/api/runs", { workflow: "alpha" })).body.run.id;
  await chief.until(async () => (await srv.api("GET", `/api/runs/${run}`)).body.run.status === "completed");

  await tid(page, "wf-name").fill("beta");
  await saved(page, "beta", 1);
  await expect(page).toHaveURL(/#\/designer\/beta$/);
  expect(await names()).toEqual(["beta", "taken"]);
  expect((await srv.api("GET", "/api/runs?workflow=beta")).body.map((r: any) => r.id)).toEqual([run]);
  expect((await srv.api("GET", "/api/workflows/alpha")).status).toBe(404);

  await tid(page, "wf-name").fill("taken");
  await blocked(page);
  await expect(tid(page, "designer-error")).toContainText('a workflow named "taken" already exists');
  expect(await names()).toEqual(["beta", "taken"]);
  expect((await srv.api("GET", "/api/workflows/taken")).body.definition.nodes[0].id).toBe("z");
  await tid(page, "wf-name").fill("gamma");
  await saved(page, "gamma", 1);
  expect(await names()).toEqual(["gamma", "taken"]);
});

test("E9.12-3 the designer palette lists every server the agent CLI has, even when the list arrives slowly", async ({ boot, page }) => {
  const srv = await boot({ env: { FAKE_CLAUDE_MCP_SLOW: "1" } });
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
  await expect(tid(page, "palette-empty")).toHaveCount(0);
  const rows = page.locator('[data-testid^="palette-mcp-"][data-status]');
  expect(await rows.evaluateAll((els) => els.map((e) => [e.getAttribute("data-testid")!.replace("palette-mcp-", ""), e.getAttribute("data-status")]))).toEqual([
    ["atlassian", "connected"], ["github-custom", "connected"], ["google-drive", "connected"], ["slack", "connected"], ["notion", "needs-auth"],
  ]);
  expect((await srv.api("GET", "/api/mcp")).body).toHaveLength(5);
  await dropAgentWith(page, "google-drive", 320, 180);
  await expect(tid(page, "node-mcp-google-drive")).toBeChecked();
});

test("E9.11-1 settings that need explaining have a help tooltip with an example", async ({ chief, boot, page }) => {
  // An input, so the Runs page shows the inputs editor and its "?".
  chief.importWorkflow("name: asked\ninputs: { who: nobody }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'hi {{inputs.who}}' }\n");
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  const text = (id: string) => tid(page, `help-text-${id}`);

  await wfTab(page);
  await expect(text("wf-base-dir")).toHaveCount(0);
  // The header still moves while the page loads its lists; hover again if the "?" moved away.
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  await expect(async () => {
    await tid(page, "help-wf-base-dir").hover();
    await expect(text("wf-base-dir")).toContainText("Optional.", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(text("wf-base-dir")).toContainText("gives it its own folder");
  await expect(text("wf-base-dir")).toContainText("script paths are relative to it");
  await expect(text("wf-base-dir")).toContainText("Example");
  await expect(text("wf-base-dir").locator("code")).toHaveText("~/code/my-service");
  await page.mouse.move(5, 300);
  await expect(text("wf-base-dir")).toHaveCount(0);

  await expect(async () => {
    if (!(await text("wf-inputs").isVisible())) await tid(page, "help-wf-inputs").click();
    await expect(text("wf-inputs").locator("code")).toContainText('Asked as: Pull request link', { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("help-wf-inputs");
  await page.mouse.move(5, 300);
  await expect(text("wf-inputs")).toBeVisible();
  await tid(page, "help-wf-inputs").click();
  await page.mouse.move(5, 300);
  await expect(text("wf-inputs")).toHaveCount(0);
  // Agent CLI has no "?", so the tab reaches its dropdown, then the next "?". Between Working directory and it sit the
  // Repository fields of 17.7 (18.6), the trigger of 20.1 and Learn from earlier runs of 20.8, each with its own "?";
  // this case predates them. Disabled fields (Every, Branch) are skipped by the tab.
  await tid(page, "wf-base-dir").focus();
  const passed: string[] = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
    if (at === "wf-agent") break;
    passed.push(String(at));
  }
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("wf-agent");
  expect(passed.every((id) => ["help-wf-repo", "wf-repo-path", "help-wf-repo-branch", "wf-repo-branch", "help-wf-trigger", "wf-trigger-command", "wf-trigger-every", "wf-learn", "help-wf-learn", "help-wf-max-concurrent", "wf-max-concurrent"].includes(id)), passed.join(", ")).toBe(true);
  expect(passed[0], "the Repository field's own help comes first").toBe("help-wf-repo");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("help-wf-inputs");
  await expect(tid(page, "help-wf-agent")).toHaveCount(0);
  await expect(tid(page, "help-wf-name")).toHaveCount(0);
  await expect(tid(page, "wf-name")).toHaveAttribute("placeholder", "daily-triage");
  for (const id of ["wf-base-dir"]) await expect(tid(page, `help-${id}`)).toBeVisible();

  const inViewport = async (id: string) => {
    // Short: the page above may still be settling and move the "?" away; `shows` retries with a new hover.
    const box = await text(id).boundingBox({ timeout: 2000 });
    expect(box, `the tooltip for ${id} is open`).not.toBeNull();
    const size = page.viewportSize()!;
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
  };
  const shows = async (id: string, part: string | RegExp) => {
    // The panel may still be settling and move the "?"; hover again. The position is checked inside the retry.
    await expect(async () => {
      await tid(page, `help-${id}`).hover();
      await expect(text(id)).toContainText(part, { timeout: 1000 });
      await inViewport(id);
    }).toPass({ timeout: 15_000 });
    await page.mouse.move(5, 300);
  };
  await drop(page, "palette-agent", 300, 120);
  await shows("prompt", "What the agent should do");
  await shows("mcp", "Default: every server that CLI is connected to");
  await shows("model", "The list comes from the agent CLI itself");
  await shows("tools", "Chief does not choose them");
  await shows("output-schema", '"summary": "string"');
  await expect(tid(page, "help-compensate-prompt")).toHaveCount(0);
  await expect(tid(page, "help-node-id")).toHaveCount(0);
  await expect(tid(page, "node-id").locator("xpath=../span[contains(@class,'text-slate-500')]")).toContainText("Lower-case letters, digits and dashes");
  await shows("agent", "Use a different agent CLI for this step");
  await shows("irreversible", "cannot be taken back");

  await drop(page, "palette-check", 300, 300);
  await shows("check-command", "python3 scripts/summarise.py");
  await shows("sandbox-network", "no network access");
  await shows("sandbox-write", "~/reports");
  await shows("sandbox-env", "GITHUB_TOKEN");
  await shows("timeout", "90s");

  // Inside the canvas at the default 1280 px window (the canvas is about 460 px wide there).
  await drop(page, "palette-gate", 380, 120);
  await shows("kind", "ask: you describe what to ask");
  await shows("gate-prompt", "At the gate an agent reads it with the previous step's result");
  await tid(page, "node-kind").selectOption("select");
  await shows("from", "{{nodes.plan.output.items}}");
  await shows("modes", "one-by-one");

  await drop(page, "palette-map", 380, 440);
  await shows("over", "{{item}}");
  await shows("max-parallel", "how many elements run at the same time");
  await shows("on-error", "continue: finish the others");

  await tid(page, "workflows-tab-runs").click();
  await openInputSetPanel(page);
  // A new data set starts empty since 15.125, and the help says so (18.6).
  await shows("new-run-inputs", "A new data set starts empty");
  // The panel is a modal side panel since 15.125: close it before leaving the page.
  await page.keyboard.press("Escape");
  await expect(tid(page, "input-set-panel")).toHaveCount(0);
  await tid(page, "nav-settings").click();
  await shows("setting-workspace-dir", "one subfolder per workflow");
  // The path tooltip belongs to the open CLI's card and names that CLI's own program.
  await showSettings(page, "agents");
  await expect(tid(page, "providers")).toBeVisible();
  await page.waitForTimeout(1200); // the CLIs are looked for (one `--version` each)
  const BINARY: Record<string, string> = { "claude-code": "claude", codex: "codex", "grok-build": "grok", antigravity: "agy", opencode: "opencode" };
  for (const adapter of Object.keys(BINARY)) {
    await tid(page, `provider-${adapter}`).click();
    const id = `setting-path-${adapter}`;
    await tid(page, `help-${id}`).hover();
    await expect(text(id)).toBeVisible();
    await expect(text(id)).toContainText(BINARY[adapter]);
    if (adapter !== "claude-code") await expect(text(id)).not.toContainText("/opt/homebrew/bin/claude");
    await page.mouse.move(5, 300);
    await expect(text(id)).toHaveCount(0);
  }
  await page.mouse.move(5, 300);
});

test("E9.13-1 MCP servers are a status list, not draggable blocks", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  const slack = tid(page, "palette-mcp-slack");
  const agent = tid(page, "palette-agent");

  await expect(slack).toHaveAttribute("draggable", "false");
  await expect(agent).toHaveAttribute("draggable", "true");
  const look = (el: Element) => { const cs = getComputedStyle(el); return { cursor: cs.cursor, border: cs.borderTopWidth, background: cs.backgroundColor, tag: el.tagName }; };
  const row = await slack.evaluate(look), block = await agent.evaluate(look);
  expect(row).toMatchObject({ cursor: "default", border: "0px", tag: "LI" });
  expect(block).toMatchObject({ cursor: "grab", border: "1px" });
  expect(row.background).not.toBe(block.background);
  await expect(slack.locator("span.rounded-full")).toHaveCount(1);
  expect((await agent.boundingBox())!.y).toBeLessThan((await slack.boundingBox())!.y);
  await expect(tid(page, "palette-mcp-list")).toContainText("Not blocks");

  await slack.dragTo(tid(page, "canvas"), { targetPosition: { x: 300, y: 200 } }).catch(() => {});
  await slack.dblclick();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await expect(tid(page, "canvas-empty")).toBeVisible();

  await expect(tid(page, "palette-mcp-notion")).toBeHidden();
  await expect(tid(page, "palette-mcp-unavailable").locator("summary")).toHaveText("Not connected (1)");
  await tid(page, "palette-mcp-unavailable").locator("summary").click();
  await expect(tid(page, "palette-mcp-notion")).toBeVisible();
  await expect(tid(page, "palette-mcp-notion")).toContainText("needs auth");

  await drop(page, "palette-agent", 320, 180);
  await expect(slack).toHaveAttribute("data-used", "true");
  await expect(tid(page, "palette-mcp-atlassian")).toHaveAttribute("data-used", "true");
  await expect(tid(page, "palette-mcp-notion")).toHaveAttribute("data-used", "false");
  await tid(page, "node-mcp-all").uncheck();
  await expect(slack).toHaveAttribute("data-used", "false");
  await tid(page, "node-mcp-slack").check();
  await expect(slack).toHaveAttribute("data-used", "true");
  await expect(tid(page, "palette-mcp-atlassian")).toHaveAttribute("data-used", "false");
  await page.locator(".react-flow__pane").click({ position: { x: 8, y: 8 } });
  await expect(slack).toHaveAttribute("data-used", "false");
  await expect(tid(page, "help-mcp-list")).toHaveCount(0);
  await expect(tid(page, "palette-mcp-explained")).toContainText("Not blocks");
  expect((await srv.api("GET", "/api/mcp")).body).toHaveLength(5);
});

test("E9.14-2 the node panel: all connected servers by default, or only the ones ticked", async ({ chief, boot, page }) => {
  const srv = await boot();
  const stored = async () => (await srv.api("GET", "/api/workflows/scope")).body.definition.nodes[0];
  await page.goto(srv.url + "/#/designer");
  await drop(page, "palette-agent", 320, 160);
  await tid(page, "node-id").fill("helper");
  await tid(page, "node-prompt").fill("help me");
  await wfTab(page);
  await tid(page, "wf-name").fill("scope");
  await tid(page, "wf-base-dir").fill(chief.dir);
  await saved(page, "scope", 1);

  await stepTab(page);
  await expect(tid(page, "node-mcp-all")).toBeChecked();
  await expect(tid(page, "side-panel")).toContainText("All connected servers (the agent decides which to use)");
  expect("mcp" in (await stored())).toBe(false);
  await srv.api("POST", "/api/runs", { workflow: "scope" });
  await chief.until(() => chief.calls().length === 1);
  const allowed = (i: number) => { const a = chief.calls()[i].argv; const out: string[] = []; for (let k = a.indexOf("--allowedTools") + 1; k > 0 && k < a.length && !a[k].startsWith("--"); k++) out.push(a[k]); return out.sort(); };
  expect(allowed(0)).toEqual(["mcp__claude_ai_Atlassian", "mcp__claude_ai_GitHub_Custom", "mcp__claude_ai_Google_Drive", "mcp__claude_ai_Slack"]);

  await tid(page, "node-mcp-all").uncheck();
  await expect(tid(page, "node-mcp")).toContainText("this node uses no MCP server");
  await expect.poll(async () => (await stored()).mcp).toEqual([]);
  await tid(page, "node-mcp-slack").check();
  await tid(page, "node-mcp-google-drive").check();
  await expect.poll(async () => (await stored()).mcp).toEqual(["slack", "google-drive"]);
  await expect(tid(page, "flow-node-helper")).toContainText("slack, google-drive");
  await expect(tid(page, "palette-mcp-slack")).toHaveAttribute("data-used", "true");
  await expect(tid(page, "palette-mcp-atlassian")).toHaveAttribute("data-used", "false");
  await saved(page, "scope");
  await srv.api("POST", "/api/runs", { workflow: "scope" });
  await chief.until(() => chief.calls().length === 2);
  expect(allowed(1)).toEqual(["mcp__claude_ai_Google_Drive", "mcp__claude_ai_Slack"]);

  await tid(page, "node-mcp-all").check();
  await expect(tid(page, "node-mcp")).toHaveCount(0);
  await expect.poll(async () => "mcp" in (await stored())).toBe(false);
  await expect(tid(page, "flow-node-helper")).toContainText("all MCP servers");
});

test("E9.15-1 the server list says which agent CLI is connected to which server", async ({ chief, boot, page }) => {
  mkdirSync(chief.env.CODEX_HOME, { recursive: true });
  writeFileSync(join(chief.env.CODEX_HOME, "config.toml"), '[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp"\n\n[mcp_servers.old_thing]\ncommand = "old"\nenabled = false\n');
  mkdirSync(chief.env.GROK_HOME, { recursive: true });
  writeFileSync(join(chief.env.GROK_HOME, "config.toml"), '[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n');
  writeFileSync(chief.env.FAKE_AGY_MCP, JSON.stringify({ mcpServers: { files: { command: "npx", args: ["files-mcp"] } } }));
  writeFileSync(chief.env.OPENCODE_CONFIG, JSON.stringify({ mcp: { context7: { type: "local", command: ["npx", "c7"] }, broken: { type: "remote", url: "https://x.invalid", fake_status: "failed" } } }));
  const srv = await boot({ env: { CHIEF_CODEX_BIN: FAKE_CODEX, CHIEF_GROK_BIN: FAKE_GROK, CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY, CHIEF_OPENCODE_BIN: FAKE_OPENCODE } });
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
  const rows = (agent: string) => tid(page, `palette-mcp-agent-${agent}`).locator("[data-status]").evaluateAll((els) => els.map((e) => [e.getAttribute("data-testid")!.replace("palette-mcp-", ""), e.getAttribute("data-status"), e.getAttribute("data-agent")]));

  await expect(tid(page, "palette-mcp-agent-name-claude-code")).toHaveText("Claude Code");
  await expect(tid(page, "palette-mcp-agent-claude-code")).toContainText("4 connected");
  expect(await rows("claude-code")).toEqual([["atlassian", "connected", "claude-code"], ["github-custom", "connected", "claude-code"], ["google-drive", "connected", "claude-code"], ["slack", "connected", "claude-code"], ["notion", "needs-auth", "claude-code"]]);
  await expect(tid(page, "palette-mcp-agent-name-codex")).toHaveText("Codex");
  expect(await rows("codex")).toEqual([["github", "configured", "codex"], ["old-thing", "disabled", "codex"]]);
  await expect(tid(page, "palette-mcp-agent-name-grok-build")).toHaveText("Grok Build");
  expect(await rows("grok-build")).toEqual([["linear", "configured", "grok-build"]]);
  await expect(tid(page, "palette-mcp-agent-name-antigravity")).toHaveText("Antigravity");
  expect(await rows("antigravity")).toEqual([["files", "configured", "antigravity"]]);
  await expect(tid(page, "palette-mcp-agent-name-opencode")).toHaveText("OpenCode");
  expect(await rows("opencode")).toEqual([["context7", "connected", "opencode"], ["broken", "failed", "opencode"]]);
  expect(await page.locator('[data-testid^="palette-mcp-agent-name-"]').allTextContents()).toEqual(["Claude Code", "Codex", "Grok Build", "Antigravity", "OpenCode"]);
  await expect(tid(page, "palette-mcp-agent-grok-build").locator('[data-testid="palette-mcp-linear"]')).toHaveAttribute("title", /linear \(Grok Build\): configured/);

  const used = (agent: string) => tid(page, `palette-mcp-agent-${agent}`).locator('[data-used="true"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("palette-mcp-", "")));
  await drop(page, "palette-agent", 320, 160);
  await expect(tid(page, "side-panel")).toContainText("MCP servers this node may use (from claude-code)");
  expect(await used("claude-code")).toEqual(["atlassian", "github-custom", "google-drive", "slack"]);
  expect(await used("codex")).toEqual([]);
  await tid(page, "node-agent").selectOption("codex");
  await expect(tid(page, "side-panel")).toContainText("MCP servers this node may use (from codex)");
  expect(await used("claude-code")).toEqual([]);
  expect(await used("codex")).toEqual(["github"]);
  await tid(page, "node-mcp-all").uncheck();
  await expect(page.locator('[data-testid="node-mcp"] [role="checkbox"]')).toHaveCount(2);
  await expect(tid(page, "node-mcp-github")).toBeVisible();
  await expect(tid(page, "node-mcp-slack")).toHaveCount(0);
  await tid(page, "node-mcp-github").check();
  expect(await used("codex")).toEqual(["github"]);
  await tid(page, "node-agent").selectOption("grok-build");
  await tid(page, "node-mcp-all").check();
  expect(await used("grok-build")).toEqual(["linear"]);
  expect(await used("codex")).toEqual([]);
});

test("E9.15-2 an agent CLI that is not installed is shown as such", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
  await expect(tid(page, "palette-mcp-agent-name-claude-code")).toHaveText("Claude Code");
  await expect(tid(page, "palette-mcp-agent-codex")).toHaveText("Codex: no servers (not installed)");
  await expect(tid(page, "palette-mcp-agent-grok-build")).toHaveText("Grok Build: no servers (not installed)");
  await expect(tid(page, "palette-mcp-agent-antigravity")).toHaveText("Antigravity: no servers (not installed)");
  await expect(tid(page, "palette-mcp-agent-opencode")).toHaveText("OpenCode: no servers (not installed)");
  expect((await srv.api("GET", "/api/mcp")).body.every((s: any) => s.adapter === "claude-code")).toBe(true);
});

test("E9.16-1 every node shows its input and output on the run page", async ({ chief, boot, page }) => {
  chief.file("double.py", "import json,sys\nd=json.load(sys.stdin)\nprint(json.dumps({'doubled': d['n'] * 2}))\n");
  chief.importWorkflow(`
name: io
nodes:
  - { id: summarise, type: agent, mcp: [], prompt: 'Summarise the incident for the on-call team. ${fake({ output: { summary: "Database failover at 03:12", count: 21 } })}' }
  - { id: double, type: script, run: double.py, input: { n: "{{nodes.summarise.output.count}}" } }
  - { id: confirm, type: gate, kind: approve, message: "Send this to the channel?", value: "{{nodes.summarise.output.summary}}" }
  - { id: each, type: map, over: [alpha, beta], node: { type: agent, mcp: [], prompt: 'handle {{item}} ${fake({ output: { handled: true } })}' } }
edges: [summarise -> double, double -> confirm, confirm -> each]
`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "io" });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("waiting gate");
  const row = (node: string, item = "") => page.locator(`[data-testid^="node-run-"][data-node-id="${node}"][data-item="${item}"]`);
  const idOf = async (node: string, item = "") => { await showStep(page, node); return (await row(node, item).getAttribute("data-testid"))!.replace("node-run-", ""); };

  const a = await idOf("summarise");
  await expect(tid(page, `node-in-${a}`)).toContainText("Summarise the incident for the on-call team.");
  await expect(tid(page, `node-out-${a}`)).toContainText("Summary: Database failover at 03:12"); // a readable preview, not JSON
  await expect(tid(page, `node-io-${a}`)).toContainText("Input: prompt sent to the agent");
  const s = await idOf("double");
  await expect(tid(page, `node-in-${s}`)).toContainText('"n": 21');
  await expect(tid(page, `node-out-${s}`)).toContainText("Doubled: 42");
  await expect(tid(page, `node-io-${s}`)).toContainText("Input: sent to the script");
  const g = await idOf("confirm");
  await expect(tid(page, `node-in-${g}`)).toContainText("Send this to the channel?");
  await expect(tid(page, `node-in-${g}`)).toContainText("Database failover at 03:12");
  await expect(tid(page, `node-out-${g}`)).toHaveText("(waiting for your answer)");

  await tid(page, "gate-edit").click(); // the proposal is shown for reading, and the box to edit it is one click away
  await tid(page, "gate-value").fill("Database failover at 03:12, resolved.");
  await tid(page, "gate-approve").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  await expect(tid(page, `node-out-${g}`)).toContainText("Value: Database failover at 03:12, resolved.");
  await showStep(page, "each");
  const c0 = await idOf("each-item", "0"), c1 = await idOf("each-item", "1");
  await expect(tid(page, `node-in-${c0}`)).toContainText("handle alpha");
  await expect(tid(page, `node-in-${c1}`)).toContainText("handle beta");
  await expect(tid(page, `node-out-${c1}`)).toContainText("Handled: yes");

  await showStep(page, "summarise");
  await expect(tid(page, `node-in-${a}`)).not.toContainText("Output contract");
  await tid(page, `node-io-${a}`).click();
  await expect(tid(page, "node-input")).toContainText("Output contract (required by the orchestrator running you)");
  await tid(page, "node-output-json").click();
  await expect(tid(page, "node-output")).toContainText('"count": 21');
  await showStep(page, "confirm");
  await row("confirm").click();
  await expect(tid(page, "node-answer")).toContainText('"decision": "approve"');

  const d = (await srv.api("GET", "/api/runs/1")).body;
  // `appended_at` is where the orchestrator's instructions begin inside the prompt (a number, so not pinned here).
  expect(d.node_runs[0].io).toMatchObject({ input_kind: "prompt", input: chief.calls()[0].prompt, answer: null, reply: "Done." });
  expect(typeof d.node_runs[0].io.appended_at).toBe("number");
  expect(JSON.parse(d.node_runs[1].io.input)).toEqual({ n: 21 });
  expect(d.node_runs[2].io.input_kind).toBe("gate_question");
  expect(JSON.parse(d.node_runs[2].io.answer)).toMatchObject({ decision: "approve" });
});

test("E9.17-3 a gate described in plain words: designer, generated form, picks reach the next step", async ({ chief, boot, page }) => {
  const items = [{ id: 1, title: "Add an index" }, { id: 2, title: "Drop a table" }, { id: 3, title: "Backfill a column" }];
  const form = {
    title: "Which changes go to the database?", description: "Pick the ones the executor should apply.", submit_label: "Send to the executor",
    fields: [
      { id: "selected", type: "choose-many", label: "Changes", required: true, options: items.map((i) => ({ label: i.title, detail: `change #${i.id}`, value: i })) },
      { id: "note", type: "long-text", label: "Note for the executor" },
      { id: "urgent", type: "yes-no", label: "Urgent?" },
    ],
  };
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await drop(page, "palette-agent", 300, 100);
  await tid(page, "node-id").fill("plan");
  await tid(page, "node-prompt").fill(`List the changes ${fake({ output: { items } })}`);

  await drop(page, "palette-gate", 300, 280);
  await tid(page, "node-id").fill("review");
  await expect(tid(page, "node-kind")).toHaveValue("ask");
  await expect(tid(page, "side-panel")).toContainText("What should you be asked?");
  await expect(tid(page, "side-panel")).toContainText("An instruction, in plain words.");
  await expect(tid(page, "node-message")).toHaveCount(0);
  await tid(page, "node-kind").selectOption("input");
  await expect(tid(page, "side-panel")).toContainText("Text shown to you (not an instruction)");
  await expect(tid(page, "side-panel")).toContainText("To describe what should be asked, choose the kind “ask”.");
  await expect(tid(page, "node-gate-prompt")).toHaveCount(0);
  await tid(page, "node-kind").selectOption("ask");
  await tid(page, "node-gate-prompt").fill(`It should ask me to review the list and let me cherry pick which ones to be added to the database for the executor to do. ${fake({ output: form })}`);
  await expect(tid(page, "node-gate-model")).toHaveAttribute("data-loaded", "true");
  await tid(page, "node-gate-model").selectOption("haiku");

  await drop(page, "palette-map", 300, 460);
  await tid(page, "node-id").fill("execute");
  await tid(page, "node-over").fill("{{nodes.review.output.selected}}");
  await tid(page, "inner-prompt").fill("apply {{item.title}}; note={{nodes.review.output.note}}");
  for (const [from, to] of [["plan", "review"], ["review", "execute"]]) {
    const before = await page.locator(".react-flow__edge").count();
    await expect(async () => {
      await connect(page, from, to);
      await expect(page.locator(".react-flow__edge")).toHaveCount(before + 1, { timeout: 1500 });
    }).toPass({ timeout: 20_000 });
  }
  await wfTab(page);
  await tid(page, "wf-name").fill("cherry");
  await tid(page, "wf-base-dir").fill(chief.dir);
  await saved(page, "cherry", 1);
  expect((await srv.api("GET", "/api/workflows/cherry")).body.definition.nodes[1]).toMatchObject({ id: "review", type: "gate", kind: "ask", model: "haiku" });

  await tid(page, "btn-run").click();
  await expect(tid(page, "run-status")).toHaveText("waiting gate");
  await expect(tid(page, "gate-message")).toHaveText("Which changes go to the database?");
  await expect(tid(page, "gate-description")).toHaveText("Pick the ones the executor should apply.");
  await expect(tid(page, "gate-field-selected")).toContainText("Drop a table");
  await expect(tid(page, "gate-field-selected")).toContainText("change #2");
  await expect(tid(page, "gate-field-note")).toHaveAttribute("data-type", "long-text");
  await expect(tid(page, "gate-ask-submit")).toHaveText("Send to the executor");
  await expect(tid(page, "gate-ask-submit")).toBeDisabled();
  await tid(page, "gate-field-selected-0").check();
  await tid(page, "gate-field-selected-2").check();
  await tid(page, "gate-field-note-input").fill("index first, then the backfill");
  await tid(page, "gate-field-urgent-input").check();
  await refresh(page);
  await expect(tid(page, "gate-field-selected-0")).toBeChecked();
  await expect(tid(page, "gate-field-selected-1")).not.toBeChecked();
  await expect(tid(page, "gate-field-selected-2")).toBeChecked();
  await expect(tid(page, "gate-field-note-input")).toHaveValue("index first, then the backfill");
  await expect(tid(page, "gate-field-urgent-input")).toBeChecked();
  await tid(page, "gate-ask-submit").click();
  await expect(tid(page, "run-status")).toHaveText("completed");

  const d = (await srv.api("GET", "/api/runs/1")).body;
  expect(d.node_runs.find((n: any) => n.node_id === "review").output).toMatchObject({ selected: [items[0], items[2]], unselected: [items[1]], note: "index first, then the backfill", urgent: true });
  expect(chief.calls().slice(2).map((c) => c.prompt.split("\n")[0])).toEqual(["apply Add an index; note=index first, then the backfill", "apply Backfill a column; note=index first, then the backfill"]);
  expect((await drafts(page, srv)).filter((k) => k.startsWith("gate:"))).toEqual([]);
});

test("E9.18-1 everything clickable shows the hand cursor", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: cur\nnodes:\n  - { id: g, type: gate, kind: approve, value: x }\n");
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "cur" });
  const cursor = (testid: string) => tid(page, testid).first().evaluate((el) => getComputedStyle(el).cursor);
  const cursorOf = (selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).cursor);

  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  await wfTab(page);
  for (const id of ["nav-workflows", "nav-settings", "gates-badge", "btn-new", "btn-run", "btn-import", "wf-picker", "wf-agent"]) expect(await cursor(id), id).toBe("pointer");
  expect(await cursorOf('[data-testid="palette-mcp-unavailable"] summary')).toBe("pointer");
  expect(await cursor("btn-export")).toBe("not-allowed");
  expect(await cursor("wf-name")).toBe("text");
  expect(await cursor("palette-agent")).toBe("grab");
  expect(await cursor("palette-mcp-slack")).toBe("default");
  await drop(page, "palette-agent", 320, 160);
  for (const id of ["node-delete", "node-mcp-all", "node-model", "node-irreversible", "help-prompt"]) expect(await cursor(id), id).toBe("pointer");
  expect(await cursorOf('label:has([data-testid="node-mcp-all"])')).toBe("pointer");
  expect(await cursor("node-prompt")).toBe("text");

  await tid(page, "workflows-tab-runs").click();
  // New input data set is on the Input data tab.
  await tid(page, "runs-tab-input-sets").click();
  for (const id of ["new-run-new", "wf-picker", "runs-tab-runs"]) expect(await cursor(id), id).toBe("pointer");
  // A hash change does not reload the page, which stays on the tab it shows (18.6): open the runs by their tab.
  await tid(page, "runs-tab-runs").click();
  await expect(tid(page, "run-row-1")).toBeVisible();
  expect(await cursor("run-row-1")).toBe("pointer");
  await tid(page, "run-row-1").click();
  for (const id of ["btn-pause", "btn-cancel", "gate-approve", "gate-reject", "replay-next", "replay-node"]) expect(await cursor(id), id).toBe("pointer");
  await expect(tid(page, "btn-resume")).toHaveCount(0);
  expect(await cursorOf('[data-testid="replay"] summary')).toBe("pointer");
  expect(await cursorOf('[data-testid^="replay-row-"]')).toBe("pointer");
  expect(await cursorOf('[data-testid^="node-run-"]')).toBe("pointer");

  await tid(page, "nav-settings").click();
  await showSettings(page, "mcp");
  expect(await cursor("btn-discover"), "btn-discover").toBe("pointer");
  await showSettings(page, "general");
  for (const id of ["setting-default-adapter", "setting-notify"]) expect(await cursor(id), id).toBe("pointer");
});

test("E9.19-2 the panel says what a step knows about earlier steps, and the run page shows what was added", async ({ chief, boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await drop(page, "palette-agent", 300, 100);
  await tid(page, "node-id").fill("find");
  await tid(page, "node-prompt").fill(`Find my action items ${fake({ output: { action_items: [{ what: "Review PR 12" }] } })}`);
  await drop(page, "palette-agent", 300, 320);
  await tid(page, "node-id").fill("act");
  await tid(page, "node-prompt").fill("Do the first one.");
  await expect(tid(page, "node-context")).toHaveValue("previous");
  await expect(tid(page, "node-context").locator("option")).toHaveText(["the step before", "every earlier step", "nothing, just the prompt"]);
  await expect(async () => {
    await connect(page, "find", "act");
    await expect(page.locator(".react-flow__edge")).toHaveCount(1, { timeout: 1500 });
  }).toPass({ timeout: 20_000 });
  await wfTab(page);
  await tid(page, "wf-name").fill("knows");
  await tid(page, "wf-base-dir").fill(chief.dir);
  await saved(page, "knows", 1);
  const act = async () => (await srv.api("GET", "/api/workflows/knows")).body.definition.nodes[1];
  expect("context" in (await act())).toBe(false);
  await flowNode(page, "act").click();
  await expect(async () => {
    await tid(page, "help-context").hover();
    await expect(tid(page, "help-text-context")).toContainText("Steps share results, not a conversation", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(tid(page, "help-text-context")).toContainText("can be any JSON");
  await page.mouse.move(5, 300);

  await tid(page, "btn-run").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  await showStepClosed(page, "act"); // the last step of a finished run opens with its details shown
  const id = await page.locator('[data-testid^="node-run-"][data-node-id="act"]').getAttribute("data-testid").then((t) => t!.replace("node-run-", ""));
  await expect(tid(page, `node-in-${id}`)).toHaveText("Do the first one.");
  await tid(page, `node-io-${id}`).click();
  await expect(tid(page, "node-input")).toContainText("Results of earlier steps of this workflow");
  await showInput(page); // the input is folded under the result
  // The prompt exactly as sent is in the raw view (the formatted one turns ### into a heading).
  await tid(page, "node-input-raw").click();
  await expect(tid(page, "node-input")).toContainText('### Result of step "find"');
  await expect(tid(page, "node-input")).toContainText('"what": "Review PR 12"');

  await page.goto(srv.url + "/#/designer/knows");
  await flowNode(page, "act").click();
  await tid(page, "node-context").selectOption("none");
  await expect.poll(async () => (await act()).context).toBe("none");
  await tid(page, "node-context").selectOption("all");
  await expect.poll(async () => (await act()).context).toBe("all");
  await tid(page, "node-context").selectOption("previous");
  await expect.poll(async () => "context" in (await act())).toBe(false);
});

test("E9.20-2 the run page shows the text a step wrote besides its result", async ({ chief, boot, page }) => {
  const prose = "## Todo list\n" + Array.from({ length: 8 }, (_, i) => `- T${i + 1}: task number ${i + 1}, link https://example.test/task/${i + 1}`).join("\n");
  const reply = `${prose}\n\n\`\`\`json\n{"status": "ok", "task_count": 8}\n\`\`\``;
  chief.importWorkflow(`name: prose\nnodes:\n  - { id: plan, type: agent, mcp: [], prompt: 'Plan ${fake({ text: reply })}' }\n  - { id: quick, type: agent, mcp: [], prompt: 'Quick' }\nedges: [plan -> quick]\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "prose" });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("completed");
  const id = async (node: string) => { await showStep(page, node); return (await page.locator(`[data-testid^="node-run-"][data-node-id="${node}"]`).getAttribute("data-testid"))!.replace("node-run-", ""); };
  const plan = await id("plan"), quick = await id("quick");

  await showStep(page, "plan"); // `id()` left the view on the last step it named
  await expect(tid(page, `node-out-${plan}`)).toContainText("Task count: 8"); // a readable preview, not JSON
  await expect(tid(page, `node-reply-note-${plan}`)).toContainText(`also wrote ${prose.length} characters of text besides its result`);
  await showStep(page, "quick");
  await expect(tid(page, `node-reply-note-${quick}`)).toHaveCount(0);
  await showStep(page, "plan");
  await tid(page, `node-io-${plan}`).click();
  await expect(tid(page, "node-reply").getByRole("heading", { name: "Todo list" })).toBeVisible();
  await expect(tid(page, "node-reply").locator("li")).toHaveCount(8);
  await tid(page, "node-reply-raw").click();
  await expect(tid(page, "node-reply")).toHaveText(prose);
  await tid(page, "node-output-json").click();
  await expect(tid(page, "node-output")).toContainText('"status": "ok"');
  await showStep(page, "quick");
  await page.locator(`[data-testid="node-run-${quick}"]`).click();
  await showInput(page); // the input is folded under the result
  await tid(page, "node-input-raw").click();
  await expect(tid(page, "node-input")).toContainText('### What step "plan" wrote besides its result');
  await expect(tid(page, "node-input")).toContainText("T8: task number 8, link https://example.test/task/8");
});

test("E9.21-1 a node row shows that it can be opened and whether it is open", async ({ chief, boot, page }) => {
  chief.importWorkflow(`name: rows\nnodes:\n  - { id: planner, type: agent, mcp: [], prompt: 'Plan ${fake({ output: { ok: 1 } })}' }\n  - { id: worker, type: agent, mcp: [], prompt: 'Work ${fake({ output: { ok: 2 } })}' }\nedges: [planner -> worker]\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "rows" });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("completed");
  /** Steps are tabs, so one row is in the DOM at a time: select the step's tab, then read its row. */
  const rowOf = async (node: string) => { await showStep(page, node); return page.locator(`[data-testid^="node-run-"][data-node-id="${node}"]`); };
  const arrow = async (node: string) => (await rowOf(node)).locator('[data-testid^="node-arrow-"]');
  const bg = async (node: string) => (await rowOf(node)).evaluate((el) => getComputedStyle(el).backgroundColor);
  const edge = async (node: string) => (await rowOf(node)).evaluate((el) => getComputedStyle(el).borderLeftColor);

  await expect(await rowOf("planner")).toHaveAttribute("aria-expanded", "false");
  await expect(await arrow("planner")).toHaveText("▸");
  await expect(await rowOf("planner")).toContainText("Details");
  await expect(tid(page, "node-details")).toHaveCount(0);
  const closedBg = await bg("worker");
  const closedEdge = await edge("worker");
  expect(closedEdge).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);

  await (await rowOf("planner")).click();
  await expect(await rowOf("planner")).toHaveAttribute("aria-expanded", "true");
  await expect(await arrow("planner")).toHaveText("▾");
  await expect(await rowOf("planner")).toContainText("Hide");
  await page.mouse.move(5, 5);
  expect(await bg("planner"), "the open row is highlighted").not.toBe(closedBg);
  expect(await edge("planner"), "the open row has the bar").not.toBe(closedEdge);
  await expect(tid(page, "node-details")).toHaveAttribute("data-for", "planner");
  await expect(tid(page, "node-details-title")).toHaveText("Details of planner (agent, completed)");
  await tid(page, "node-output-json").click();
  await expect(tid(page, "node-output")).toContainText('"ok": 1');

  await expect(await rowOf("worker")).toHaveAttribute("aria-expanded", "false");
  // Polled: a row's colour fades back, so one read can catch it at an alpha nobody chose.
  await expect.poll(() => bg("worker")).toBe(closedBg);
  await expect(tid(page, "node-details"), "and the open details did not follow it").toHaveCount(0);

  await (await rowOf("worker")).click();
  await expect(await rowOf("worker")).toHaveAttribute("aria-expanded", "true");
  await expect(tid(page, "node-details")).toHaveCount(1);
  await expect(tid(page, "node-details-title")).toContainText("Details of worker");
  await expect(tid(page, "node-output")).toContainText('"ok": 2');
  // Selecting a tab closes the row it leaves; worker's details do not follow the tab.
  await expect(await rowOf("planner")).toHaveAttribute("aria-expanded", "false");
  await expect(tid(page, "node-details")).toHaveCount(0);

  await (await rowOf("worker")).click();
  await expect(tid(page, "node-details")).toHaveCount(1);
  await tid(page, "node-details-hide").click();
  await expect(tid(page, "node-details")).toHaveCount(0);
  await expect(await rowOf("worker")).toHaveAttribute("aria-expanded", "false");
  await page.mouse.move(5, 5);
  await expect.poll(() => bg("worker")).toBe(closedBg);
});

test("E9.22-1 the pages fill a wide column next to the sidebar", async ({ chief, boot, page }) => {
  chief.importWorkflow(`name: wide\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'Go ${fake({ output: { ok: 1 } })}' }\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "wide" });
  const column = async () => {
    const el = tid(page, "page-column");
    await expect(el).toBeVisible();
    // The content box: the column without its side padding.
    return el.evaluate((n) => {
      const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
      return { left: r.left + parseFloat(cs.paddingLeft), right: r.right - parseFloat(cs.paddingRight), outer: r.width, mid: r.left + r.width / 2 };
    });
  };

  await page.setViewportSize({ width: 1600, height: 900 });
  for (const path of ["/#/runs", "/#/runs/1", "/#/settings"]) {
    await page.goto(srv.url + path);
    const c = await column();
    // Runs shares its width with the workflow panel (1600 − 72 rail − 224 panel − padding); Settings has no panel.
    expect(c.right - c.left, path).toBeGreaterThan(path === "/#/settings" ? 1300 : 1150);
  }

  await page.setViewportSize({ width: 2400, height: 900 });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("completed");
  const side = (await tid(page, "sidenav").boundingBox())!;
  // The workflow column is gone (23.4). A missing panel contributes no width.
  const panel = page.getByTestId("workflows-panel");
  const panelBox = (await panel.count()) ? await panel.boundingBox() : null;
  const left = side.width + (panelBox?.width ?? 0);
  const c = await column();
  // page-width caps it; it is centred in the space the panel leaves.
  expect(c.outer).toBe(1760);
  expect(Math.abs(c.mid - (left + (2400 - left) / 2))).toBeLessThan(10);
});

test("E9.23-1 a sidebar on the left replaces the top bar", async ({ chief, boot, page }) => {
  chief.importWorkflow(`name: side\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'Go ${fake({ output: { ok: 1 } })}' }\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "side" });
  await page.setViewportSize({ width: 1400, height: 900 });
  const box = async (id: string) => (await tid(page, id).boundingBox())!;

  for (const [path, key] of [["/#/runs", "runs"], ["/#/runs/1", "runs"], ["/#/designer", "designer"], ["/#/settings", "settings"]] as const) {
    await page.goto(srv.url + path);
    await expect(tid(page, `page-${key}`)).toBeVisible();
    const side = await box("sidenav");
    expect(side.x, path).toBe(0);
    expect(side.y, path).toBe(0);
    expect(side.height, path).toBe(900);
    const brand = await box("brand"), workflows = await box("nav-workflows"), library = await box("nav-library"), settings = await box("nav-settings");
    expect(brand.y, path).toBeLessThan(workflows.y);
    expect(workflows.y, path).toBeLessThan(library.y);
    expect(library.y, path).toBeLessThan(settings.y);
    expect(Math.abs(workflows.x - settings.x), path).toBeLessThan(1);
    for (const b of [brand, workflows, library, settings]) expect(b.x + b.width, path).toBeLessThanOrEqual(side.width);
    // Runs and the designer are views of Workflows, so the rail marks Workflows.
    await expect(tid(page, key === "settings" ? "nav-settings" : "nav-workflows")).toHaveAttribute("aria-current", "page");
    if (key !== "settings") await expect(tid(page, `workflows-tab-${key}`)).toHaveAttribute("aria-current", "page");
    const header = await box("app-header"), badge = await box("gates-badge");
    expect(header.y, path).toBe(0);
    expect(header.x, path).toBeGreaterThanOrEqual(side.width - 1);
    expect(badge.y + badge.height, path).toBeLessThanOrEqual(header.height);
    expect(1400 - (badge.x + badge.width), path).toBeLessThan(24);
    const main = await box(`page-${key}`);
    expect(main.x, path).toBeGreaterThanOrEqual(side.width - 1);
    expect(Math.abs(main.y - header.height), path).toBeLessThan(2);
    if (key !== "settings") {
      const tabs = await box("workflows-tabs");
      expect(tabs.y + tabs.height, path).toBeLessThanOrEqual(header.height + 1);
    }
  }

  await page.goto(srv.url + "/#/designer/side");
  const canvas = await box("canvas"), side = await box("sidenav"), ask = await box("designer-ask");
  expect(canvas.x).toBeGreaterThanOrEqual(side.width - 1);
  // Under the canvas there is one line to say a change in (26.7), and nothing else.
  expect(ask.height).toBeLessThan(64);
  expect(canvas.y + canvas.height + ask.height).toBeGreaterThan(900 - 40);
});

const DONE_WF = `name: done\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'Go ${fake({ output: { ok: 1 } })}' }\n`;
const GATED_WF = "name: gated\nnodes:\n  - { id: g, type: gate, kind: approve, value: ship it }\n";
/** Start runs over the API one after another, and wait until every one has stopped. */
async function makeRuns(srv: Server, workflows: string[]) {
  for (const workflow of workflows) await srv.api("POST", "/api/runs", { workflow });
  await expect.poll(async () => (await srv.api("GET", "/api/runs?limit=500")).body.every((r: any) => ["completed", "waiting_gate"].includes(r.status)), { timeout: 20_000 }).toBe(true);
}

test("E9.25-2 runs are deleted from the run list and from the run page, after a confirmation", async ({ chief, boot, page }) => {
  chief.importWorkflow(DONE_WF);
  chief.importWorkflow(GATED_WF);
  const srv = await boot();
  await makeRuns(srv, ["done", "done", "done", "gated"]);
  await gotoRuns(page, srv.url);
  await expect(tid(page, "run-row-4")).toContainText("waiting gate");

  await expect(tid(page, "run-select-4")).toBeDisabled();
  await expect(tid(page, "runs-delete")).toBeDisabled();

  const bin = await tid(page, "runs-delete").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { border: cs.borderWidth, bg: cs.backgroundColor, glyph: !!el.querySelector("svg"), text: (el.textContent ?? "").trim() };
  });
  expect(bin.border).toBe("0px");
  expect(bin.bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  expect(bin.glyph, "a drawn bin, not the word Delete").toBe(true);
  expect(bin.text).toBe("");
  await expect(tid(page, "run-delete-1")).toBeVisible();
  await expect(tid(page, "run-delete-4"), "a run in flight is not a record yet").toHaveCount(0);

  await tid(page, "run-select-1").check();
  expect(page.url()).toContain("#/runs");
  await expect(tid(page, "runs-selected")).toHaveText("1 selected");
  await tid(page, "runs-delete").click();
  await expect(tid(page, "confirm-delete")).toContainText("Delete run #1?");
  await expect(tid(page, "confirm-delete")).toContainText("This cannot be undone.");
  await tid(page, "confirm-delete-keep").click();
  await expect(tid(page, "confirm-delete")).toHaveCount(0);
  await expect(tid(page, "run-row-1")).toBeVisible();

  await tid(page, "runs-select-all").check();
  await expect(tid(page, "runs-selected")).toHaveText("3 selected");
  await expect(tid(page, "run-select-4")).not.toBeChecked();
  await tid(page, "run-select-3").uncheck();
  await tid(page, "runs-delete").click();
  await expect(tid(page, "confirm-delete")).toContainText("Delete 2 runs?");
  await tid(page, "confirm-delete-yes").click();
  await expect(tid(page, "confirm-delete")).toHaveCount(0);
  await expect(tid(page, "run-row-1")).toHaveCount(0);
  await expect(tid(page, "run-row-2")).toHaveCount(0);
  await expect(tid(page, "run-row-3")).toBeVisible();
  await expect(tid(page, "runs-selected")).toHaveCount(0);

  await tid(page, "run-row-3").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  await tid(page, "btn-delete-run").click();
  await expect(tid(page, "confirm-delete")).toContainText("Delete run #3?");
  await tid(page, "confirm-delete-yes").click();
  await expect(page).toHaveURL(/#\/runs\?tab=runs$/);
  await expect(tid(page, "run-panel")).toHaveCount(0);
  await expect(tid(page, "runs-table")).toBeVisible();
  await expect(tid(page, "run-row-3")).toHaveCount(0);
  expect((await srv.api("GET", "/api/runs/3")).status).toBe(404);

  // The row's bin must not open the run on the way (the button stops the event).
  const created = await srv.api("POST", "/api/runs", { workflow: "done" });
  const fresh = created.body.run.id;
  await expect.poll(async () => (await srv.api("GET", `/api/runs/${fresh}`)).body.run?.status, { timeout: 20_000 }).toBe("completed");
  await page.reload();
  await tid(page, `run-delete-${fresh}`).click();
  await expect(tid(page, "confirm-delete")).toContainText(`Delete run #${fresh}?`);
  await tid(page, "confirm-delete-yes").click();
  await expect(tid(page, `run-row-${fresh}`)).toHaveCount(0);
  await expect(page, "the row's bin does not open the run").toHaveURL(/#\/runs(\?tab=runs)?$/);
  await expect(tid(page, "run-panel")).toHaveCount(0);
  await expect(tid(page, "run-row-4"), "the run that was not deleted is still there").toBeVisible();
  expect((await srv.api("GET", `/api/runs/${fresh}`)).status).toBe(404);

  await tid(page, "run-row-4").click();
  await expect(tid(page, "run-status")).toHaveText("waiting gate");
  await expect(tid(page, "btn-delete-run")).toHaveCount(0);
});

test("E9.26-2 the run list is paged", async ({ chief, boot, page }) => {
  chief.importWorkflow(DONE_WF);
  chief.importWorkflow(`name: other\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'Go ${fake({ output: { ok: 2 } })}' }\n`);
  const srv = await boot();
  await makeRuns(srv, Array.from({ length: 30 }, (_, i) => ((i + 1) % 3 === 0 ? "other" : "done")));
  await gotoRuns(page, srv.url);
  const rows = page.locator('[data-testid^="run-row-"]');

  await expect(tid(page, "runs-pager-range")).toHaveText("1–10 of 30");
  await expect(tid(page, "runs-pager-page")).toHaveText("Page 1 of 3");
  await expect(rows).toHaveCount(10);
  await expect(tid(page, "run-row-30")).toBeVisible();
  await expect(tid(page, "runs-pager-prev")).toBeDisabled();

  await tid(page, "runs-pager-next").click();
  await expect(tid(page, "runs-pager-range")).toHaveText("11–20 of 30");
  await expect(tid(page, "runs-pager-page")).toHaveText("Page 2 of 3");
  await expect(rows).toHaveCount(10);
  await tid(page, "runs-pager-next").click();
  await expect(tid(page, "runs-pager-range")).toHaveText("21–30 of 30");
  await expect(rows).toHaveCount(10);
  await expect(tid(page, "run-row-1")).toBeVisible();
  await expect(tid(page, "runs-pager-next")).toBeDisabled();
  await tid(page, "runs-pager-prev").click();
  await expect(tid(page, "runs-pager-range")).toHaveText("11–20 of 30");

  await tid(page, "runs-pager-size").selectOption("50");
  await expect(tid(page, "runs-pager-range")).toHaveText("1–30 of 30");
  await expect(rows).toHaveCount(30);
  await expect(tid(page, "runs-pager-page")).toHaveText("Page 1 of 1");
  await tid(page, "runs-pager-size").selectOption("10");

  await tid(page, "runs-pager-next").click();
  await expect(tid(page, "runs-pager-range")).toHaveText("11–20 of 30");
  await chooseWorkflow(page, "other");
  await expect(tid(page, "runs-pager-range")).toHaveText("1–10 of 10");
  await expect(rows).toHaveCount(10);
  await chooseWorkflow(page, "");
  await expect(tid(page, "runs-pager-range")).toHaveText("1–10 of 30");

  await tid(page, "runs-pager-next").click();
  await tid(page, "runs-pager-next").click();
  await expect(tid(page, "runs-pager-range")).toHaveText("21–30 of 30");
  await tid(page, "runs-select-all").check();
  await tid(page, "runs-delete").click();
  await tid(page, "confirm-delete-yes").click();
  await expect(tid(page, "runs-pager-range")).toHaveText("11–20 of 20");
  await expect(tid(page, "runs-pager-page")).toHaveText("Page 2 of 2");
  await expect(rows).toHaveCount(10);
});

test("E9.27-1 the settings page uses the full width", async ({ boot, page }) => {
  const srv = await boot();
  const content = () => tid(page, "page-column").evaluate((n) => {
    const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
    return { left: r.left + parseFloat(cs.paddingLeft), right: r.right - parseFloat(cs.paddingRight) };
  });
  const box = async (id: string) => (await tid(page, id).boundingBox())!;

  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(srv.url + "/#/settings");
  await expect(tid(page, "doctor-ok")).toBeVisible();
  let c = await content(), form = await box("settings-card"), env = await box("doctor-summary");
  expect(Math.abs(form.y - env.y)).toBeLessThan(2);
  expect(Math.abs(form.x - c.left)).toBeLessThan(2);
  expect(Math.abs(env.x + env.width - c.right)).toBeLessThan(2);
  expect(env.x).toBeGreaterThan(form.x + form.width);

  await page.setViewportSize({ width: 800, height: 900 });
  c = await content(); form = await box("settings-card"); env = await box("doctor-summary");
  expect(env.y).toBeGreaterThan(form.y + form.height);
  for (const b of [form, env]) {
    expect(Math.abs(b.x - c.left)).toBeLessThan(2);
    expect(Math.abs(b.x + b.width - c.right)).toBeLessThan(2);
  }
});

test("E9.28-1 the sidebar is the icon rail, on every page and after a reload", async ({ boot, page }) => {
  const srv = await boot();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(srv.url + "/#/runs");
  const width = async (id: string) => Math.round((await tid(page, id).boundingBox())!.width);
  await expect(tid(page, "sidenav")).toHaveAttribute("data-collapsed", "true");
  await expect(tid(page, "nav-collapse"), "there is no expand control").toHaveCount(0);
  expect(await width("sidenav")).toBe(72);
  await expect(tid(page, "nav-workflows-caption"), "the name is drawn, not only announced").toBeVisible();
  expect((await tid(page, "nav-workflows-caption").boundingBox())!.height, "one line").toBeLessThan(16);
  await expect(tid(page, "brand")).toHaveText("Chief");
  await expect(tid(page, "gates-badge")).toHaveAttribute("data-count", "0");

  for (const key of ["designer", "settings", "runs"]) {
    // Settings has no tab strip, so there the rail item comes first.
    if (key === "settings") await tid(page, "nav-settings").click();
    else {
      if (!(await tid(page, "workflows-tabs").count())) await tid(page, "nav-workflows").click();
      await tid(page, `workflows-tab-${key}`).click();
    }
    await expect(tid(page, `page-${key}`)).toBeVisible();
    await expect(tid(page, key === "settings" ? "nav-settings" : "nav-workflows")).toHaveAttribute("aria-current", "page");
    expect(await width("sidenav")).toBe(72);
    expect(await width(`page-${key}`), `${key} fills the rest`).toBeGreaterThan(1200);
  }

  await page.reload();
  await expect(tid(page, "sidenav")).toHaveAttribute("data-collapsed", "true");
  expect(await width("sidenav")).toBe(72);
});

test("E9.28-2 on a phone-sized window the sidebar becomes a menu and no page scrolls sideways", async ({ chief, boot, page }) => {
  chief.importWorkflow(DONE_WF);
  const srv = await boot();
  await makeRuns(srv, ["done"]);
  await page.setViewportSize({ width: 375, height: 800 });
  const side = async () => (await tid(page, "sidenav").boundingBox())!;
  const closed = () => expect.poll(async () => { const b = await side(); return b.x + b.width; }).toBeLessThanOrEqual(0);

  for (const [path, key] of [["/#/runs", "runs"], ["/#/runs/1", "runs"], ["/#/designer/done", "designer"], ["/#/settings", "settings"]] as const) {
    await page.goto(srv.url + path);
    await expect(tid(page, `page-${key}`)).toBeVisible();
    if (path === "/#/runs/1") await expect(tid(page, "run-status")).toHaveText("completed");
    await expect(tid(page, "mobile-bar")).toBeVisible();
    await expect(tid(page, "gates-badge-bar")).toHaveText("0 gates waiting");
    await closed();
    await expect(tid(page, "nav-collapse")).toBeHidden();
    const overflow = await page.evaluate((k) => {
      const main = document.querySelector(`[data-testid="page-${k}"]`)!;
      return { doc: document.documentElement.scrollWidth, main: main.scrollWidth - main.clientWidth };
    }, key);
    expect(overflow.doc, path).toBeLessThanOrEqual(375);
    expect(overflow.main, path).toBeLessThanOrEqual(0);
  }

  await page.goto(srv.url + "/#/designer/done");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  const [pal, canvas, panel] = [await tid(page, "palette").boundingBox(), await tid(page, "canvas").boundingBox(), await tid(page, "side-panel").boundingBox()];
  expect(canvas!.y).toBeGreaterThanOrEqual(pal!.y + pal!.height - 1);
  expect(panel!.y).toBeGreaterThanOrEqual(canvas!.y + canvas!.height - 1);
  // The page area is the window less its vertical scrollbar.
  const area = await tid(page, "page-designer").evaluate((n) => n.clientWidth);
  for (const b of [pal!, canvas!, panel!]) expect(Math.abs(b.width - area)).toBeLessThan(2);

  await tid(page, "nav-menu").click();
  await expect(tid(page, "sidenav")).toHaveAttribute("data-open", "true");
  await expect.poll(async () => (await side()).x).toBe(0);
  await expect(tid(page, "nav-backdrop")).toBeVisible();
  await expect(tid(page, "nav-workflows")).toContainText("Workflows");
  await tid(page, "nav-settings").click();
  await expect(tid(page, "page-settings")).toBeVisible();
  await expect(tid(page, "sidenav")).toHaveAttribute("data-open", "false");
  await closed();

  await tid(page, "nav-menu").click();
  await expect(tid(page, "sidenav")).toHaveAttribute("data-open", "true");
  const close = (await tid(page, "nav-close").boundingBox())!, drawer = (await side());
  expect(close.y - drawer.y).toBeLessThan(24);
  expect(drawer.x + drawer.width - (close.x + close.width)).toBeLessThan(20);
  await tid(page, "nav-close").click();
  await expect(tid(page, "sidenav")).toHaveAttribute("data-open", "false");
  await closed();
  await tid(page, "nav-menu").click();
  await expect(tid(page, "sidenav")).toHaveAttribute("data-open", "true");
  await page.keyboard.press("Escape");
  await expect(tid(page, "sidenav")).toHaveAttribute("data-open", "false");
  await tid(page, "nav-menu").click();
  await expect(tid(page, "nav-backdrop")).toBeVisible();
  await tid(page, "nav-backdrop").click({ position: { x: 340, y: 400 } });
  await expect(tid(page, "nav-backdrop")).toHaveCount(0);
  await closed();
});

test("E9.29-1 a button shows a spinner instead of its label while its action is under way", async ({ chief, boot, page }) => {
  chief.importWorkflow(DONE_WF);
  const srv = await boot();
  await page.goto(srv.url + "/#/runs");
  await openInputSetPanel(page);
  await expect(tid(page, "input-set-workflow")).toHaveValue("done");
  // Start run is on the saved set (15.125): save the new one first (18.6).
  await tid(page, "input-set-save").click();
  const start = tid(page, "input-set-start");
  await expect(start).toBeEnabled();

  let release!: () => void;
  await page.route("**/api/runs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await new Promise<void>((r) => (release = r));
    await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "the server said no" }) });
  }, { times: 1 });
  const idle = (await start.boundingBox())!;
  await start.click();
  await expect(start).toHaveAttribute("aria-busy", "true");
  await expect(start).toBeDisabled();
  await expect(start.getByTestId("spinner")).toBeVisible();
  // Computed style, not toBeHidden: the wrapper is `display: contents`, so Playwright reports it visible.
  await expect(start.getByText("Start run")).toHaveCSS("visibility", "hidden");
  const busy = (await start.boundingBox())!;
  expect(Math.abs(busy.width - idle.width)).toBeLessThan(1);
  expect(Math.abs(busy.height - idle.height)).toBeLessThan(1);
  // Start run saves the set before it starts the run, so the run request may not have arrived yet (18.6).
  await expect.poll(() => typeof release).toBe("function");
  release();
  // The panel's error box is `input-set-error` since the panel replaced the old form (15.125).
  await expect(tid(page, "input-set-error")).toHaveText("the server said no");
  await expect(start).not.toHaveAttribute("aria-busy", /./);
  await expect(start.getByText("Start run")).not.toHaveCSS("visibility", "hidden");
  await expect(start.getByTestId("spinner")).toHaveCount(0);
  await expect(start).toBeEnabled();
  expect((await srv.api("GET", "/api/runs")).body).toHaveLength(0);

  await page.route("**/api/runs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await new Promise((r) => setTimeout(r, 800));
    await route.fallback();
  }, { times: 1 });
  await start.click();
  await expect(start.getByTestId("spinner")).toBeVisible();
  await start.click({ force: true }).catch(() => {});
  await expect(tid(page, "run-title")).toHaveText("Run #1 · done v1");
  await expect(tid(page, "run-status")).toHaveText("completed");
  expect((await srv.api("GET", "/api/runs")).body).toHaveLength(1);

  await page.route("**/api/mcp/refresh", async (route) => { await new Promise((r) => setTimeout(r, 800)); await route.fallback(); }, { times: 1 });
  await tid(page, "nav-settings").click();
  await showSettings(page, "mcp");
  const refresh = tid(page, "btn-discover");
  await refresh.click();
  await expect(refresh).toHaveAttribute("aria-busy", "true");
  await expect(refresh.getByTestId("spinner")).toBeVisible();
  await expect(refresh).not.toHaveAttribute("aria-busy", /./, { timeout: 15_000 });
  await expect(refresh.getByText("Refresh MCP servers")).toBeVisible();

  await page.route("**/api/runs/delete", async (route) => { await new Promise((r) => setTimeout(r, 800)); await route.fallback(); }, { times: 1 });
  await page.goto(srv.url + "/#/runs/1");
  await tid(page, "btn-delete-run").click();
  const yes = tid(page, "confirm-delete-yes");
  await yes.click();
  await expect(yes.getByTestId("spinner")).toBeVisible();
  await expect(tid(page, "confirm-delete-keep")).toBeDisabled();
  await expect(tid(page, "runs-table")).toBeVisible();
  await expect(tid(page, "runs-empty")).toBeVisible();
});

test("E9.30-1 the designer side panel is resized with a handle on its left edge", async ({ boot, page }) => {
  const srv = await boot();
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  const width = async (id: string) => (await tid(page, id).boundingBox())!.width;
  const handle = tid(page, "panel-resize");
  await expect(handle).toBeVisible();
  await expect(handle).toHaveAttribute("role", "separator");
  expect(await width("side-panel")).toBe(384);
  const canvas0 = await width("canvas");

  /** Drag the handle by dx (negative is to the left, which widens the panel) and count the draft writes. */
  const drag = async (dx: number) => {
    let writes = 0;
    const count = (r: any) => { if (r.url().includes("/api/drafts/ui%3Adesigner-panel-width") && r.method() !== "GET") writes++; };
    page.on("request", count);
    const b = (await handle.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + 200);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + b.width / 2 + (dx * i) / 10, b.y + 200);
    await page.mouse.up();
    await page.waitForTimeout(150);
    page.off("request", count);
    return writes;
  };

  expect(await drag(-200)).toBe(1);
  expect(await width("side-panel")).toBe(584);
  expect(Math.abs(await width("canvas") - (canvas0 - 200))).toBeLessThan(2);
  await expect(handle).toHaveAttribute("aria-valuenow", "584");

  await drag(-2000);
  expect(await width("side-panel")).toBe(960);
  await drag(2000);
  expect(await width("side-panel")).toBe(320);

  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  expect(await width("side-panel")).toBe(336);
  await page.keyboard.press("Shift+ArrowLeft");
  expect(await width("side-panel")).toBe(400);
  await page.keyboard.press("ArrowRight");
  expect(await width("side-panel")).toBe(384);
  await drag(-100);
  expect(await width("side-panel")).toBe(484);
  await handle.dblclick();
  expect(await width("side-panel")).toBe(384);

  await drag(-116);
  expect(await width("side-panel")).toBe(500);
  await expect.poll(() => page.evaluate(() => (window as any).__chiefDraftWrites)).toBe(0);
  await page.reload();
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  expect(await width("side-panel")).toBe(500);

  await page.setViewportSize({ width: 375, height: 800 });
  await expect(handle).toBeHidden();
  const area = await tid(page, "page-designer").evaluate((n) => n.clientWidth);
  expect(Math.abs(await width("side-panel") - area)).toBeLessThan(2);
});

test("E9.31-1 recorded text on the run page is readable in full, with markdown formatted and raw one click away", async ({ chief, boot, page }) => {
  const prose = [
    "## Todo list",
    "",
    "- **T1**: review [PR 12](https://example.test/pr/12)",
    "- T2: reply on the thread",
    "",
    "| id | priority |",
    "|---|---|",
    "| T1 | high |",
    "",
    "Run `make check` first. <img src=x onerror=\"window.__xss = 1\"> <b>bold tag</b>",
  ].join("\n");
  const items = Array.from({ length: 80 }, (_, i) => ({ id: `T${i + 1}`, title: `a long task title number ${i + 1} `.repeat(4) }));
  const reply = `${prose}\n\n\`\`\`json\n${JSON.stringify({ status: "ok", items })}\n\`\`\``;
  const imported = chief.importWorkflow(["name: md", "nodes:", "  - id: plan", "    type: agent", "    mcp: []", "    prompt: |", "      ## Plan the day", "", "      - read Slack", `      - list the tasks ${fake({ text: reply })}`, "  - { id: ok, type: gate, kind: approve, value: go }", "edges: [plan -> ok]", ""].join("\n"));
  expect(imported.code, imported.stdout + imported.stderr).toBe(0);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "md" });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("waiting gate");
  const id = async (node: string) => { await showStep(page, node); return (await page.locator(`[data-testid^="node-run-"][data-node-id="${node}"]`).getAttribute("data-testid"))!.replace("node-run-", ""); };
  const plan = await id("plan"), gate = await id("ok");

  await showStep(page, "plan"); // `id()` left the view on the gate
  await expect(tid(page, `node-out-${plan}`)).toHaveAttribute("data-clipped", "true");
  await expect(tid(page, `node-out-${plan}-more`)).toBeVisible();
  await tid(page, `node-io-${plan}`).click();

  const reply$ = tid(page, "node-reply");
  await expect(reply$).toHaveAttribute("data-format", "formatted");
  await expect(reply$.getByRole("heading", { name: "Todo list" })).toBeVisible();
  await expect(reply$.locator("li")).toHaveCount(2);
  await expect(reply$.locator("strong")).toHaveText("T1");
  await expect(reply$.locator("table td").first()).toHaveText("T1");
  await expect(reply$.locator("code")).toHaveText("make check");
  const link = reply$.getByRole("link", { name: "PR 12" });
  await expect(link).toHaveAttribute("href", "https://example.test/pr/12");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noopener/);
  await expect(reply$.locator("img")).toHaveCount(0);
  await expect(reply$.locator("b")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();

  await tid(page, "node-reply-raw").click();
  await expect(reply$).toHaveAttribute("data-format", "raw");
  await expect(tid(page, "node-reply-raw")).toHaveAttribute("aria-pressed", "true");
  await expect(reply$).toHaveText(prose);
  await tid(page, "node-reply-formatted").click();
  await expect(reply$.getByRole("heading", { name: "Todo list" })).toBeVisible();

  await tid(page, "node-output-json").click();
  const out = tid(page, "node-output");
  await expect(out).toHaveAttribute("data-expanded", "false");
  const sizes = () => out.evaluate((n) => ({ sw: n.scrollWidth, cw: n.clientWidth, sh: n.scrollHeight, ch: n.clientHeight }));
  let z = await sizes();
  expect(z.sw).toBeLessThanOrEqual(z.cw);
  expect(z.sh).toBeGreaterThan(z.ch);
  await expect(tid(page, "node-output-more")).toBeVisible();
  await tid(page, "node-output-expand").click();
  await expect(out).toHaveAttribute("data-expanded", "true");
  z = await sizes();
  expect(z.sh).toBeLessThanOrEqual(z.ch + 1);
  await expect(out).toContainText('"id": "T80"');
  await expect(tid(page, "node-output-more")).toHaveCount(0);
  await tid(page, "node-output-expand").click();
  await expect(out).toHaveAttribute("data-expanded", "false");

  await tid(page, "node-output-json").click();
  await expect(out).toHaveAttribute("data-lang", "json");
  await expect(out.locator('[data-json="key"]').first()).toHaveText('"status"');
  await expect(out.locator('[data-json="string"]').first()).toHaveText('"ok"');
  const colour = (kind: string) => out.locator(`[data-json="${kind}"]`).first().evaluate((n) => getComputedStyle(n).color);
  expect(await colour("key")).not.toBe(await colour("string"));
  expect(JSON.parse((await out.textContent())!).items).toHaveLength(80);
  await expect(tid(page, "node-input")).not.toHaveAttribute("data-lang", "json");

  await tid(page, "node-output-copy").click();
  await expect(tid(page, "node-output-copy")).toHaveText("Copied");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(copied).items).toHaveLength(80);

  await showInput(page); // the input is folded under the result
  await expect(tid(page, "node-input").getByRole("heading", { name: "Plan the day" })).toBeVisible();
  await tid(page, "node-input-raw").click();
  await expect(tid(page, "node-input")).toContainText("## Plan the day");

  await showStep(page, "ok");
  await page.locator(`[data-testid="node-run-${gate}"]`).click();
  await expect(tid(page, "node-input")).toHaveAttribute("data-format", "raw");
  await expect(tid(page, "node-input-raw")).toHaveCount(0);
  await expect(tid(page, "node-input")).toHaveAttribute("data-lang", "json");
  await expect(tid(page, "node-input").locator('[data-json="key"]').first()).toHaveText('"message"');
  await tid(page, "node-details-hide").click();
  await showStep(page, "plan");
  await expect(tid(page, `node-out-${plan}`)).toContainText("a long task title number 1");
  await expect(tid(page, `node-out-${plan}`).locator("[data-json]")).toHaveCount(0);
});

test("E9.32-2 the workspace directory setting is empty by default and shows the default", async ({ chief, boot, page }) => {
  const srv = await boot();
  const workspace = join(dirname(chief.home), "workspace");
  await page.goto(srv.url + "/#/settings");
  const field = tid(page, "setting-workspace-dir");
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", workspace);
  await expect(page.getByText(`Empty: ${workspace}`)).toBeVisible();

  await field.fill("~/flows");
  await expect.poll(async () => (await srv.api("GET", "/api/settings")).body["workspace-dir"]).toBe("~/flows");
  await field.fill("");
  await expect.poll(async () => (await srv.api("GET", "/api/settings")).body["workspace-dir"] ?? null).toBeNull();
  expect((await srv.api("GET", "/api/meta")).body.workspace_dir).toBe(workspace);

  await tid(page, "nav-workflows").click();
  await tid(page, "workflows-tab-designer").click();
  await wfTab(page);
  await tid(page, "wf-name").fill("fresh-flow");
  await expect(tid(page, "wf-base-dir")).toHaveAttribute("placeholder", `${workspace}/fresh-flow`);
});

test("E9.34-2 the designer lists the MCP servers of the workflow's folder", async ({ chief, boot, page }) => {
  const a = join(chief.dir, "flows", "a"), b = join(chief.dir, "flows", "b");
  for (const d of [a, b]) mkdirSync(d, { recursive: true });
  writeFileSync(join(a, "fake-mcp-list.txt"), "localgit: https://example.test/mcp (HTTP) - ✔ Connected\n");
  for (const [dir, name] of [[a, "wa"], [b, "wb"]]) {
    writeFileSync(join(dir, `${name}.yaml`), `name: ${name}\nnodes:\n  - { id: x, type: agent, mcp: [], prompt: hi }\n`);
    const r = chief.run(["workflow", "import", join(dir, `${name}.yaml`), "--json"]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
  }
  const srv = await boot();

  await page.goto(srv.url + "/#/designer/wa");
  await expect(tid(page, "palette-mcp-folder")).toHaveText(`in ${a}`);
  await expect(tid(page, "palette-mcp-localgit")).toHaveAttribute("data-status", "connected");
  await expect(tid(page, "palette-mcp-github-custom")).toBeVisible();

  await page.goto(srv.url + "/#/designer/wb");
  await expect(tid(page, "palette-mcp-folder")).toHaveText(`in ${b}`);
  await expect(tid(page, "palette-mcp-github-custom")).toBeVisible();
  await expect(tid(page, "palette-mcp-localgit")).toHaveCount(0);

  await newWorkflow(page, "fresh");
  await expect(tid(page, "palette-mcp-folder")).toHaveText(`in ${join(dirname(chief.home), "workspace", "fresh")}`);
  await expect(tid(page, "palette-mcp-localgit")).toHaveCount(0);
  await wfTab(page);
  await tid(page, "wf-base-dir").fill(a);
  await expect(tid(page, "palette-mcp-folder")).toHaveText(`in ${a}`);
  await expect(tid(page, "palette-mcp-localgit")).toBeVisible();
});

test("E9.36-1 a waiting gate is answered at the top of its run, and its step says so", async ({ chief, boot, page }) => {
  chief.importWorkflow(`name: inline\nnodes:\n  - { id: plan, type: agent, mcp: [], prompt: 'Plan ${fake({ output: { ok: 1 } })}' }\n  - { id: check, type: gate, kind: input, message: Anything to change? }\nedges: [plan -> check]\n`);
  chief.importWorkflow(`name: costly\nbudget: { max-usd: 0.5 }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A ${fake({ output: { ok: 1 }, cost: 1 })}' }\n  - { id: b, type: agent, mcp: [], prompt: 'B ${fake({ output: { ok: 2 } })}' }\nedges: [a -> b]\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "inline" });
  await srv.api("POST", "/api/runs", { workflow: "costly" });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("waiting gate");
  const id = async (node: string) => { await showStep(page, node); return (await page.locator(`[data-testid^="node-run-"][data-node-id="${node}"]`).getAttribute("data-testid"))!.replace("node-run-", ""); };
  const check = await id("check");

  await showStep(page, "check");
  const form = tid(page, "gate-notice").locator('[data-reason="node"][data-kind="input"]');
  await expect(form).toBeVisible();
  await expect(tid(page, `node-gate-${check}`)).toContainText("at the top of this page");
  await expect(page.locator("[data-reason]")).toHaveCount(1);
  const [f, g] = [(await form.boundingBox())!, (await tid(page, `node-run-${check}`).boundingBox())!];
  expect(f.y, "the question is above the steps (25.5)").toBeLessThan(g.y);
  await expect(tid(page, `node-out-${check}`)).toHaveText("(waiting for your answer)");
  const order = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="node-tab-"]')].map((t) => t.getAttribute("data-node-id")));
  expect(order).toEqual(["plan", "check"]);

  await expect(tid(page, "gate-notice")).toContainText("waiting for your answer at step check");
  expect((await tid(page, "gate-notice").boundingBox())!.y, "the notice is above the steps").toBeLessThan((await tid(page, "node-tabs").boundingBox())!.y);
  await tid(page, "gate-text").fill("all good");
  await tid(page, "gate-submit").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  await expect(page.locator("[data-reason]")).toHaveCount(0);
  await expect(tid(page, "gate-notice")).toHaveCount(0);

  await page.goto(srv.url + "/#/runs/2");
  const budget = page.locator('[data-reason="budget"]');
  await expect(budget).toBeVisible();
  await expect(tid(page, "timeline").locator('[data-reason="budget"]')).toHaveCount(0);
  expect((await budget.boundingBox())!.y).toBeLessThan((await tid(page, "timeline").boundingBox())!.y);
});

test("E9.37-1 a prompt can be refined by the agent CLI, and the author can go back to their own text", async ({ chief, boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await wfTab(page);
  await tid(page, "wf-name").fill("refined");
  await tid(page, "wf-base-dir").fill(chief.dir);
  await drop(page, "palette-agent", 300, 160);
  const prompt = tid(page, "node-prompt"), refine = tid(page, "node-prompt-refine");
  // The sparkle says "an agent writes this".
  await expect(refine.locator("svg")).toHaveCount(1);

  await expect(refine).toBeDisabled();
  await expect(refine).toHaveText("Refine with claude-code");

  // The fake CLI replies with the text in its directive.
  const rough = `sumarize slack msgs for {{inputs.who}} n list todos ${fake({ text: "Summarise the Slack messages for {{inputs.who}} and list the action items.", sleep_ms: 400, cost: 0.02 })}`;
  await prompt.fill(rough);
  await refine.click();
  await expect(refine).toHaveAttribute("aria-busy", "true");
  await expect(prompt).toHaveValue("Summarise the Slack messages for {{inputs.who}} and list the action items.");
  await expect(tid(page, "node-prompt-refined")).toContainText("Rewritten by claude-code");
  // The rewrite's price is hidden with the other dollar figures.
  await expect(tid(page, "node-prompt-refined")).not.toContainText("$");
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/refined")).body?.definition?.nodes?.[0]?.prompt).toBe("Summarise the Slack messages for {{inputs.who}} and list the action items.");

  const call = chief.calls().at(-1)!;
  expect(call.prompt).toContain(`<prompt>\n${rough}\n</prompt>`);
  expect(call.prompt).toContain("Keep every template placeholder exactly as written");
  expect(call.prompt).toContain("Do not add requirements");
  expect(call.prompt).toContain("prompt of one step of an automated workflow");
  expect(call.argv).toContain("--strict-mcp-config");
  expect(call.argv.join(" ")).toContain("--disallowedTools");
  expect((await srv.api("GET", "/api/runs")).body).toEqual([]);

  await expect.poll(() => page.evaluate(() => (window as any).__chiefDraftWrites)).toBe(0);
  await page.reload();
  await page.locator(".react-flow__node").first().click();
  await expect(tid(page, "node-prompt-refined")).toBeVisible();
  await tid(page, "node-prompt-refine-undo").click();
  await expect(prompt).toHaveValue(rough);
  await expect(tid(page, "node-prompt-refined")).toHaveCount(0);

  await refine.click();
  await expect(tid(page, "node-prompt-refined")).toBeVisible();
  await tid(page, "node-prompt-refine-keep").click();
  await expect(tid(page, "node-prompt-refined")).toHaveCount(0);
  await expect(prompt).toHaveValue("Summarise the Slack messages for {{inputs.who}} and list the action items.");

  await prompt.fill(`broken ${fake({ error: true })}`);
  await refine.click();
  await expect(tid(page, "node-prompt-refine-error")).toContainText("could not refine the prompt");
  await expect(prompt).toHaveValue(`broken ${fake({ error: true })}`);
  expect((await srv.api("POST", "/api/prompts/refine", { text: "  " })).status).toBe(400);

  await drop(page, "palette-gate", 300, 380);
  await tid(page, "node-gate-prompt").fill(`ask me wich ones ${fake({ text: "Show the tasks and let me pick which ones to do." })}`);
  await tid(page, "node-gate-prompt-refine").click();
  await expect(tid(page, "node-gate-prompt")).toHaveValue("Show the tasks and let me pick which ones to do.");
  expect(chief.calls().at(-1)!.prompt).toContain("instruction for a checkpoint");
});

test("E9.38-1 the logo is the tab icon, sits next to the name in the sidebar, and heads the README", async ({ boot, page }) => {
  const srv = await boot();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(srv.url + "/#/runs");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/logo.svg");
  const res = await page.request.get(srv.url + "/logo.svg");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("image/svg+xml");
  // Served from the source tree, not from a stale build.
  expect(await res.text()).toBe(readFileSync(join(ROOT_DIR, "packages/web/public/logo.svg"), "utf8"));

  const logo = tid(page, "brand-logo");
  await expect(logo).toBeVisible();
  expect(await logo.evaluate((n: HTMLImageElement) => n.complete && n.naturalWidth > 0)).toBe(true);
  await expect(tid(page, "brand")).toHaveText("Chief");
  // In the 72 px rail the word is clipped to a 1 px box for screen readers; the logo is the visible brand.
  const [l, name] = [(await logo.boundingBox())!, (await tid(page, "brand").getByText("Chief").boundingBox())!];
  expect(name.width, "the word is not drawn in the rail").toBeLessThanOrEqual(1);
  expect(l.x, "the logo sits inside the rail").toBeLessThanOrEqual(72);
  await expect(tid(page, "sidenav")).toHaveAttribute("data-collapsed", "true");

  const readme = readFileSync(join(ROOT_DIR, "README.md"), "utf8");
  expect(readme.split("\n").slice(0, 6).join("\n")).toContain("packages/web/public/logo.svg");
});

test("E9.41-3 the designer clones the open workflow and opens the copy", async ({ chief, boot, page }) => {
  const srv = await boot();
  await srv.api("PUT", "/api/workflows/weekly", { base_dir: chief.dir, definition: {
    name: "weekly", inputs: { hours: 8 },
    nodes: [
      { id: "collect", type: "agent", mcp: [], prompt: "Collect the updates.", position: { x: 40, y: 40 } },
      { id: "review", type: "gate", kind: "approve", message: "Review", position: { x: 40, y: 200 } },
      { id: "publish", type: "agent", mcp: [], prompt: "Publish them.", position: { x: 40, y: 360 } },
    ],
    edges: [{ from: "collect", to: "review" }, { from: "review", to: "publish" }],
  } });

  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  await expect(tid(page, "btn-clone")).toBeDisabled();

  await page.goto(srv.url + "/#/designer/weekly");
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await page.route("**/api/workflows/weekly/clone", async (route) => { await new Promise((r) => setTimeout(r, 500)); await route.fallback(); }, { times: 1 });
  await tid(page, "btn-clone").click();
  await expect(tid(page, "btn-clone")).toHaveAttribute("aria-busy", "true");

  await expect(page).toHaveURL(/#\/designer\/weekly-copy$/);
  await wfTab(page);
  await expect(tid(page, "wf-name")).toHaveValue("weekly-copy");
  await expect(tid(page, "designer-note")).toContainText('Cloned "weekly" as "weekly-copy". Type a new name in the Name field to rename it.');
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
  await tid(page, "wf-picker").click();
  await expect(tid(page, "wf-picker-option-weekly")).toBeVisible();
  await expect(tid(page, "wf-picker-option-weekly-copy")).toBeVisible();
  await page.keyboard.press("Escape");

  await wfTab(page);
  await tid(page, "wf-name").fill("weekly-short");
  await expect.poll(async () => (await srv.api("GET", "/api/workflows")).body.map((w: any) => w.name).sort()).toEqual(["weekly", "weekly-short"]);
  const orig = (await srv.api("GET", "/api/workflows/weekly")).body;
  expect(orig.version).toBe(1);
  expect(orig.definition.nodes.map((n: any) => n.id)).toEqual(["collect", "review", "publish"]);
});

test("E9.42-3 on the run page a failed step can be given another model, then the run resumes", async ({ chief, boot, page }) => {
  const err = "Prompt is too long: 251000 tokens > 200000 maximum context length";
  chief.importWorkflow(`name: big\nnodes:\n  - { id: plan, type: agent, mcp: [], prompt: 'PLAN ${fake({ output: { ok: 1 } })}' }\n  - { id: big, type: agent, mcp: [], model: sonnet, prompt: 'BIG ${fake({ by_start: [{ error: err }, { error: err }, { output: { done: true } }] })}' }\nedges: [plan -> big]\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "big" });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("failed");
  const id = async (node: string) => { await showStep(page, node); return (await page.locator(`[data-testid^="node-run-"][data-node-id="${node}"]`).last().getAttribute("data-testid"))!.replace("node-run-", ""); };
  const big = await id("big"), plan = await id("plan");

  await showStep(page, "big"); // `id()` left the view on plan
  const help = tid(page, `node-failed-help-${big}`);
  await expect(help).toContainText("ran out of room in the model's context window");
  await expect(help).toContainText("only this step and the ones after it run again");
  await showStep(page, "plan");
  await expect(tid(page, `node-failed-help-${plan}`)).toHaveCount(0);
  await showStep(page, "big");
  await help.getByRole("button", { name: "Change its model" }).click();

  await expect(tid(page, "step-context-hint")).toBeVisible();
  const select = tid(page, "step-model-select");
  await expect(select).toHaveAttribute("data-loaded", "true");
  await expect(select).toHaveValue("sonnet");
  await expect(select.locator("option")).toContainText(["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
  await select.selectOption("opus");
  await expect.poll(async () => (await srv.api("GET", "/api/runs/1")).body.run.definition.nodes.find((n: any) => n.id === "big").model).toBe("opus");
  await expect(tid(page, "step-model-error")).toHaveCount(0);

  await tid(page, "btn-resume").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  const bigCalls = chief.calls().filter((c) => c.prompt.startsWith("BIG"));
  expect(bigCalls.at(-1)!.argv[bigCalls.at(-1)!.argv.indexOf("--model") + 1]).toBe("opus");
  expect(chief.calls().filter((c) => c.prompt.startsWith("PLAN"))).toHaveLength(1);
  await expect(tid(page, "step-model")).toHaveCount(0);
  await expect(page.locator('[data-testid^="node-failed-help-"]')).toHaveCount(0);
});

test("E9.43-3 on the run page the prompts of unfinished steps can be changed, then the run resumes", async ({ chief, boot, page }) => {
  chief.importWorkflow(`
name: edit
nodes:
  - { id: a, type: agent, mcp: [], prompt: 'A ${fake({ output: { ok: 1 } })}' }
  - { id: b, type: agent, mcp: [], prompt: 'B-OLD ${fake({ error: "boom" })}' }
  - { id: c, type: agent, mcp: [], prompt: 'C-OLD ${fake({ output: { c: 1 } })}' }
edges: [a -> b, b -> c]
`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "edit" });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("failed");
  await showStep(page, "b");
  const bRow = page.locator('[data-testid^="node-run-"][data-node-id="b"]').last();
  const def = async (node: string) => (await srv.api("GET", "/api/runs/1")).body.run.definition.nodes.find((n: any) => n.id === node).prompt;

  await bRow.click();
  const prompt = tid(page, "step-prompt");
  await expect(prompt).toHaveValue(/^B-OLD /);
  const bNew = `B-NEW ${fake({ output: { b: 2 } })}`;
  await prompt.fill(bNew);
  await expect.poll(() => def("b")).toBe(bNew);
  await expect(tid(page, "step-edit-status")).toContainText("Saved for this run.");

  await tid(page, "node-tab-pending").click();
  await expect(tid(page, "not-started")).toContainText("c");
  await tid(page, "pending-step-c").getByRole("button").first().click();
  const cNew = `C-NEW ${fake({ output: { c: 2 } })}`;
  await tid(page, "pending-step-c").getByTestId("step-prompt").fill(cNew);
  await expect.poll(() => page.evaluate(() => (window as any).__chiefDraftWrites)).toBe(0);
  await page.reload();
  await tid(page, "node-tab-pending").click(); // a reload opens the tab that needs attention, not this one
  await tid(page, "pending-step-c").getByRole("button").first().click();
  await expect(tid(page, "pending-step-c").getByTestId("step-prompt")).toHaveValue(cNew);
  await expect.poll(() => def("c")).toBe(cNew);

  await tid(page, "btn-resume").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  expect(chief.calls().map((c) => c.prompt.split(" ")[0])).toEqual(["A", "B-OLD", "B-OLD", "B-NEW", "C-NEW"]);
  await expect(tid(page, "not-started")).toHaveCount(0);
});

test("E9.44-2 a step stuck at its own question is changed from the run page with the workflow's newer prompt", async ({ chief, boot, page }) => {
  const oldPrompt = `WRITE-OLD ${fake({ needs_input: { question: "I cannot read the page. Paste it?", proposed: null } }, { output: { status: "declined" } })}`;
  const newPrompt = `WRITE-NEW ${fake({ output: { status: "done" } })}`;
  const srv = await boot();
  const def = (prompt: string) => ({ name: "stuck", nodes: [{ id: "write", type: "agent", mcp: [], prompt }], edges: [] });
  await srv.api("PUT", "/api/workflows/stuck", { base_dir: chief.dir, definition: def(oldPrompt) });
  await srv.api("POST", "/api/runs", { workflow: "stuck" });
  // The prompt is fixed in the designer while the run waits (the workflow becomes version 2).
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("waiting gate");
  await srv.api("PUT", "/api/workflows/stuck", { definition: def(newPrompt) });
  await page.reload();

  await expect(tid(page, "gate-change-step")).toContainText("An answer goes into the step's current session");
  await tid(page, "gate-change-step").getByRole("button", { name: "Change this step instead" }).click();

  await expect(tid(page, "step-newer")).toContainText("version 2 has a different prompt");
  await tid(page, "step-use-newer").click();
  await expect(tid(page, "run-status")).toHaveText("paused");
  expect((await srv.api("GET", "/api/runs/1")).body.run.definition.nodes[0].prompt).toBe(newPrompt);
  await expect(page.locator('[data-reason="needs_input"]')).toHaveCount(0);

  await tid(page, "btn-resume").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  expect(chief.calls().map((c) => c.prompt.split(" ")[0])).toEqual(["WRITE-OLD", "WRITE-NEW"]);
});

test("E9.45-1 JSON on the run page is shown parsed by default, with a switch to the JSON text", async ({ chief, boot, page }) => {
  const result = {
    status: "ok",
    summary: "Line one of the summary.\nLine two, with a link: https://example.test/pr/12",
    count: 3,
    done: false,
    tasks: [{ id: "T1", title: "Review the PR", owner: { name: "Linh" } }, { id: "T2", title: "Reply to Keith" }],
  };
  chief.importWorkflow(`name: parsed\nnodes:\n  - { id: plan, type: agent, mcp: [], prompt: 'Plan ${fake({ output: result })}' }\n  - { id: ok, type: gate, kind: approve, value: "{{nodes.plan.output.tasks}}", message: Go? }\nedges: [plan -> ok]\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "parsed" });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("waiting gate");
  await showStep(page, "plan");
  await page.locator('[data-testid^="node-run-"][data-node-id="plan"]').click();
  const out = tid(page, "node-output");

  await expect(out).toHaveAttribute("data-view", "reading");
  await tid(page, "node-output-parsed").click();
  await expect(out).toHaveAttribute("data-view", "parsed");
  await expect(tid(page, "node-output-parsed")).toHaveAttribute("aria-pressed", "true");
  const summary = out.locator('[data-json-field="summary"] [data-json="text"]');
  await expect(summary).toHaveText("Line one of the summary.\nLine two, with a link: https://example.test/pr/12");
  expect(await out.innerText()).not.toContain("\\n");
  const link = summary.getByRole("link", { name: "https://example.test/pr/12" });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(out.locator('[data-json-field="count"] [data-json="number"]')).toHaveText("3");
  await expect(out.locator('[data-json-field="done"] [data-json="word"]')).toHaveText("false");
  const tasks = out.locator('[data-json-field="tasks"]');
  await expect(tasks.locator("summary").first()).toHaveText("2 items");
  await expect(tasks.locator('[data-json-tree="list"] > div > dt')).toHaveText(["1.", "2."]);
  await expect(tasks.locator('[data-json-field="owner"] [data-json-field="name"]')).toContainText("Linh");
  await tasks.locator("summary").first().click();
  await expect(tasks.locator('[data-json-tree="list"]')).toBeHidden();

  await tid(page, "node-output-copy").click();
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toMatchObject(result);

  await tid(page, "node-output-json").click();
  await expect(out).toHaveAttribute("data-view", "json");
  await expect(out).toContainText('"summary": "Line one of the summary.\\nLine two');
  await expect.poll(() => page.evaluate(() => (window as any).__chiefDraftWrites)).toBe(0);
  await page.reload();
  await showStep(page, "plan");
  await page.locator('[data-testid^="node-run-"][data-node-id="plan"]').click();
  await expect(tid(page, "node-output")).toHaveAttribute("data-view", "json");
  await tid(page, "node-output-parsed").click();

  await showStep(page, "ok");
  await page.locator('[data-testid^="node-run-"][data-node-id="ok"]').click();
  await expect(tid(page, "node-input")).toHaveAttribute("data-view", "parsed");
  await expect(tid(page, "node-input").locator('[data-json-field="message"] [data-json="text"]')).toHaveText("Go?");
});

test("E9.45-2 JSON cut off by the size limit is shown as text, without a Parsed view", async ({ chief, boot, page }) => {
  chief.run(["settings", "set", "output-size-limit", "400"]);
  chief.importWorkflow(`name: big\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A ${fake({ output: { blob: "word ".repeat(400) } })}' }\n  - { id: b, type: agent, mcp: [], prompt: 'B ${fake({ output: { ok: 1 } })}' }\nedges: [a -> b]\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "big" });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("completed");
  await showStepClosed(page, "b"); // the last step of a finished run opens with its details shown
  await page.locator('[data-testid^="node-run-"][data-node-id="b"]').click();
  await showInput(page); // the input is folded under the result
  await tid(page, "node-input-raw").click();
  await expect(tid(page, "node-input")).toContainText("truncated by Chief");
  await expect(tid(page, "node-input-parsed")).toHaveCount(0);
});

test("E9.46-1 the designer bar has the workflow dropdown, New workflow and Clone; New workflow slides in from the right", async ({ chief, boot, page }) => {
  const srv = await boot();
  for (const n of ["alpha", "beta"]) await srv.api("PUT", `/api/workflows/${n}`, { base_dir: chief.dir, definition: { name: n, nodes: [{ id: "a", type: "agent", mcp: [], prompt: "hi" }], edges: [] } });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");

  const bar = tid(page, "designer-bar");
  await expect(bar.locator("[data-testid]")).toHaveCount(5);
  for (const id of ["wf-actions", "btn-run", "btn-import", "btn-export", "btn-clone"]) await expect(bar.getByTestId(id)).toHaveCount(1);
  await expect(bar.getByTestId("wf-picker")).toHaveCount(0);
  await expect(tid(page, "app-header").getByTestId("wf-picker")).toHaveCount(1);
  await expect(tid(page, "app-header").getByTestId("btn-new")).toHaveCount(1);
  await expect(tid(page, "wf-picker")).toHaveText("Choose a workflow…");
  await tid(page, "wf-picker").click();
  await expect(tid(page, "wf-picker-option-alpha")).toBeVisible();
  await expect(tid(page, "wf-picker-option-beta")).toBeVisible();
  await page.keyboard.press("Escape");
  const [b, picker, nw, clone] = [(await bar.boundingBox())!, (await tid(page, "wf-picker").boundingBox())!, (await tid(page, "btn-new").boundingBox())!, (await tid(page, "btn-clone").boundingBox())!];
  expect(nw.x, "New workflow is next to the picker").toBeGreaterThan(picker.x);
  expect(nw.x - (picker.x + picker.width)).toBeLessThan(16);
  expect(b.x + b.width - (clone.x + clone.width)).toBeLessThan(24);
  await expect(tid(page, "btn-new")).toContainText("New workflow");
  await expect(tid(page, "btn-new").locator("svg")).toHaveCount(1);
  await expect(tid(page, "app-header").getByTestId("designer-bar")).toBeVisible();
  const [header, bell] = [(await tid(page, "app-header").boundingBox())!, (await tid(page, "gates-badge").boundingBox())!];
  expect(clone.x + clone.width).toBeLessThanOrEqual(bell.x);
  expect(Math.abs((picker.y + picker.height / 2) - (bell.y + bell.height / 2))).toBeLessThan(4);
  const strip = (await tid(page, "workflows-tabs").boundingBox())!;
  await expect(tid(page, "app-header").getByTestId("workflows-tabs")).toBeVisible();
  expect(strip.x + strip.width, "the tabs come before the workflow picker").toBeLessThanOrEqual(picker.x);
  expect(Math.abs((await tid(page, "palette").boundingBox())!.y - (header.y + header.height))).toBeLessThan(2);
  // The budget fields are not shown while budgets are hidden.
  await wfTab(page);
  for (const id of ["wf-name", "wf-base-dir", "wf-agent", "wf-inputs"]) await expect(tid(page, "wf-settings").getByTestId(id)).toBeVisible();
  for (const id of ["wf-warn", "wf-max"]) await expect(tid(page, "wf-settings").getByTestId(id)).toHaveCount(0);
  for (const id of ["btn-run", "btn-import", "btn-export"]) await expect(tid(page, "designer-bar").getByTestId(id)).toBeVisible();

  await tid(page, "btn-new").click();
  const panel = tid(page, "new-wf-panel");
  await expect(panel).toBeVisible();
  await expect.poll(async () => { const p = (await panel.boundingBox())!; return Math.round(p.x + p.width); }).toBe(1400);
  await expect(tid(page, "new-wf-backdrop")).toBeVisible();
  const create = tid(page, "new-wf-create");
  await expect(create).toBeDisabled();
  await tid(page, "new-wf-name").fill("Bad Name");
  await expect(tid(page, "new-wf-problem")).toContainText("lower-case letters");
  await tid(page, "new-wf-name").fill("alpha");
  await expect(tid(page, "new-wf-problem")).toContainText('"alpha" already exists');
  await expect(create).toBeDisabled();

  await tid(page, "new-wf-name").fill("weekly-report");
  await tid(page, "new-wf-agent").selectOption("claude-code");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__chiefDraftWrites)).toBe(0);
  await page.reload();
  await tid(page, "btn-new").click();
  await expect(tid(page, "new-wf-name")).toHaveValue("weekly-report");
  await expect(tid(page, "new-wf-agent")).toHaveValue("claude-code");
  await expect(tid(page, "new-wf-inputs")).toHaveCount(0);

  // Not saved until it has a step.
  await tid(page, "new-wf-base-dir").fill(chief.dir);
  await create.click();
  await expect(panel).toHaveCount(0);
  await wfTab(page);
  await expect(tid(page, "wf-name")).toHaveValue("weekly-report");
  await expect(tid(page, "wf-agent")).toHaveValue("claude-code");
  await expect(tid(page, "wf-picker")).toContainText("weekly-report (new, not saved yet)");
  await expect(tid(page, "designer-note")).toContainText('New workflow "weekly-report"');
  expect((await srv.api("GET", "/api/workflows")).body.map((w: any) => w.name)).toEqual(["alpha", "beta"]);
  await drop(page, "palette-agent", 300, 160);
  await tid(page, "node-prompt").fill("Write the weekly report.");
  await expect(tid(page, "wf-picker")).toHaveAttribute("data-value", "weekly-report");
  const saved = (await srv.api("GET", "/api/workflows/weekly-report")).body;
  expect(saved).toMatchObject({ base_dir: chief.dir, definition: { name: "weekly-report", agent: "claude-code" } });
  expect(saved.definition.inputs ?? {}).toEqual({});

  await tid(page, "btn-new").click();
  await tid(page, "new-wf-import").click();
  await expect(tid(page, "new-wf-panel")).toHaveCount(0);
  await expect(tid(page, "import-modal")).toBeVisible();

  // A narrow window has no top row with a bell: the bar is shown above the designer instead.
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(tid(page, "designer-bar")).toBeVisible();
  await expect(tid(page, "app-header")).toBeHidden();
  await expect(tid(page, "page-designer").getByTestId("designer-bar")).toBeVisible();
  await expect(tid(page, "btn-new")).toBeVisible();
});

test("E9.47-1 the notification center is a bell in the top right corner that lists what is waiting", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: g1\nnodes:\n  - { id: check, type: gate, kind: approve, value: go, message: Ship the release? }\n");
  chief.importWorkflow("name: g2\nnodes:\n  - { id: pick, type: gate, kind: input, message: Anything to add? }\n");
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "g1" });
  await srv.api("POST", "/api/runs", { workflow: "g2" });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(srv.url + "/#/settings");

  const bell = tid(page, "gates-badge");
  await expect(bell).toHaveAttribute("data-count", "2");
  await expect(bell).toHaveText("2 gates waiting");
  const [bb, header] = [(await bell.boundingBox())!, (await tid(page, "app-header").boundingBox())!];
  expect(bb.y).toBeLessThan(header.y + header.height);
  expect(1400 - (bb.x + bb.width)).toBeLessThan(24);
  await expect(tid(page, "sidenav").getByTestId("gates-badge")).toHaveCount(0);

  await bell.click();
  const list = tid(page, "notifications");
  await expect(list.locator('[data-testid^="notification-"]')).toHaveCount(2);
  await expect(list).toContainText("Run #1");
  await expect(list).toContainText("check");
  await expect(list).toContainText("Ship the release?");
  await expect(list).toContainText("Anything to add?");
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await bell.click();
  await page.mouse.click(700, 500);
  await expect(list).toHaveCount(0);

  await bell.click();
  await list.getByText("Anything to add?").click();
  await expect(tid(page, "run-title")).toContainText("Run #2");
  await expect(list).toHaveCount(0);
  // The run's panel lies over the bell: close it before using the bell again.
  await tid(page, "run-panel-close").click();

  // Answer every gate so nothing is waiting.
  for (const g of (await srv.api("GET", "/api/gates")).body) {
    // Checked, so a refused answer says why instead of leaving the bell at 2.
    const r = await srv.api("POST", `/api/gates/${g.id}/answer`, { answer: g.kind === "approve" ? { decision: "approve" } : { text: "no" } });
    expect(r.status, `answer to gate ${g.id}: ${JSON.stringify(r.body)}`).toBe(200);
  }
  // The server first, then the bell: a failure says which side kept the count (it stayed at 2 once, under load).
  await expect.poll(async () => (await srv.api("GET", "/api/gates")).body.length, { message: "the server still lists waiting gates" }).toBe(0);
  await expect(bell, "the server has none waiting; the bell did not catch up").toHaveAttribute("data-count", "0");
  await bell.click();
  await expect(tid(page, "notifications-empty")).toHaveText("Nothing is waiting for you.");

  await page.setViewportSize({ width: 375, height: 800 });
  await expect(tid(page, "app-header")).toBeHidden();
  await expect(tid(page, "gates-badge-bar")).toBeVisible();
});

test("E9.50-1 the building blocks share one tooltip, on the column's heading, that can be scanned", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  for (const kind of ["agent", "script", "gate", "map"]) await expect(tid(page, `help-block-${kind}`), `${kind} has its own "?"`).toHaveCount(0);
  const one = tid(page, "help-blocks");
  await expect(one).toBeVisible();
  await expect(async () => {
    if (!(await tid(page, "help-text-blocks").isVisible())) await one.click();
    await expect(tid(page, "help-text-blocks")).toContainText("Drag one onto the canvas", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });

  for (const part of ["Agent", "Check", "Gate", "For each", "Loop"]) await expect(tid(page, "help-text-blocks")).toContainText(part);
  await expect(tid(page, "help-text-blocks")).toContainText("Example");
  await expect(tid(page, "help-example-blocks")).toContainText("filter-owned.py");
  await page.keyboard.press("Escape");
  await expect(tid(page, "help-text-blocks")).toHaveCount(0);
  await one.dblclick();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await expect(tid(page, "canvas-empty")).toBeVisible();
});

test("E9.51-1 the designer's side panel has a Workflow tab and a Step tab that follows the selection", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: tabs\nnodes:\n  - { id: plan, type: agent, mcp: [], prompt: 'PLAN' }\n  - { id: act, type: agent, mcp: [], prompt: 'ACT' }\nedges: [plan -> act]\n");
  const srv = await boot();
  await page.goto(srv.url + "/#/designer/tabs");
  await expect(tid(page, "flow-node-plan")).toBeVisible();

  await expect(tid(page, "tab-workflow")).toHaveAttribute("aria-selected", "true");
  await expect(tid(page, "wf-name")).toHaveValue("tabs");
  await expect(tid(page, "node-panel")).toHaveCount(0);
  await expect(tid(page, "btn-run")).toBeVisible();

  await flowNode(page, "plan").click();
  await expect(tid(page, "tab-step")).toHaveAttribute("aria-selected", "true");
  await expect(tid(page, "tab-step")).toHaveText("Step: plan");
  await expect(tid(page, "node-prompt")).toHaveValue("PLAN");
  await expect(tid(page, "node-prompt")).toBeInViewport();
  await expect(tid(page, "wf-name")).toHaveCount(0);
  await expect(tid(page, "btn-run")).toBeVisible();
  // Both boxes in one `evaluate` (one layout): the validation card above the tabs arrives late and shifts a second read.
  const gap = await page.evaluate(() => {
    const box = (testid: string) => document.querySelector(`[data-testid="${testid}"]`)!.getBoundingClientRect();
    return box("node-id").top - box("panel-tabs").bottom;
  });
  expect(gap).toBeLessThan(120);

  await tid(page, "tab-workflow").click();
  await expect(tid(page, "wf-name")).toBeVisible();
  await expect(tid(page, "tab-step")).toHaveText("Step: plan");
  await tid(page, "tab-step").click();
  await expect(tid(page, "node-id")).toHaveValue("plan");
  await tid(page, "tab-workflow").click();
  await flowNode(page, "plan").click();
  await expect(tid(page, "node-id")).toHaveValue("plan");

  await flowNode(page, "act").click();
  await expect(tid(page, "tab-step")).toHaveText("Step: act");
  await page.locator(".react-flow__edge").first().dispatchEvent("click");
  await expect(tid(page, "tab-step")).toHaveText("Connection");
  await expect(tid(page, "edge-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await tid(page, "canvas").click({ position: { x: 20, y: 20 } });
  await expect(tid(page, "tab-workflow")).toHaveAttribute("aria-selected", "true");
  await expect(tid(page, "wf-name")).toBeVisible();
  await tid(page, "tab-step").click();
  await expect(tid(page, "panel-empty")).toContainText("Select a node to edit it");
});

test("E9.52-1 the workflow's inputs are fields with the values as JSON under them, and Run starts at once", async ({ chief, boot, page }) => {
  chief.importWorkflow(`
name: by-block
nodes:
  - { id: planner, type: agent, mcp: [], prompt: 'Plan {{inputs.planner.prlink}} ${fake({ output: { steps: 2 } })}' }
  - { id: runner, type: agent, mcp: [], prompt: 'Run in mode {{inputs.runner.mode}} ${fake({ output: { ok: true } })}' }
edges: [planner -> runner]
`);
  const srv = await boot();
  await page.goto(srv.url + "/#/designer/by-block");
  await expect(tid(page, "flow-node-planner")).toBeVisible();

  await wfTab(page);
  await expect(tid(page, "wf-input-fields")).toHaveCount(0);
  await tid(page, "wf-inputs-adopt").click();
  await expect(tid(page, "wf-input-field-0")).toBeVisible();
  await expect(tid(page, "wf-input-field-1")).toBeVisible();
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/by-block")).body.definition["input-fields"]?.map((f: any) => f.path)).toEqual(["planner.prlink", "runner.mode"]);

  await tid(page, "wf-field-value-0-input").fill("https://x/pull/1");
  await tid(page, "wf-field-value-1-input").fill("dry");
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/by-block")).body.definition.inputs).toEqual({ planner: { prlink: "https://x/pull/1" }, runner: { mode: "dry" } });

  await tid(page, "help-wf-inputs").click();
  await expect(tid(page, "help-text-wf-inputs")).toContainText("What a run of this workflow is asked for");
  await page.keyboard.press("Escape");

  await pressRun(page);
  await expect(tid(page, "run-status")).toHaveText("completed");
  await expect(tid(page, "start-run-panel")).toHaveCount(0);
  expect(chief.calls()[0].prompt).toContain("Plan https://x/pull/1");
  expect(chief.calls()[1].prompt).toContain("Run in mode dry");
});

test("E9.53-1 JSON is typed in a code editor: colours, line numbers, indenting keys, Format and the place of an error", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: editor\nnodes:\n  - { id: planner, type: agent, mcp: [], prompt: 'PLAN {{inputs.prlink}}' }\n");
  const srv = await boot();
  await page.goto(srv.url + "/#/designer/editor");
  await expect(tid(page, "flow-node-planner")).toBeVisible();
  await wfTab(page);
  const box = tid(page, "wf-inputs"), code = tid(page, "wf-inputs-code");

  await box.fill("");
  await box.click();
  await page.keyboard.type("{");
  await expect(box).toHaveValue("{}");
  await page.keyboard.press("Enter");
  await expect(box).toHaveValue("{\n  \n}");
  await page.keyboard.type('"planner": 1');
  await expect(box).toHaveValue('{\n  "planner": 1\n}');
  await expect(code).toHaveAttribute("data-valid", "true");
  await expect(code.locator('[data-json="key"]')).toHaveText('"planner"');
  await expect(code.locator('[data-json="number"]')).toHaveText("1");
  await expect(code).toContainText("3");
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/editor")).body.definition.inputs).toEqual({ planner: 1 });

  await box.fill('{\n  "planner": {,\n}');
  await expect(code).toHaveAttribute("data-valid", "false");
  await expect(tid(page, "wf-inputs-problem")).toContainText("line 2");
  expect((await srv.api("GET", "/api/workflows/editor")).body.definition.inputs).toEqual({ planner: 1 });

  await box.fill('{"planner":{"prlink":"x"},"runner":{}}');
  await tid(page, "wf-inputs-format").click();
  await expect(box).toHaveValue('{\n  "planner": {\n    "prlink": "x"\n  },\n  "runner": {}\n}');

  await flowNode(page, "planner").click();
  await expect(tid(page, "node-output-schema-code")).toBeVisible();
  await page.goto(srv.url + "/#/runs");
  await openInputSetPanel(page);
  await tid(page, "new-run-inputs-view-json").click();
  await expect(tid(page, "new-run-inputs-code")).toBeVisible();
});

test("E9.54-1 a gate's panel shows the output of its kind and how a later step reads it", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: gated\nnodes:\n  - { id: plan, type: agent, mcp: [], prompt: 'PLAN' }\n  - { id: decide, type: gate, kind: input, options: [approve, comment] }\nedges: [plan -> decide]\n");
  const srv = await boot();
  await page.goto(srv.url + "/#/designer/gated");
  await flowNode(page, "decide").click();
  const out = tid(page, "gate-output");
  await expect(out).toHaveAttribute("data-kind", "input");
  await expect(tid(page, "gate-output-shape")).toHaveText('{ "text": "…", "option": "…" }');
  await expect(tid(page, "gate-output-ref-option")).toHaveText("{{nodes.decide.output.option}}");
  await expect(tid(page, "gate-output-ref-text")).toHaveText("{{nodes.decide.output.text}}");
  await tid(page, "node-kind").selectOption("approve");
  await expect(tid(page, "gate-output-shape")).toContainText('"approved": true');
  await expect(out).toContainText("a rejection cancels the run");
  await tid(page, "node-kind").selectOption("select");
  await expect(tid(page, "gate-output-ref-selected")).toHaveText("{{nodes.decide.output.selected}}");
  await tid(page, "node-kind").selectOption("ask");
  await expect(out).toContainText("use one of the fixed forms");
  await tid(page, "help-gate-output").click();
  await expect(tid(page, "help-text-gate-output")).toContainText("fixed by the gate's kind");
});

test("E9.55-1 a tooltip near the bottom of the window opens upwards and stays fully on the page", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: low\nnodes:\n  - { id: plan, type: agent, mcp: [], prompt: 'PLAN' }\n");
  const srv = await boot();
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto(srv.url + "/#/designer/low");
  await flowNode(page, "plan").click();
  // The output schema's "?" is low in the panel: scroll it to the bottom edge of the window.
  const help = tid(page, "help-output-schema");
  await help.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await help.click();
  const tip = tid(page, "help-text-output-schema");
  await expect(tip).toContainText("{{nodes.<id>.output}}");
  const box = (await tip.boundingBox())!, at = (await help.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(520);
  expect(box.y + box.height).toBeLessThanOrEqual(at.y + 1);
  // A tooltip with room below opens below its "?" (Model is the first "?" in the step panel).
  await page.keyboard.press("Escape");
  // The bubble flips upwards only at an edge; the building blocks' "?" sits at the top of the palette.
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 900 });
  await tid(page, "help-blocks").click();
  const below = (await tid(page, "help-text-blocks").boundingBox())!, q = (await tid(page, "help-blocks").boundingBox())!;
  expect(below.y).toBeGreaterThanOrEqual(q.y + q.height);
  expect(below.y + below.height).toBeLessThanOrEqual(900);
});

test("E9.58-1 resuming a stopped run uses the prompt that was fixed in the designer since it started, and says so", async ({ chief, boot, page }) => {
  const wf = (second: string) => `name: fixme\nnodes:\n  - { id: first, type: agent, mcp: [], prompt: 'FIRST ${fake({ output: { ok: 1 } })}' }\n  - { id: second, type: agent, mcp: [], prompt: '${second}' }\nedges: [first -> second]\n`;
  chief.importWorkflow(wf(`BROKEN ${fake({ error: "boom" })}`));
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "fixme" });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("failed");
  await expect(tid(page, "run-outdated")).toHaveCount(0);

  // The page is not reloaded: it notices the new version by itself.
  chief.importWorkflow(wf(`FIXED ${fake({ output: { ok: 2 } })}`));
  const notice = tid(page, "run-outdated");
  await expect(notice).toContainText("second");
  await expect(notice).toContainText("Resume will use the new version");
  await tid(page, "run-keep-own").click();
  await expect(notice).toContainText("as it was when this run started");
  await tid(page, "run-keep-own").click();
  await expect(notice).toContainText("Resume will use the new version");
  await tid(page, "btn-resume").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  const prompts = chief.calls().map((c) => c.prompt);
  expect(prompts.filter((p) => p.includes("FIRST"))).toHaveLength(1);
  expect(prompts.at(-1)).toContain("FIXED");
});

test("E9.59-1 on a laptop-sized window the designer gives the canvas the room: icon sidebar, block rail, panel on demand", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: roomy\nnodes:\n  - { id: plan, type: agent, mcp: [], prompt: 'PLAN' }\n  - { id: act, type: agent, mcp: [], prompt: 'ACT' }\nedges: [plan -> act]\n");
  const srv = await boot({ compact: true });
  const width = async (id: string) => Math.round((await tid(page, id).boundingBox())!.width);

  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto(srv.url + "/#/designer/roomy");
  await expect(tid(page, "flow-node-plan")).toBeVisible();
  await expect(tid(page, "sidenav")).toHaveAttribute("data-collapsed", "true");
  await expect(tid(page, "palette")).toHaveAttribute("data-full", "true");
  await expect(tid(page, "wf-name")).toBeVisible();
  const wideCanvas = await width("canvas");

  await page.setViewportSize({ width: 1512, height: 860 });
  await expect(tid(page, "sidenav")).toHaveAttribute("data-collapsed", "true");
  await expect(tid(page, "palette")).toHaveAttribute("data-full", "false");
  await expect(tid(page, "side-panel")).toBeHidden();
  await expect.poll(() => width("canvas")).toBeGreaterThan(1250);
  expect(await width("canvas")).toBeGreaterThan(wideCanvas);
  for (const id of ["btn-run", "btn-import", "btn-export", "btn-clone"]) await expect(tid(page, "designer-bar").getByTestId(id)).toBeVisible();
  await expect(tid(page, "btn-new")).toBeVisible();
  await expect(tid(page, "designer-status")).toContainText("Saved");
  for (const id of ["palette-agent", "palette-check", "palette-gate", "palette-map"]) await expect(tid(page, id)).toBeVisible();
  await expect(tid(page, "palette-servers-count")).not.toHaveText("…");

  await flowNode(page, "plan").click();
  await expect(tid(page, "node-prompt")).toHaveValue("PLAN");
  await page.locator(".react-flow__pane").click({ position: { x: 30, y: 30 } });
  await expect(tid(page, "side-panel")).toBeHidden();
  await tid(page, "panel-toggle").click();
  await expect(tid(page, "wf-name")).toHaveValue("roomy");
  await refresh(page);
  await expect(tid(page, "wf-name")).toHaveValue("roomy");
  await tid(page, "panel-toggle").click();
  await expect(tid(page, "side-panel")).toBeHidden();
  await tid(page, "palette-servers").click();
  await expect(tid(page, "palette-mcp-list")).toBeVisible();
  await tid(page, "palette-toggle").click();
  await expect(tid(page, "palette-mcp-list")).toBeHidden();
  await flowNode(page, "act").click();
  await tid(page, "node-prompt").fill("");
  await page.locator(".react-flow__pane").click({ position: { x: 30, y: 30 } });
  await expect(tid(page, "validation-errors")).toBeVisible();
  await expect(tid(page, "designer-status")).toContainText("Not runnable yet");
  await tid(page, "workflows-tab-runs").click();
  await expect(tid(page, "sidenav")).toHaveAttribute("data-collapsed", "true");
});

test("E9.60-1 a run opens in a panel over the run list, with its own address, keys and a full page", async ({ chief, boot, page }) => {
  chief.importWorkflow(`name: one\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A ${fake({ output: { n: 1 } })}' }\n`);
  const srv = await boot();
  for (let i = 0; i < 3; i++) await srv.api("POST", "/api/runs", { workflow: "one" });
  await gotoRuns(page, srv.url);
  await expect(tid(page, "run-row-3")).toBeVisible();
  await expect(tid(page, "run-panel")).toHaveCount(0);
  const tableWidth = Math.round((await tid(page, "runs-table").boundingBox())!.width);

  await tid(page, "run-row-2").click();
  await expect(page).toHaveURL(/#\/runs\/2$/);
  const panel = tid(page, "run-panel");
  await expect(panel.getByTestId("run-title")).toContainText("Run #2");
  await expect(panel.getByTestId("run-status")).toHaveText("completed");
  await expect(tid(page, "run-row-2")).toHaveAttribute("data-open", "true");
  await expect(tid(page, "run-row-3")).toBeVisible();
  await expect(tid(page, "run-row-1")).toBeVisible();
  await expect(panel.getByTestId("run-title")).toBeInViewport();
  const box = (await panel.boundingBox())!, win = page.viewportSize()!;
  expect(box.width / win.width).toBeGreaterThan(0.55);
  expect(box.x + box.width).toBeGreaterThanOrEqual(win.width - 1);
  await expect(panel.getByTestId("run-diagram")).toBeVisible();
  await expect(panel.getByTestId("timeline")).toBeVisible();

  // The panel does not take columns away from the list beside it.
  const columns = await tid(page, "runs-table").locator("thead th").count();
  expect(columns, "the header is all there").toBeGreaterThanOrEqual(6);
  expect(Math.round((await tid(page, "runs-table").boundingBox())!.width)).toBe(tableWidth);
  await expect(tid(page, "run-panel-backdrop")).toHaveCount(0);
  expect((await panel.boundingBox())!.y).toBe(0);
  expect((await panel.boundingBox())!.height).toBeGreaterThanOrEqual(win.height - 1);
  await expect(panel).toHaveClass(/slide-in-right/);
  await tid(page, "run-row-3").click({ position: { x: 70, y: 12 } });
  await expect(panel.getByTestId("run-title")).toContainText("Run #3");
  await tid(page, "run-row-2").click({ position: { x: 70, y: 12 } });
  await expect(panel.getByTestId("run-title")).toContainText("Run #2");
  await tid(page, "run-panel-prev").click();
  await expect(panel.getByTestId("run-title")).toContainText("Run #3");
  await page.keyboard.press("ArrowDown");
  await expect(page).toHaveURL(/#\/runs\/2$/);
  await tid(page, "run-panel-next").click();
  await expect(panel.getByTestId("run-title")).toContainText("Run #1");
  await expect(tid(page, "run-panel-next")).toBeDisabled();
  await tid(page, "run-panel-prev").click();
  await expect(page).toHaveURL(/#\/runs\/2$/);
  await page.reload();
  await expect(tid(page, "run-panel").getByTestId("run-title")).toContainText("Run #2");
  await expect(tid(page, "run-row-2")).toHaveAttribute("data-open", "true");

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/#\/runs(\?tab=runs)?$/);
  await expect(tid(page, "run-panel")).toHaveCount(0);
  await tid(page, "run-row-1").click();
  const closeLook = await tid(page, "run-panel-close").evaluate((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { border: cs.borderWidth, bg: cs.backgroundColor, shadow: cs.boxShadow, w: Math.round(r.width), h: Math.round(r.height), glyph: !!el.querySelector("svg"), text: (el.textContent ?? "").trim() };
  });
  expect(closeLook.border).toBe("0px");
  expect(closeLook.bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  expect(closeLook.shadow).toBe("none");
  expect(closeLook.glyph, "drawn, not a ✕ character").toBe(true);
  expect(closeLook.text).toBe("");
  expect(closeLook.w).toBeGreaterThanOrEqual(32);
  expect(closeLook.h).toBeGreaterThanOrEqual(32);

  const strip = await page.evaluate(() => ["run-panel-prev", "run-panel-next", "run-panel-full"].map((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)!;
    const cs = getComputedStyle(el);
    return { id, border: cs.borderTopWidth, bg: cs.backgroundColor, shadow: cs.boxShadow, glyph: !!el.querySelector("svg"), text: (el.textContent ?? "").trim() };
  }));
  for (const c of strip) {
    expect(c.border, `${c.id} has no border`).toBe("0px");
    expect(c.bg, `${c.id} has no fill`).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(c.shadow, `${c.id} has no shadow`).toBe("none");
  }
  const [prev, next, full] = strip;
  expect(prev.glyph && prev.text === "", "prev is a drawn arrow").toBe(true);
  expect(next.glyph && next.text === "", "next is a drawn arrow").toBe(true);
  expect(full.glyph, "full page is a word, not a glyph").toBe(false);
  expect(full.text).toBe("Open full page");

  await page.evaluate(() => {
    (window as any).__slidOut = false;
    new MutationObserver(() => { if (document.querySelector('[data-testid="run-panel"].slide-out-right')) (window as any).__slidOut = true; }).observe(document.body, { subtree: true, attributes: true, childList: true });
  });
  await tid(page, "run-panel-close").click();
  await expect(tid(page, "run-panel")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__slidOut)).toBe(true);

  await tid(page, "run-row-1").click();
  await tid(page, "run-panel-full").click();
  await expect(page).toHaveURL(/#\/runs\/1\/full$/);
  await expect(tid(page, "run-panel")).toHaveCount(0);
  await expect(tid(page, "runs-table")).toHaveCount(0);
  await expect(tid(page, "run-title")).toContainText("Run #1");
  await page.getByRole("link", { name: "← All runs" }).click();
  await expect(tid(page, "runs-table")).toBeVisible();
  await page.setViewportSize({ width: 800, height: 900 });
  await tid(page, "run-row-3").click();
  await expect(tid(page, "run-title")).toContainText("Run #3");
  await expect(tid(page, "run-panel")).toHaveCount(0);
  await expect(tid(page, "runs-table")).toHaveCount(0);
});

test("E9.61-3 Run again on a run starts a new run with the same inputs and opens it", async ({ chief, boot, page }) => {
  chief.importWorkflow(`name: once\ninputs: { who: team }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'hello {{inputs.who}} ${fake({ output: { ok: true } })}' }\n`);
  const srv = await boot();
  await srv.api("POST", "/api/runs", { workflow: "once", inputs: { who: "everyone" } });
  await page.goto(srv.url + "/#/runs/1");
  await expect(tid(page, "run-status")).toHaveText("completed");
  await tid(page, "btn-rerun").click();
  await expect(page).toHaveURL(/#\/runs\/2$/);
  await expect(tid(page, "run-title")).toContainText("Run #2");
  await expect(tid(page, "run-status")).toHaveText("completed");
  await expect(tid(page, "run-inputs-json")).toContainText('"who": "everyone"');
  await expect(tid(page, "run-row-1")).toHaveCount(1);
  await expect(tid(page, "run-row-2")).toHaveAttribute("data-open", "true");
  expect(chief.calls()[1].prompt).toContain("hello everyone");
});

test("E9.70-1 the collapsed panel says it is a panel, and each CLI's server group folds", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: afford\nnodes:\n  - { id: only, type: agent, mcp: [], prompt: 'ONLY' }\n");
  const srv = await boot({ compact: true });
  try {
    // Narrow enough that the panel starts collapsed.
    await page.setViewportSize({ width: 1512, height: 860 });
    await page.goto(srv.url + "/#/designer/afford");
    await expect(tid(page, "flow-node-only")).toBeVisible();
    await expect(tid(page, "side-panel")).toBeHidden();

    const strip = tid(page, "side-panel-closed");
    await expect(strip).toBeVisible();
    await expect(strip).toContainText("Panel");
    const toggle = strip.getByTestId("panel-toggle");
    await expect(toggle).toHaveAttribute("title", /Show the panel/);
    const look = await toggle.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { w: el.getBoundingClientRect().width, border: parseFloat(cs.borderTopWidth), bg: cs.backgroundColor, stripBg: getComputedStyle(el.parentElement!).backgroundColor };
    });
    expect(look.border, "a border, so it reads as a tab and not as the window's edge").toBeGreaterThan(0);
    expect(look.bg, "a surface of its own, not the strip's").not.toBe(look.stripBg);
    expect(look.w, "wide enough to hold a chevron and a word").toBeGreaterThan(20);
    await expect(toggle.locator("svg, .caret"), "the chevron is drawn, not a text glyph").toHaveCount(1);
    const restingBg = await toggle.evaluate((el) => getComputedStyle(el).backgroundColor);
    await toggle.hover();
    await expect.poll(() => toggle.evaluate((el) => getComputedStyle(el).backgroundColor), "hover answers").not.toBe(restingBg);
    await page.mouse.move(5, 300);
    await toggle.click();
    await expect(tid(page, "side-panel")).toBeVisible();
    const chevron = tid(page, "side-panel").getByTestId("panel-toggle");
    const chrome = await chevron.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { border: cs.borderTopWidth, bg: cs.backgroundColor, shadow: cs.boxShadow };
    });
    expect(chrome.border, "a glyph, not a bordered button").toBe("0px");
    expect(chrome.bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(chrome.shadow).toBe("none");
    await expect(chevron.locator("svg"), "the chevron is drawn, not a text glyph").toHaveCount(1);
    await expect(chevron).toHaveText("");
    const chevronBox = await chevron.evaluate((el) => ({ w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height), svg: Math.round(el.querySelector("svg")!.getBoundingClientRect().width) }));
    expect(chevronBox.h, `the panel's handle is ${chevronBox.h} px tall`).toBeGreaterThanOrEqual(32);
    expect(chevronBox.w).toBeGreaterThanOrEqual(32);
    expect(chevronBox.svg).toBeGreaterThanOrEqual(16);
    await chevron.click();
    await expect(tid(page, "side-panel")).toBeHidden();

    // In this layout the server list is behind the rail's count, which must fit inside its own box.
    const servers = tid(page, "palette-servers");
    const railFit = await servers.evaluate((el) => ({ scrollW: el.scrollWidth, clientW: el.clientWidth, w: el.getBoundingClientRect().width }));
    expect(railFit.scrollW, `"${await servers.innerText()}" overflows its ${Math.round(railFit.w)} px box`).toBeLessThanOrEqual(railFit.clientW + 1);
    await expect(tid(page, "palette-servers-count")).toHaveText(/^\d+$/);
    const paletteToggle = await tid(page, "palette-toggle").evaluate((el) => {
      const cs = getComputedStyle(el);
      return { border: cs.borderTopWidth, bg: cs.backgroundColor, svg: !!el.querySelector("svg"), text: el.textContent ?? "" };
    });
    expect(paletteToggle.border).toBe("0px");
    expect(paletteToggle.bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(paletteToggle.svg, "the column's chevron is drawn too").toBe(true);
    expect(paletteToggle.text).toBe("");
    await servers.click();
    await expect(tid(page, "palette-mcp-list")).toBeVisible();
    const group = tid(page, "palette-mcp-group-claude-code");
    await expect(group).toHaveAttribute("open", "");
    const rows = group.locator("[data-status]");
    const before = await rows.count();
    expect(before).toBeGreaterThan(0);
    // The fold must survive a re-render (the list refreshes as the CLIs are looked for).
    const caret = group.locator(":scope > summary .caret");
    const turned = (el: Element) => /matrix\(0,\s*1,\s*-1,\s*0/.test(getComputedStyle(el).transform);
    await expect.poll(() => caret.evaluate(turned)).toBe(true);
    await group.locator(":scope > summary").click();
    await expect(group).not.toHaveAttribute("open", "");
    await expect.poll(() => caret.evaluate(turned)).toBe(false);
    expect(await rows.count()).toBe(before); // still in the DOM, just folded: no re-fetch, no lost rows
    await expect(group.locator(":scope > summary")).toContainText("Claude Code");
    await expect(group.locator(":scope > summary")).toContainText(/connected|set up/);
    // Still shut after the page has done other work (a settings poll, a re-render).
    await page.waitForTimeout(1200);
    await expect(group).not.toHaveAttribute("open", "");
    await group.locator(":scope > summary").click();
    await expect(group).toHaveAttribute("open", "");
    await expect.poll(() => caret.evaluate(turned)).toBe(true);
  } finally {
    await srv.stop();
  }
});

test("E15.40-1 a settings field with its own hint carries no tooltip, and one without keeps it", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/settings");
  await expect(page.getByTestId("settings-card")).toBeVisible();

  for (const id of ["setting-default-adapter", "setting-output-size-limit"]) {
    await expect(page.getByTestId(`help-${id}`), `${id} has no "?"`).toHaveCount(0);
  }
  await expect(page.locator("label", { has: page.getByTestId("setting-default-adapter") })).toContainText("when it does not choose one");
  await expect(page.locator("label", { has: page.getByTestId("setting-output-size-limit") })).toContainText("truncated in prompts");

  await showSettings(page, "appearance");
  await expect(page.getByTestId("help-setting-font-size")).toHaveCount(0);
  await expect(page.locator("label", { has: page.getByTestId("setting-font-size") })).toContainText("Applies to the whole app");
  await showSettings(page, "general");
  await expect(page.getByTestId("help-setting-workspace-dir")).toBeVisible();
});

test("E15.41-1 the designer's affordances say what they are: a caret that turns, one block tooltip, no name tooltip, a visible New workflow, four aligned fields", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: afford\nnodes:\n  - { id: only, type: agent, mcp: [], prompt: 'ONLY' }\n");
  const srv = await boot();
  try {
    await page.setViewportSize({ width: 1512, height: 900 });
    await page.goto(srv.url + "/#/designer/afford");
    await expect(tid(page, "flow-node-only")).toBeVisible();

    // 1. One "?" for the four blocks, on the column's heading.
    await expect(tid(page, "help-blocks")).toBeVisible();
    for (const kind of ["agent", "script", "gate", "map"]) await expect(tid(page, `help-block-${kind}`)).toHaveCount(0);

    // 2. The server group's caret; in the compact layout the list is behind the rail's count.
    if (await tid(page, "palette-servers").isVisible()) await tid(page, "palette-servers").click();
    const group = tid(page, "palette-mcp-group-claude-code");
    await expect(group).toBeVisible();
    const caret = group.locator(":scope > summary .caret");
    await expect(caret).toHaveCount(1);
    const turned = (el: Element) => /matrix\(0,\s*1,\s*-1,\s*0/.test(getComputedStyle(el).transform);
    await expect.poll(() => caret.evaluate(turned)).toBe(true);
    await group.locator(":scope > summary").click();
    await expect(group).not.toHaveAttribute("open", "");
    await expect.poll(() => caret.evaluate(turned)).toBe(false);

    // 3. No "?" on the workflow's name.
    await expect(tid(page, "help-wf-name")).toHaveCount(0);
    await expect(tid(page, "wf-name")).toHaveAttribute("placeholder", "daily-triage");
    await expect(page.locator("label", { has: tid(page, "wf-name") })).toContainText("Lower-case letters, digits and dashes");

    // 4. New workflow beside the picker.
    const picker = (await tid(page, "wf-picker").boundingBox())!;
    const nw = (await tid(page, "btn-new").boundingBox())!;
    expect(nw.x, "New workflow sits with the picker").toBeGreaterThan(picker.x);
    expect(nw.x - (picker.x + picker.width), "New workflow is next to the picker").toBeLessThan(16);
    await expect(tid(page, "btn-new").locator("svg")).toHaveCount(1);

    // 5. The step's four fields line up.
    await tid(page, "flow-node-only").click();
    for (const label of ["Context", "Agent CLI", "Model", "Tools"]) {
      await expect(tid(page, "side-panel").locator("label", { hasText: new RegExp(`^${label}`) }).first(), label).toBeVisible();
    }
    const heights = await tid(page, "side-panel").locator("select").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    expect(new Set(heights).size, "the selects share one height").toBe(1);
  } finally {
    await srv.stop();
  }
});

test("E15.42-1 the Refine button carries the AI mark, and the step's Id explains itself under the field", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: marks\nnodes:\n  - { id: write-it, type: agent, mcp: [], prompt: 'WRITE' }\n");
  const srv = await boot();
  try {
    await page.goto(srv.url + "/#/designer/marks");
    await expect(tid(page, "flow-node-write-it")).toBeVisible();
    await tid(page, "flow-node-write-it").click();
    await expect(tid(page, "side-panel")).toBeVisible();

    const refine = tid(page, "node-prompt-refine");
    await expect(refine).toBeVisible();
    await expect(refine.locator("svg")).toHaveCount(1);
    await expect(refine).toContainText("Refine with");
    // The validation result arrives after the panel and pushes it down (97 px on CI, between two separate reads), so
    // it is waited for, and the icon and the button are measured in one frame.
    await expect(tid(page, "validation")).toBeVisible();
    const { icon, whole } = await refine.evaluate((el) => ({ icon: el.querySelector("svg")!.getBoundingClientRect().toJSON(), whole: el.getBoundingClientRect().toJSON() }));
    expect(whole.height, "one line tall").toBeLessThan(34);
    const iconMid = icon.y + icon.height / 2, buttonMid = whole.y + whole.height / 2;
    expect(Math.abs(iconMid - buttonMid), "the icon is on the text's line").toBeLessThan(1.5);
    await expect(refine).toHaveAttribute("title", /rewrite this text/);

    await expect(tid(page, "help-node-id")).toHaveCount(0);
    const hint = tid(page, "node-id").locator("xpath=../span[contains(@class,'text-slate-500')]");
    await expect(hint).toContainText("Lower-case letters, digits and dashes");
    await expect(hint).toContainText("{{nodes.write-it.output}}");
    await expect(hint).toContainText("{{nodes.write-it.output.<field>}}");
  } finally {
    await srv.stop();
  }
});

// Asserted on the properties, not a measured gutter: headless Chromium on macOS draws overlay scrollbars.
test("E15.43-1 every scrolling box asks for a thin, translucent scrollbar that is visible in both themes", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: sb\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A' }\n");
  const srv = await boot();
  try {
    await page.goto(srv.url + "/#/designer/sb");
    await expect(tid(page, "flow-node-a")).toBeVisible();
    const bar = (id: string) => tid(page, id).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { width: cs.scrollbarWidth, color: cs.scrollbarColor };
    });
    const light = await bar("palette");
    expect(light.width, "thin, not the platform's 15 px").toBe("thin");
    // A colour, and a transparent track: `rgb(…) rgba(0, 0, 0, 0)`.
    expect(light.color).toMatch(/^(color\(srgb .*\)|rgba?\(.*\))\s+(rgba\(0, 0, 0, 0\)|transparent)$/);
    expect((await bar("canvas")).width).toBe("thin");

    await srv.api("PUT", "/api/settings", { theme: "dark" });
    await page.reload();
    await expect(tid(page, "palette")).toBeVisible();
    const dark = await bar("palette");
    expect(dark.width).toBe("thin");
    expect(dark.color).not.toBe(light.color);
    expect(dark.color).toMatch(/^(color\(srgb .*\)|rgba?\(.*\))\s+(rgba\(0, 0, 0, 0\)|transparent)$/);
  } finally {
    await srv.stop();
  }
});

test("E15.44-1 one labelled button brings a workflow that was panned off screen back into view", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: far\nnodes:\n  - { id: near, type: agent, mcp: [], prompt: 'A' }\n  - { id: other, type: agent, mcp: [], prompt: 'B' }\nedges: [near -> other]\n");
  const srv = await boot();
  try {
    await page.setViewportSize({ width: 1400, height: 860 });
    await page.goto(srv.url + "/#/designer/far");
    const node = tid(page, "flow-node-near");
    await expect(node).toBeVisible();

    const fit = tid(page, "canvas-fit");
    await expect(fit).toBeVisible();
    await expect(fit).toHaveAttribute("title", "Fit the whole workflow in the canvas");
    await expect(fit).toHaveAttribute("aria-label", "Fit the whole workflow in the canvas");
    await expect(page.locator(".react-flow__controls-fitview")).toHaveCount(0);

    const canvas = (await tid(page, "canvas").boundingBox())!;
    // From the top-right: the bottom-left holds the zoom controls, and a drag that starts on a node moves the node.
    const from = { x: canvas.x + canvas.width - 60, y: canvas.y + 40 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 1800, from.y - 1200, { steps: 20 });
    await page.mouse.up();
    const away = async () => {
      const box = await node.boundingBox();
      return !box || box.x + box.width < canvas.x || box.y + box.height < canvas.y || box.x > canvas.x + canvas.width || box.y > canvas.y + canvas.height;
    };
    await expect.poll(away, { timeout: 5000 }).toBe(true);

    await fit.click();
    await expect.poll(async () => {
      const box = await node.boundingBox();
      return !!box && box.x >= canvas.x && box.y >= canvas.y && box.x + box.width <= canvas.x + canvas.width + 1 && box.y + box.height <= canvas.y + canvas.height + 1;
    }, { timeout: 5000 }).toBe(true);
  } finally {
    await srv.stop();
  }
});

test("E15.75-1 chief bot's header has no \"?\", because the panel is the explanation", async ({ boot, page }) => {
  const srv = await boot();
  try {
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto(srv.url + "/#/designer");
    await openBot(page);
    const panel = page.getByTestId("assistant-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("help-assistant"), "no \"?\" in the panel's header").toHaveCount(0);
    await expect(panel.getByTestId("help-text-assistant")).toHaveCount(0);
    await expect(page.getByTestId("assistant-history")).toBeVisible();
  } finally {
    await srv.stop();
  }
});

test("E15.46-1 an AsyncButton with an icon and a label keeps them on one line, and still hides them while busy", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: btn\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'WRITE' }\n");
  const srv = await boot();
  try {
    await page.goto(srv.url + "/#/designer/btn");
    await expect(tid(page, "flow-node-a")).toBeVisible();

    await tid(page, "flow-node-a").click();
    const refine = tid(page, "node-prompt-refine");
    await expect(refine).toBeVisible();
    await refine.scrollIntoViewIfNeeded();
    const whole = (await refine.boundingBox())!;
    expect(whole.height, "one line tall, not two").toBeLessThan(34);
    // Polled: the panel slides in, so a measurement taken mid-animation carries its travel.
    await expect.poll(async () => {
      const icon = (await refine.locator("svg").boundingBox())!;
      const now = (await refine.boundingBox())!;
      return Math.abs((icon.y + icon.height / 2) - (now.y + now.height / 2));
    }, { message: "the icon is centred on the button's one line", timeout: 8000 }).toBeLessThan(1.5);

    expect(await refine.locator("span").first().evaluate((el) => getComputedStyle(el).display)).toBe("contents");

    await page.route("**/api/prompts/refine", async (route) => {
      await new Promise((r) => setTimeout(r, 1200));
      await route.continue();
    });
    const before = whole.height;
    await refine.click();
    await expect(refine).toHaveAttribute("aria-busy", "true");
    expect(await refine.locator("span").first().evaluate((el) => getComputedStyle(el).visibility), "contents hidden").toBe("hidden");
    await expect(refine.getByTestId("spinner"), "a spinner stands in for the hidden contents").toBeVisible();
    expect((await refine.boundingBox())!.height, "the button does not jump while busy").toBeCloseTo(before, 0);
  } finally {
    await srv.stop();
  }
});

test("E15.47-1 a tooltip is scanned, not read: short lines, rendered as lines", async ({ boot, page }) => {
  const srv = await boot();
  await page.goto(srv.url + "/#/designer");
  await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
  const shape = async (id: string) => {
    if (!(await tid(page, `help-text-${id}`).isVisible())) await tid(page, `help-${id}`).click();
    const out = await tid(page, `help-text-${id}`).evaluate((el) => {
      const text = el.querySelector("span")!;
      return {
        raw: text.textContent!,
        whiteSpace: getComputedStyle(text).whiteSpace,
        lines: text.textContent!.split("\n"),
        scrolls: el.scrollHeight > el.clientHeight + 1,
      };
    });
    await page.keyboard.press("Escape");
    return out;
  };
  const scannable = (id: string, got: { raw: string; whiteSpace: string; lines: string[]; scrolls: boolean }) => {
    expect(got.whiteSpace, `${id}: the line breaks are rendered, not collapsed`).toBe("pre-line");
    expect(got.lines.length, `${id}: at most six lines`).toBeLessThanOrEqual(6);
    expect(got.raw.length, `${id}: under 420 characters in a 320 px bubble`).toBeLessThan(420);
    for (const line of got.lines) expect(line.length, `${id}: "${line}" is short enough to read`).toBeLessThan(120);
    expect(got.scrolls, `${id}: the whole tooltip fits, nothing to scroll`).toBe(false);
    for (const line of got.lines) expect(line, `${id}: no semicolon-chained sentence`).not.toMatch(/;\s/);
  };

  scannable("blocks", await shape("blocks"));
  const blocks = await shape("blocks");
  for (const part of ["Agent —", "Check —", "Gate —", "For each —", "Loop —"]) expect(blocks.lines.join("\n")).toContain(part);

  await tid(page, "palette-agent").dragTo(tid(page, "canvas"));
  for (const id of ["context", "output-schema"]) {
    await tid(page, `help-${id}`).evaluate((el) => el.scrollIntoView({ block: "center" }));
    scannable(id, await shape(id));
  }
});

test("E15.49-1 a workflow that asks for nothing still starts, and every action is above the fields", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: takes-inputs\ninputs: { who: nobody }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'hello {{inputs.who}}' }\n");
  chief.importWorkflow("name: takes-none\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'PLAIN' }\n");
  const srv = await boot();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(srv.url + "/#/runs?tab=input-data");

  await expect(tid(page, "new-run-new")).toBeVisible();
  await tid(page, "new-run-new").click();
  // A new form's one action is Save data set (15.125); it sits in the panel's foot, after the fields (18.6).
  const save = (await tid(page, "input-set-save").boundingBox())!;
  const firstField = (await tid(page, "input-set-name").boundingBox())!;
  expect(save.y, "the action is in the panel, after the fields").toBeGreaterThan(firstField.y);

  await tid(page, "input-set-workflow").selectOption("takes-none");
  await expect(tid(page, "new-run-inputs-no-fields")).toContainText("asks for no fields");
  await expect(tid(page, "new-run-inputs-form")).toHaveAttribute("data-fields", "0");
  await saveAndStartInputSet(page);
  await expect(tid(page, "run-status")).toHaveText("completed", { timeout: 30_000 });

  await page.goto(srv.url + "/#/runs");
  await tid(page, "runs-tab-input-sets").click();
  await tid(page, "new-run-new").click();
  await tid(page, "input-set-workflow").selectOption("takes-inputs");
  await expect(tid(page, "new-run-inputs-who-input"), "a new set starts empty (15.125)").toHaveValue("");
  await tid(page, "new-run-inputs-who-input").fill("nobody");
  await tid(page, "input-set-save").click();
  await expect(tid(page, "input-set-start")).toBeEnabled();

  await page.setViewportSize({ width: 375, height: 800 });
  await tid(page, "input-set-start").scrollIntoViewIfNeeded();
  await expect(tid(page, "input-set-start")).toBeInViewport();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page does not scroll sideways at 375 px").toBeLessThanOrEqual(0);
});

test("E15.116-1 the inputs are asked as fields from the workflow's shape, and follow the workflow", async ({ chief, page }) => {
  chief.importWorkflow("name: nested\ninputs:\n  collect-evidence:\n    colleague_name: ''\n    relationship: peer\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'about {{inputs.collect-evidence.colleague_name}} as {{inputs.collect-evidence.relationship}}' }\n");
  chief.importWorkflow("name: plain\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n");
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${srv.url}/#/runs`);
    await openInputSetPanel(page);
    await tid(page, "input-set-workflow").selectOption("nested");
    const open = tid(page, "new-run-inputs-field-collect-evidence.colleague_name");
    await expect(open).toBeVisible();
    await expect(tid(page, "new-run-inputs-section-collect-evidence")).toBeVisible();
    // A new set starts empty (15.125); the workflow's own value is named once it is typed (18.6).
    await expect(tid(page, "new-run-inputs-collect-evidence.relationship-input")).toHaveValue("");
    await tid(page, "new-run-inputs-collect-evidence.relationship-input").fill("peer");
    await expect(tid(page, "new-run-inputs-from-workflow-collect-evidence.relationship")).toBeVisible();

    await tid(page, "new-run-inputs-view-json").click();
    const box = tid(page, "new-run-inputs");
    expect(JSON.parse(await box.inputValue())).toEqual({ "collect-evidence": { relationship: "peer" } });
    await box.fill(JSON.stringify({ "collect-evidence": { colleague_name: "Dana", relationship: "peer" } }, null, 2));
    await tid(page, "new-run-inputs-view-form").click();
    await expect(tid(page, "new-run-inputs-collect-evidence.colleague_name-input")).toHaveValue("Dana");
    await expect(open).toBeVisible();
    await saveAndStartInputSet(page);
    await expect(tid(page, "run-status")).toHaveText("completed", { timeout: 30_000 });
    expect(chief.calls()[0].prompt).toContain("about Dana");

    await page.goto(`${srv.url}/#/runs`);
    // Starting a run switched the page to its Runs tab.
    await tid(page, "runs-tab-input-sets").click();
    await expect(tid(page, "input-set-row-1")).toBeVisible();
    await openInputSetPanel(page);
    await tid(page, "input-set-workflow").selectOption("nested");
    await expect(tid(page, "new-run-inputs-collect-evidence.colleague_name-input")).toHaveValue("");
    await expect(tid(page, "new-run-inputs-collect-evidence.relationship-input"), "a new set starts empty again").toHaveValue("");

    await tid(page, "input-set-workflow").selectOption("plain");
    await expect(tid(page, "new-run-inputs-form")).toHaveAttribute("data-fields", "0");
    await tid(page, "input-set-workflow").selectOption("nested");
    await expect(tid(page, "new-run-inputs-collect-evidence.relationship-input")).toHaveValue("");

    await tid(page, "new-run-inputs-collect-evidence.colleague_name-input").fill("Sam");
    await tid(page, "input-set-workflow").selectOption("plain");
    await tid(page, "input-set-workflow").selectOption("nested");
    await expect(tid(page, "new-run-inputs-collect-evidence.colleague_name-input")).toHaveValue("Sam");

    // The control is "Clear the values" since 15.125: it empties every field rather than refilling the workflow's (18.6).
    await tid(page, "input-set-inputs-shape").click();
    await expect(tid(page, "new-run-inputs-collect-evidence.colleague_name-input")).toHaveValue("");
    await expect(tid(page, "new-run-inputs-collect-evidence.relationship-input")).toHaveValue("");
  } finally {
    await srv.stop();
  }
});

test("E15.55-1 Settings › MCP servers lists them read-only and shows each CLI's own add command", async ({ chief, boot, page }) => {
  chief.importWorkflow("name: mcp\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'HI' }\n");
  const srv = await boot();
  await page.goto(srv.url + "/#/settings/mcp");
  const section = tid(page, "settings-mcp");
  await expect(section).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 1000 });
  const place = await section.evaluate((mcp) => {
    const cs = getComputedStyle(mcp);
    return {
      inPane: !!mcp.closest('[data-testid="settings-pane-mcp"]'),
      marginTop: cs.marginTop,
      besideForm: !!document.querySelector('[data-testid="settings-card"]'),
    };
  });
  expect(place.inPane, "the section is the MCP tab").toBe(true);
  expect(place.marginTop, "the card keeps its own margin").not.toBe("0px");
  expect(place.besideForm, "the general form is a different tab").toBe(false);

  await expect(section).toContainText("Chief reads these; adding one runs the CLI's own command");
  await expect(tid(page, "settings-mcp-folder")).not.toHaveCount(0);

  for (const agent of ["claude-code", "codex", "grok-build", "antigravity", "opencode"]) {
    await expect(tid(page, `settings-mcp-agent-${agent}`), agent).toBeVisible();
  }

  await expect(page.locator('[data-testid^="settings-mcp-server-"] input, [data-testid^="settings-mcp-server-"] textarea'), "a row has no field").toHaveCount(0);
  await expect(tid(page, "settings-mcp-command-claude-code")).toBeVisible();

  await tid(page, "settings-mcp-how-summary-claude-code").click();
  await expect(tid(page, "settings-mcp-add-claude-code-0")).toContainText("claude mcp add");
  await expect(tid(page, "settings-mcp-where-claude-code")).toContainText("claude mcp");
  await tid(page, "settings-mcp-how-summary-grok-build").click();
  await expect(tid(page, "settings-mcp-add-grok-build-snippet")).toContainText("[mcp_servers.files]");
  await expect(tid(page, "settings-mcp-note-grok-build")).toContainText("Chief does not run it");
  await tid(page, "settings-mcp-how-summary-codex").click();
  await expect(tid(page, "settings-mcp-add-codex-snippet")).toContainText("[mcp_servers.");

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await tid(page, "settings-mcp-add-claude-code-0-copy").click();
  await expect(tid(page, "settings-mcp-add-claude-code-0-copy")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("claude mcp add");

  await tid(page, "btn-discover").click();
  await expect(tid(page, "settings-note")).toContainText("claude-code:", { timeout: 30_000 });
});

test("E15.56-1 an MCP command is run from a box you can edit, and its output is shown as it arrives", async ({ chief, boot, page }) => {
  const fake = join(chief.dir, "mcp-cli.sh");
  writeFileSync(fake, [
    "#!/bin/sh",
    'echo "starting $3"',
    'echo "a warning on stderr" >&2',
    `echo "added"`,
    "exit 0",
    "",
  ].join("\n"), { mode: 0o755 });
  const srv = await boot({ env: { CHIEF_CLAUDE_BIN: fake } });
  await page.goto(srv.url + "/#/settings/mcp");
  await expect(tid(page, "settings-mcp-command-claude-code")).toBeVisible();
  await expect(tid(page, "settings-mcp-command-antigravity")).toBeVisible();
  await expect(tid(page, "settings-mcp-command-codex")).toHaveCount(0);
  await expect(tid(page, "settings-mcp-command-grok-build")).toHaveCount(0);

  const line = tid(page, "mcp-command-line-claude-code");
  await expect(line).toHaveValue(/mcp add --scope user --transport stdio <name> -- npx -y <package>/);

  await line.fill(`${fake} mcp add --transport stdio slack -- npx -y @modelcontextprotocol/server-slack`);
  await tid(page, "mcp-command-run-claude-code").click();
  const out = tid(page, "mcp-output");
  await expect(out).toContainText("starting --transport", { timeout: 20_000 });
  await expect(out).toContainText("a warning on stderr");
  await expect(tid(page, "mcp-output-ok"), "it says how it ended").toContainText("exit 0");

  const refused = async (cmd: string) => {
    await line.fill(cmd);
    const r = await srv.api("POST", "/api/mcp/command", { adapter: "claude-code", command: cmd });
    return { status: r.status, error: String(r.body.error ?? "") };
  };
  expect((await refused("rm -rf /tmp/x")).status).toBeGreaterThanOrEqual(400);
  expect((await refused("rm -rf /tmp/x")).error).toMatch(/own program/);
  expect((await refused(`${fake} auth login`)).error).toMatch(/mcp command/);
  expect((await refused(`${fake} mcp list | rm -rf /`)).error).toMatch(/no meaning here/);
});

test("E15.57-1 sign-in is offered only where a server is not connected, sign-out where it is, and the CLI's own name is used", async ({ chief, boot, page }) => {
  // `.mcp.json` definitions make these the CLI's own servers, not account connectors; written to the workspace and the run folder, which discovery reads.
  const defs = JSON.stringify({ mcpServers: { alpha: { command: "npx", args: ["alpha"] }, beta: { command: "npx", args: ["beta"] } } });
  chief.file(".mcp.json", defs);
  const workspace = join(dirname(chief.home), "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, ".mcp.json"), defs);
  const list = chief.file("mcp-list.txt", [
    "alpha: npx -y alpha - ✔ Connected",
    "beta: npx -y beta - ! Needs authentication",
  ].join("\n"));
  const srv = await boot({ env: { FAKE_CLAUDE_MCP_LIST: list } });
  await page.goto(srv.url + "/#/settings/mcp");

  await expect(tid(page, "settings-mcp-server-claude-code-alpha")).toHaveAttribute("data-status", "connected");
  await expect(tid(page, "mcp-auth-start-claude-code-alpha")).toHaveText("Sign out");
  await expect(tid(page, "settings-mcp-server-claude-code-beta")).toHaveAttribute("data-status", "needs-auth");
  const signIn = tid(page, "mcp-auth-start-claude-code-beta");
  await expect(signIn).toHaveText("Authenticate");
  const name = "beta";

  // The flows are faked at the API so no real account is touched.
  const posted: any[] = [];
  await page.route("**/api/mcp/auth", async (route) => {
    posted.push(route.request().postDataJSON());
    await route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ id: "f1", adapter: "claude-code", name, action: "login", mode: "url", status: "starting", command: "claude mcp login claude.ai Google Docs --no-browser", url: null, output: "", error: null }) });
  });
  let polls = 0;
  await page.route("**/api/mcp/auth/f1", async (route) => {
    if (route.request().method() === "POST") {
      posted.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "f1", status: "done", url: "https://example.com/authorize?x=1", mode: "url", error: null }) });
      return;
    }
    polls++;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "f1", status: "waiting_redirect", url: "https://example.com/authorize?x=1", mode: "url", error: null, command: "claude mcp login claude.ai Google Docs --no-browser" }) });
  });

  if (await signIn.count()) {
    await signIn.click();
    // The page sends the slug; the server translates it to the CLI's own name.
    expect(posted[0]).toMatchObject({ adapter: "claude-code", action: "login", name });
    await expect(tid(page, `mcp-auth-link-claude-code-${name}`)).toHaveAttribute("href", "https://example.com/authorize?x=1");
    await expect(tid(page, `mcp-auth-cmd-claude-code-${name}`)).toContainText("claude mcp login");
    await expect.poll(() => polls).toBeGreaterThan(0);
    await tid(page, `mcp-auth-redirect-claude-code-${name}`).fill("http://localhost:1/cb?code=SECRET");
    await tid(page, `mcp-auth-answer-claude-code-${name}`).click();
    expect(posted[1]).toEqual({ redirect: "http://localhost:1/cb?code=SECRET" });
    await expect(tid(page, `mcp-auth-result-claude-code-${name}`)).toHaveAttribute("data-status", "done");
    const drafts = await srv.api("GET", "/api/drafts?prefix=");
    expect(JSON.stringify(drafts.body)).not.toContain("SECRET");
  }

  // Grok Build has no sign-in command of its own, so its servers get no Log in and no Log out.
  const meta = (await srv.api("GET", "/api/meta")).body;
  expect(meta.mcp_auth).not.toContain("grok-build");
  expect(meta.mcp_logout).not.toContain("grok-build");
});

test("E15.60-1 a connector row shows its status and nothing else: no control, and no claim about signing in", async ({ chief, boot, page }) => {
  // `github` needs a definition to be scoped as the CLI's own server rather than a connector.
  const defs = JSON.stringify({ mcpServers: { github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] } } });
  chief.file(".mcp.json", defs);
  const workspace = join(dirname(chief.home), "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, ".mcp.json"), defs);
  const list = chief.file("mcp-list.txt", [
    "claude.ai Google Docs: https://drivemcp.googleapis.com/mcp/v1 - ! Needs authentication",
    "claude.ai Atlassian: https://mcp.atlassian.com/v1/mcp - ✔ Connected",
    "github: npx -y @modelcontextprotocol/server-github - ✘ Failed to connect",
  ].join("\n"));
  const srv = await boot({ env: { FAKE_CLAUDE_MCP_LIST: list } });
  try {
    await page.goto(srv.url + "/#/settings/mcp");
    await expect(tid(page, "settings-mcp-agent-claude-code")).toBeVisible();

    for (const name of ["google-docs", "atlassian"]) {
      const row = page.locator(`[data-testid="settings-mcp-server-claude-code-${name}"]`);
      await expect(row, name).toBeVisible();
      await expect(row.locator("button"), `${name} has no control`).toHaveCount(0);
      await expect(row, `${name} claims nothing about sign-in`).not.toContainText("signed in from Claude");
    }
    await expect(page.locator('[data-testid="settings-mcp-server-claude-code-google-docs"]')).toContainText("needs authentication");

    await expect(tid(page, "settings-mcp-connectors-claude-code")).toContainText("are MCP connections your Claude Code account provides");
    await expect(tid(page, "settings-mcp-connectors-claude-code")).toContainText("authenticated separately");
    await expect(tid(page, "settings-mcp-connectors-claude-code")).toContainText("cannot do that for one of them");
    const link = tid(page, "settings-mcp-connectors-link-claude-code");
    await expect(link).toHaveAttribute("href", "https://claude.ai/customize/connectors");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toContainText("claude.ai");

    await expect(page.locator('[data-testid="settings-mcp-server-claude-code-github"] button').first()).toHaveText(/Authenticate/);
  } finally { await srv.stop(); }
});

test("E15.64-1 the CLI's own command is editable in place, runs on demand, and its output appears as it arrives", async ({ chief, boot, page }) => {
  const fake = join(chief.dir, "mcp-cli.sh");
  writeFileSync(fake, ["#!/bin/sh", 'echo "starting $3"', 'echo "a warning on stderr" >&2', "echo added", "exit 0", ""].join("\n"), { mode: 0o755 });
  const srv = await boot({ env: { CHIEF_CLAUDE_BIN: fake } });
  await page.goto(srv.url + "/#/settings/mcp");
  const box = tid(page, "settings-mcp-command-claude-code");
  await expect(box).toBeVisible();

  const line = tid(page, "mcp-command-line-claude-code");
  await expect(line).toHaveValue(/mcp add --scope user --transport stdio <name> -- npx -y <package>/);
  await expect(box).toContainText("no shell, no variables, no pipes");

  await line.fill(`${fake} mcp add --transport stdio slack -- npx -y @modelcontextprotocol/server-slack`);
  await tid(page, "mcp-command-run-claude-code").click();
  const out = tid(page, "mcp-output");
  await expect(out).toContainText("starting --transport", { timeout: 20_000 });
  await expect(out).toContainText("a warning on stderr");
  await expect(tid(page, "mcp-output-ok"), "it says how it ended").toContainText("exit 0");

  const refuse = async (cmd: string) => (await srv.api("POST", "/api/mcp/command", { adapter: "claude-code", command: cmd })).body.error ?? "";
  expect(await refuse("rm -rf /tmp/x")).toMatch(/own program/);
  expect(await refuse(`${fake} auth login`)).toMatch(/mcp command/);
  expect(await refuse(`${fake} mcp list | rm -rf /`)).toMatch(/no meaning here/);
});

test("E15.45-1 the panel is usable without a tooltip: its reach and history are the controls", async ({ boot, page }) => {
  const srv = await boot();
  try {
    await page.setViewportSize({ width: 1200, height: 800 });
    await srv.api("POST", "/api/assistant", { question: "hello" });
    await page.goto(srv.url + "/#/runs");
    await openBot(page);
    await page.getByTestId("assistant-about").locator("summary").click();
    await expect(page.getByTestId("assistant-reach")).toBeVisible();
    await expect(page.getByTestId("assistant-reach")).toContainText("read-only");
    await expect(page.getByTestId("assistant-folder")).toContainText("in ");
    await expect(page.getByTestId("assistant-settings-link")).toHaveAttribute("href", "#/settings/bot");
    await expect(page.getByTestId("assistant-tools")).toHaveCount(0);
    await expect(page.getByTestId("assistant-model")).toHaveCount(0);
    await expect(page.getByTestId("assistant-history")).toBeVisible();
  } finally {
    await srv.stop();
  }
});

test("E15.77-1 the MCP list explains itself in a line, not in a tooltip beside its heading", async ({ boot, page }) => {
  const srv = await boot();
  try {
    await page.goto(srv.url + "/#/designer");
    await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
    await expect(tid(page, "help-mcp-list"), "no \"?\" on the heading").toHaveCount(0);
    await expect(tid(page, "help-text-mcp-list")).toHaveCount(0);
    const line = tid(page, "palette-mcp-explained");
    await expect(line).toBeVisible();
    await expect(line).toContainText("Not blocks");
  } finally {
    await srv.stop();
  }
});
