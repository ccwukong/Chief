import { chooseWorkflow, expect, FAKE_ANTIGRAVITY, fake, test, gotoRuns, openInputSetPanel, pickModel } from "../helpers";
import type { Page } from "@playwright/test";

/** Tasks 15.1, 15.9, 15.11, 15.12, 15.14, 15.15, 15.33: Schedules page, canvases, CLI settings and token totals. */
const tid = (page: Page, id: string) => page.getByTestId(id);

test("E15.1-1 the Schedules page lists, adds, disables, removes and pages schedules", async ({ chief, page }) => {
  chief.importWorkflow("name: daily\nnodes:\n  - { id: a, type: agent, prompt: 'A run' }\n");
  chief.importWorkflow("name: weekly\nnodes:\n  - { id: a, type: agent, prompt: 'B run' }\n");
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/schedules`);
    await expect(tid(page, "workflows-tab-schedules")).toHaveAttribute("aria-current", "page");
    await expect(tid(page, "schedules-empty")).toContainText("No schedules yet");

    await chooseWorkflow(page, "daily");
    await tid(page, "schedule-cron").fill("0 9 * * *");
    await tid(page, "schedule-add").click();
    await expect(tid(page, "schedule-row-1")).toContainText("daily");
    await expect(tid(page, "schedule-description-1")).toHaveText("every day at 09:00");
    await expect(tid(page, "schedule-cron-1")).toHaveValue("0 9 * * *");
    await expect(tid(page, "schedule-inputs-summary-1")).toHaveText("no inputs");
    await expect(tid(page, "schedule-state-1")).toHaveText("enabled");
// "Next run" comes from the server's parser: the next 09:00, today or tomorrow.
    await expect(tid(page, "schedule-next-1")).toHaveText(/^\d{4}-\d{2}-\d{2}T09:00$/);
    const next = (await tid(page, "schedule-next-1").textContent())!;
    expect(new Date(next).getTime()).toBeGreaterThan(Date.now() - 60_000);

    await chooseWorkflow(page, "weekly");
    await tid(page, "schedule-cron").fill("0 18 * * 1-5");
    await tid(page, "schedule-add").click();
    await expect(tid(page, "schedule-row-2")).toContainText("weekly");
    await expect(tid(page, "schedule-description-2")).toHaveText("every weekday at 18:00");
    await expect(tid(page, "schedule-cron")).toHaveValue("");

    await page.reload();
    await chooseWorkflow(page, "");
    await expect(tid(page, "schedule-row-1")).toContainText("daily");
    await expect(tid(page, "schedule-row-2")).toContainText("weekly");

    await tid(page, "schedule-toggle-2").click();
    await expect(tid(page, "schedule-state-2")).toHaveText("disabled");
    await expect(tid(page, "schedule-next-2")).toHaveText("—");
    expect((await srv.api("GET", "/api/schedules")).body.find((s: any) => s.id === 2).enabled).toBe(false);
    await tid(page, "schedule-toggle-2").click();
    await expect(tid(page, "schedule-state-2")).toHaveText("enabled");
    await expect(tid(page, "schedule-next-2")).toHaveText(/^\d{4}-\d{2}-\d{2}T18:00$/);

    await chooseWorkflow(page, "weekly");
    await tid(page, "schedule-cron").fill("61 * * * *");
    await tid(page, "schedule-add").click();
    await expect(tid(page, "schedule-error")).toContainText("invalid cron expression");
    expect((await srv.api("GET", "/api/schedules")).body.length).toBe(2);

    await chooseWorkflow(page, "");
    await tid(page, "schedule-remove-1").click();
    await expect(tid(page, "confirm-schedule-remove")).toContainText("0 9 * * *");
    await tid(page, "confirm-schedule-remove-keep").click();
    await expect(tid(page, "schedule-row-1")).toBeVisible();
    await tid(page, "schedule-remove-1").click();
    await tid(page, "confirm-schedule-remove-yes").click();
    await expect(tid(page, "schedule-row-1")).toHaveCount(0);
    expect((await srv.api("GET", "/api/schedules")).body.map((s: any) => s.id)).toEqual([2]);

    for (let i = 0; i < 30; i++) {
      const r = await srv.api("POST", "/api/schedules", { workflow: "daily", cron: "30 8 * * *" });
      expect(r.status).toBe(201);
    }
    await page.reload();
    await expect(tid(page, "schedule-pager-range")).toHaveText("1–25 of 31");
    await expect(tid(page, "schedule-pager-page")).toHaveText("Page 1 of 2");
    await tid(page, "schedule-pager-next").click();
    await expect(tid(page, "schedule-pager-page")).toHaveText("Page 2 of 2");
    await expect(tid(page, "schedule-pager-range")).toHaveText("26–31 of 31");
    await tid(page, "schedule-pager-size").selectOption("50");
    await expect(tid(page, "schedule-pager-range")).toHaveText("1–31 of 31");
    await page.reload();
    await expect(tid(page, "schedule-pager-range")).toHaveText("1–31 of 31");
  } finally {
    await srv.stop();
  }
});

test("E15.9-1 the workflow canvases are chief's own", async ({ chief, page }) => {
  chief.importWorkflow("name: probe\nnodes:\n  - { id: a, type: agent, prompt: 'x' }\n");
  chief.run(["run", "probe"]);
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/designer/probe`);
    await expect(tid(page, "canvas")).toBeVisible();
    await expect(page.locator(".react-flow")).toBeVisible();
    expect(await page.locator(".react-flow__attribution").count()).toBe(0);
    expect(await tid(page, "canvas").innerText()).not.toContain("React Flow");
    await page.goto(`${srv.url}/#/runs/1`);
    await expect(tid(page, "run-diagram-canvas")).toBeVisible();
    expect(await page.locator(".react-flow__attribution").count()).toBe(0);
  } finally {
    await srv.stop();
  }
});

test("E15.11-2 a step that chose its own agent CLI says so on the canvas", async ({ chief, page }) => {
  chief.importWorkflow([
    "name: mixed",
    "agent: claude-code",
    "nodes:",
    "  - { id: personal, type: agent, agent: antigravity, prompt: 'Read my calendar' }",
    "  - { id: work, type: agent, prompt: 'Do the work' }",
    "edges:",
    "  - { from: personal, to: work }",
    "",
  ].join("\n"));
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/designer/mixed`);
    await expect(tid(page, "canvas")).toBeVisible();
    await expect(tid(page, "flow-agent-personal")).toHaveText("antigravity");
    expect(await tid(page, "flow-agent-work").count()).toBe(0);
    expect(await tid(page, "flow-agent-personal").getAttribute("title")).toContain("antigravity");
    await page.locator('[data-testid="flow-node-personal"]').click();
    await expect(tid(page, "node-model")).toHaveAttribute("data-agent", "antigravity");
    await pickModel(page, "node-model", null);
    await expect(tid(page, "flow-agent-personal")).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await srv.stop();
  }
});

test("E15.12-1 a step with no servers is told where its own CLI keeps them", async ({ chief, page }) => {
  chief.importWorkflow([
    "name: hints",
    "nodes:",
    "  - { id: personal, type: agent, agent: antigravity, mcp: [], prompt: 'Read my calendar' }",
    "  - { id: work, type: agent, agent: claude-code, mcp: [], prompt: 'Do the work' }",
    "edges:",
    "  - { from: personal, to: work }",
    "",
  ].join("\n"));
  // Claude Code really reports none here (an empty `claude mcp list`), and the hint is read once the lists are in:
  // before that the step only says it is asking (it used to say "reports no servers" while the list was on its way).
  const srv = await chief.serve({ env: { FAKE_CLAUDE_MCP_LIST: chief.file("no-servers.txt", "") } });
  try {
    // While the lists are on their way the step says so, and does not claim there are none.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/mcp**", async (route) => { await held; await route.continue(); });
    await page.goto(`${srv.url}/#/designer/hints`);
    await expect(tid(page, "canvas")).toBeVisible();
    await page.locator('[data-testid="flow-node-work"]').click();
    await expect(tid(page, "node-mcp-loading")).toContainText("Asking claude-code which MCP servers it has");
    await expect(tid(page, "node-mcp-none")).toHaveCount(0);
    release();
    await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
    await expect(tid(page, "node-mcp-loading")).toHaveCount(0);
    await page.locator('[data-testid="flow-node-personal"]').click();
    const personal = tid(page, "node-mcp-none");
    await expect(personal).toContainText("antigravity");
    await expect(personal).toContainText("~/.gemini/config/mcp_config.json");
    await expect(personal).not.toContainText("claude mcp");

    await page.locator('[data-testid="flow-node-work"]').click();
    const work = tid(page, "node-mcp-none");
    await expect(work).toContainText("claude-code");
    await expect(work).toContainText("claude mcp");
    await expect(work).not.toContainText("mcp_config.json");
  } finally {
    await srv.stop();
  }
});

test("E15.14-1 the agent CLIs are found, and each has a switch", async ({ chief, page }) => {
  const detected = chief.env.CHIEF_CLAUDE_BIN; // the fake CLI the harness points the adapter at
  const srv = await chief.serve();
  const settings = () => srv.api("GET", "/api/settings").then((r) => r.body);
  try {
    await page.goto(`${srv.url}/#/settings/agents`);
    await expect(tid(page, "providers")).toBeVisible();
    await expect(tid(page, "provider-claude-code")).toBeVisible();
    await expect.poll(() => tid(page, "provider-status-claude-code").innerText()).toContain("CLI detected");
    expect(await tid(page, "provider-status-claude-code").innerText()).toMatch(/2\.\d+\.\d+/);
    await expect(tid(page, "provider-status-codex")).toHaveText("CLI not detected");

// Found but NOT written to settings: a path from `CHIEF_CLAUDE_BIN` belongs to that process (15.19).
    await expect(tid(page, "setting-claude-code-path")).toHaveValue(detected);
    await expect(tid(page, "provider-path-hint-claude-code")).toContainText("Found on your machine");
    expect((await settings())["claude-code.path"]).toBeUndefined();

    await expect(tid(page, "provider-switch-claude-code")).toHaveAttribute("aria-checked", "true");
    await expect(tid(page, "provider-switch-codex")).toHaveAttribute("aria-checked", "false");
    expect(await tid(page, "provider-switch-codex").isDisabled()).toBe(true);
    expect((await srv.api("GET", "/api/meta")).body.usable_adapters).toEqual(["claude-code"]);

    await tid(page, "provider-codex").click();
    expect(await tid(page, "setting-codex-path").inputValue()).toBe("");
    await expect(tid(page, "provider-path-hint-codex")).toContainText("could not find this CLI");

    await tid(page, "provider-switch-claude-code").click();
    await expect(tid(page, "providers-error")).toContainText("has the model chosen in General");
    await expect(tid(page, "provider-switch-claude-code")).toHaveAttribute("aria-checked", "true");
  } finally {
    await srv.stop();
  }
});

test("E15.14-2 a switched-off CLI is offered nowhere, and can be switched back on", async ({ chief }) => {
  chief.importWorkflow("name: probe\nnodes:\n  - { id: a, type: agent, agent: antigravity, prompt: 'x' }\n");
  const srv = await chief.serve({ env: { CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY } });
  try {
    const meta = () => srv.api("GET", "/api/meta").then((r) => r.body);
    const doctor = await srv.api("GET", "/api/doctor");
    expect(doctor.body.providers.filter((p: any) => p.found).map((p: any) => p.name)).toEqual(["claude-code", "antigravity"]);
    expect((await meta()).usable_adapters).toEqual(["claude-code", "antigravity"]);

// The default moves first, or chief would have none.
    await srv.api("PUT", "/api/settings", { "default-adapter": "claude-code" });
    await srv.api("PUT", "/api/settings", { "antigravity.enabled": false, "antigravity.chosen": true });
    expect((await meta()).adapters).not.toContain("antigravity");
    expect((await meta()).usable_adapters).toEqual(["claude-code"]);
    expect((await srv.api("GET", "/api/doctor")).body.providers.find((p: any) => p.name === "antigravity")).toMatchObject({ found: true, enabled: false, chosen: true });

    const started = chief.run(["run", "probe", "--json"]);
    expect(started.code).not.toBe(0);
    expect(`${started.stdout}${started.stderr}`).toContain("antigravity");
    expect(`${started.stdout}${started.stderr}`).toContain("is turned off in Settings (Providers)");

    await srv.api("GET", "/api/doctor");
    expect((await meta()).adapters).not.toContain("antigravity");

    await srv.api("PUT", "/api/settings", { "antigravity.enabled": true });
    expect((await meta()).adapters).toContain("antigravity");
    expect((await meta()).usable_adapters).toEqual(["claude-code", "antigravity"]);
// The CLI run needs the same fake the server was given.
    expect(chief.run(["run", "probe", "--json"], { env: { CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY } }).code).toBe(0);
  } finally {
    await srv.stop();
  }
});

test("E15.15-1 with no agent CLI the app says so, counts it, and cannot start a run", async ({ chief, page }) => {
// Every adapter points at a program that does not exist.
  chief.importWorkflow("name: probe\nnodes:\n  - { id: a, type: agent, prompt: 'x' }\n");
  const srv = await chief.serve({ env: { CHIEF_CLAUDE_BIN: "/nonexistent/claude", CHIEF_ANTIGRAVITY_BIN: "/nonexistent/agy", CHIEF_CODEX_BIN: "/nonexistent/codex", CHIEF_GROK_BIN: "/nonexistent/grok", CHIEF_OPENCODE_BIN: "/nonexistent/opencode" } });
  try {
// Detection runs at startup.
    await expect.poll(async () => (await srv.api("GET", "/api/meta")).body.usable_adapters).toEqual([]);
    await gotoRuns(page, srv.url);
    const bar = tid(page, "no-agent-cli");
    await expect(bar).toBeVisible();
    await expect(bar).toContainText("No agent CLI is set up");
    await expect(bar).toContainText("cannot run a workflow");
    await expect(bar).toContainText("You can still draw a workflow and read its runs");
    await expect(tid(page, "gates-badge")).toHaveAttribute("data-count", "1");
    await expect(tid(page, "gates-badge")).toHaveAttribute("title", "No agent CLI configured");
    await tid(page, "gates-badge").click();
    await expect(tid(page, "notification-no-agent")).toContainText("No agent CLI");
    await expect(tid(page, "notification-no-agent")).toContainText("Runs cannot start");
    await tid(page, "notification-no-agent").click();
    await expect(page).toHaveURL(/#\/settings\/agents$/);
// The no-agent message sits with the collections; the editor's Start run is disabled by it (15.126).
    await page.goto(`${srv.url}/#/runs`);
    await expect(tid(page, "new-run-no-agent")).toContainText("No agent CLI is installed");
    await openInputSetPanel(page);
    // A set can still be prepared; Start run is on the saved set (15.125), and it is disabled (18.6).
    await tid(page, "input-set-save").click();
    await expect(tid(page, "input-set-start")).toBeDisabled();
    await expect(tid(page, "input-set-start")).toHaveAttribute("title", /No agent CLI is installed/);
    await page.goto(`${srv.url}/#/settings/agents`);
    await expect(tid(page, "providers")).toBeVisible();
    for (const a of ["claude-code", "codex", "grok-build", "antigravity", "opencode"]) {
      await expect(tid(page, `provider-status-${a}`)).toHaveText("CLI not detected");
      await expect(tid(page, `provider-switch-${a}`)).toHaveAttribute("aria-checked", "false");
      expect(await tid(page, `provider-switch-${a}`).isDisabled()).toBe(true);
    }
    await page.goto(`${srv.url}/#/designer/probe`);
    await expect(tid(page, "canvas")).toBeVisible();
    await expect(page.locator('[data-testid="flow-node-a"]')).toBeVisible();
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`${srv.url}/#/runs`);
    await expect(tid(page, "no-agent-cli")).toBeVisible();
    await expect(tid(page, "gates-badge-bar")).toHaveAttribute("data-count", "1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await srv.stop();
  }
});

test("E15.15-2 with every agent CLI switched off the warning names them and says it is not an install problem", async ({ chief, page }) => {
// A workflow to start, so Start run's enabled state depends only on the CLI.
  chief.importWorkflow("name: probe\nnodes:\n  - { id: a, type: agent, prompt: 'x' }\n");
  const srv = await chief.serve({ env: { CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY } });
  const meta = () => srv.api("GET", "/api/meta").then((r) => r.body);
  try {
    await expect.poll(async () => (await meta()).found_providers).toEqual(["claude-code", "antigravity"]);
    await gotoRuns(page, srv.url);
    await tid(page, "runs-tab-input-sets").click();
    await expect(tid(page, "input-sets-table")).toBeVisible();
    expect(await tid(page, "no-agent-cli").count()).toBe(0);

// The default moves first, or chief would have none.
    await srv.api("PUT", "/api/settings", { "default-adapter": "antigravity" });
    await srv.api("PUT", "/api/settings", { "claude-code.enabled": false, "claude-code.chosen": true, "antigravity.enabled": false, "antigravity.chosen": true });
    expect((await meta()).usable_adapters).toEqual([]);
    expect((await meta()).found_providers).toEqual(["claude-code", "antigravity"]);

    await page.reload();
    const bar = tid(page, "no-agent-cli");
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute("data-found", "2");
    await expect(bar).toContainText("Every agent CLI is switched off");
    await expect(bar).toContainText("Claude Code and Antigravity were found");
    await expect(bar).toContainText("not an installation problem");
    await expect(bar).not.toContainText("No agent CLI is set up");
    await expect(tid(page, "gates-badge")).toHaveAttribute("data-count", "1");
    await expect(tid(page, "gates-badge")).toHaveAttribute("title", "Every agent CLI is switched off");
    await tid(page, "gates-badge").click();
    await expect(tid(page, "notification-no-agent")).toContainText("Every agent CLI is off");
    await expect(tid(page, "notification-no-agent")).toContainText("Claude Code and Antigravity were found");
    await tid(page, "notification-no-agent").click();
    await expect(page).toHaveURL(/#\/settings\/agents$/);
    await page.goto(`${srv.url}/#/runs`);
    await openInputSetPanel(page);
    await tid(page, "input-set-save").click();
    await expect(tid(page, "input-set-start")).toBeDisabled();
    await expect(tid(page, "input-set-start")).toHaveAttribute("title", /Every agent CLI is switched off/);
    await expect(tid(page, "new-run-no-agent")).toContainText("Every agent CLI is switched off");
    await expect(tid(page, "new-run-no-agent")).toContainText("Claude Code and Antigravity were found");

    await srv.api("PUT", "/api/settings", { "claude-code.enabled": true });
    await page.reload();
    await expect(tid(page, "no-agent-cli")).toHaveCount(0);
// The reload closed the editor; reopen the set saved above.
    await tid(page, "runs-tab-input-sets").click();
    await tid(page, "input-set-row-1").click();
    await expect(tid(page, "input-set-start")).toBeEnabled();
  } finally {
    await srv.stop();
  }
});

const SPENDY_WF = `name: spendy\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A ${fake({ tokens: { in: 1164981, out: 54439 } })}' }\n`;

test("E15.33-1 the run page says the totals are tokens, on one line at 375 px", async ({ chief, page }) => {
  expect(chief.importWorkflow(SPENDY_WF).code).toBe(0);
  const ran = chief.run(["run", "spendy"]);
  expect(ran.code, ran.stdout + ran.stderr).toBe(0);
  const srv = await chief.serve();
  try {
    await gotoRuns(page, srv.url);
    await tid(page, "run-row-1").click();
    await expect(tid(page, "run-totals")).toHaveText("1,164,981 tokens in · 54,439 tokens out");
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(tid(page, "run-status")).toHaveText("completed");
    await expect(tid(page, "run-totals")).toHaveCSS("white-space", "nowrap");
    await expect.poll(async () => (await tid(page, "run-totals").boundingBox())?.height ?? 0).toBeLessThan(30);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('[data-testid="page-runs"]') as HTMLElement;
      return { doc: document.documentElement.scrollWidth, main: main.scrollWidth - main.clientWidth };
    });
    expect(overflow.doc).toBeLessThanOrEqual(375);
    expect(overflow.main).toBeLessThanOrEqual(0);
  } finally {
    await srv.stop();
  }
});

test("E15.33-2 the run list shows each run's input and output tokens, labelled", async ({ chief, page }) => {
  expect(chief.importWorkflow(SPENDY_WF).code).toBe(0);
  expect(chief.importWorkflow("name: gated\nnodes:\n  - { id: g, type: gate, kind: approve, value: ship it }\n").code).toBe(0);
  expect(chief.run(["run", "spendy"]).code).toBe(0);
  expect(chief.run(["run", "gated"]).code).toBe(0);
  const srv = await chief.serve();
  try {
    await gotoRuns(page, srv.url);
    await expect(tid(page, "runs-table").locator("thead")).toContainText("Tokens");
    await expect(tid(page, "run-tokens-1")).toHaveText("1,164,981 in · 54,439 out");
    await expect(tid(page, "run-tokens-2")).toHaveText("0 in · 0 out");
    await expect(tid(page, "runs-table")).not.toContainText("Cost");
    await expect(tid(page, "runs-table")).not.toContainText("$");
    await page.setViewportSize({ width: 375, height: 800 });
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('[data-testid="page-runs"]') as HTMLElement;
      return { doc: document.documentElement.scrollWidth, main: main.scrollWidth - main.clientWidth };
    });
    expect(overflow.doc).toBeLessThanOrEqual(375);
    expect(overflow.main).toBeLessThanOrEqual(0);
  } finally {
    await srv.stop();
  }
});

test("E15.33-3 the run list pages 10 runs at a time by default", async ({ chief, page }) => {
  chief.importWorkflow("name: many\nnodes:\n  - { id: g, type: gate, kind: approve, value: ok }\n");
  const srv = await chief.serve();
  try {
    for (let i = 0; i < 12; i++) expect((await srv.api("POST", "/api/runs", { workflow: "many" })).status).toBe(201);
    await gotoRuns(page, srv.url);
    const rows = page.locator('[data-testid^="run-row-"]');
    await expect(tid(page, "runs-pager-range")).toHaveText("1–10 of 12");
    await expect(tid(page, "runs-pager-page")).toHaveText("Page 1 of 2");
    await expect(rows).toHaveCount(10);
    await expect(tid(page, "runs-pager-size")).toHaveValue("10");
    await expect(tid(page, "runs-pager-size").locator("option")).toHaveText(["10", "25", "50", "100"]);
    await tid(page, "runs-pager-next").click();
    await expect(tid(page, "runs-pager-range")).toHaveText("11–12 of 12");
    await expect(rows).toHaveCount(2);
    await tid(page, "runs-pager-size").selectOption("25");
    await expect(tid(page, "runs-pager-range")).toHaveText("1–12 of 12");
    await expect(tid(page, "runs-pager-page")).toHaveText("Page 1 of 1");
  } finally {
    await srv.stop();
  }
});
