import { expect, fake, test } from "../helpers";

/** Phase 23: the workflow menu, and a block panel that opens on the one field that defines it. */

test("E23.1-1 the workflow menu shows what each workflow is, filters, and keeps archived in a fold", async ({ chief, page }) => {
  chief.importWorkflow(`name: triage
description: Sort the morning notes
nodes:
  - { id: a, type: agent, mcp: [], prompt: 'x ${fake({ error: "nope" })}' }
`);
  chief.importWorkflow("name: quiet\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'ok' }\n");
  chief.importWorkflow("name: old\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'old' }\n");
  const srv = await chief.serve();
  try {
    const run = await srv.api("POST", "/api/runs", { workflow: "triage", inputs: {} });
    expect(run.status).toBe(201);
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${run.body.run.id}`)).body.run.status, { timeout: 20_000 }).toBe("failed");
    expect((await srv.api("POST", "/api/workflows/old/archive")).status).toBe(200);

    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${srv.url}/#/designer`);
    await expect(page.getByTestId("workflows-tabs")).toBeVisible();
    await page.getByTestId("wf-picker").click();
    const list = page.getByTestId("wf-picker-list");
    await expect(list).toBeVisible();
    await expect(page.getByTestId("wf-picker-option-triage")).toContainText("Sort the morning notes");
    await expect(page.getByTestId("wf-picker-failed-triage")).toHaveText("failed");
    await expect(page.getByTestId("wf-picker-option-quiet")).toBeVisible();
    await expect(page.getByTestId("wf-picker-option-old")).toHaveCount(0);

    await page.getByTestId("wf-picker-filter").fill("tri");
    await expect(page.getByTestId("wf-picker-option-triage")).toBeVisible();
    await expect(page.getByTestId("wf-picker-option-quiet")).toHaveCount(0);
    await page.getByTestId("wf-picker-filter").fill("");

    await page.getByTestId("wf-picker-archived").click();
    await expect(page.getByTestId("wf-picker-option-old")).toBeVisible();
    await page.getByTestId("wf-picker-option-triage").click();
    await expect(page).toHaveURL(/#\/designer\/triage$/);
    await expect(page.getByTestId("wf-picker")).toHaveAttribute("data-value", "triage");
    await expect(page.getByTestId("flow-node-a")).toBeVisible();
    await expect(page.getByTestId("workflows-tabs")).toBeVisible();
  } finally {
    await srv.stop();
  }
});

test("E23.3-1 Design, Runs and Schedules keep the workflow that is open on the canvas", async ({ chief, page }) => {
  expect(chief.importWorkflow("name: canvas-wf\nnodes:\n  - { id: draw, type: agent, mcp: [], prompt: draw }\n").code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${srv.url}/#/designer/canvas-wf`);
    await expect(page.getByTestId("flow-node-draw")).toBeVisible();

    await page.getByTestId("workflows-tab-runs").click();
    await expect(page.getByTestId("workflows-panel")).toHaveCount(0);
    await expect(page.getByTestId("wf-picker")).toHaveAttribute("data-value", "canvas-wf");
    await page.getByTestId("workflows-tab-designer").click();
    await expect(page).toHaveURL(/#\/designer\/canvas-wf$/);
    await expect(page.getByTestId("flow-node-draw")).toBeVisible();

    await page.getByTestId("workflows-tab-schedules").click();
    await expect(page.getByTestId("schedule-workflow")).toHaveAttribute("data-value", "canvas-wf");
    await page.getByTestId("workflows-tab-designer").click();
    await expect(page).toHaveURL(/#\/designer\/canvas-wf$/);
    await expect(page.getByTestId("flow-node-draw")).toBeVisible();
  } finally {
    await srv.stop();
  }
});

test("E23.4-1 the workflow menu stays in the top bar, and Runs and Schedules follow it", async ({ chief, page }) => {
  expect(chief.importWorkflow("name: kept\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: kept }\n").code).toBe(0);
  expect(chief.importWorkflow("name: other\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: other }\n").code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${srv.url}/#/designer/kept`);
    await expect(page.getByTestId("flow-node-a")).toBeVisible();
    await expect(page.getByTestId("app-header").getByTestId("wf-picker")).toBeVisible();
    await expect(page.getByTestId("designer-bar").getByTestId("wf-picker")).toHaveCount(0);
    await expect(page.getByTestId("app-header").getByTestId("btn-new")).toBeVisible();
    await page.getByTestId("wf-picker").click();
    await expect(page.getByTestId("wf-picker-all")).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.getByTestId("workflows-tab-runs").click();
    await expect(page.getByTestId("workflows-panel")).toHaveCount(0);
    await expect(page.getByTestId("wf-picker")).toHaveAttribute("data-value", "kept");
    await expect(page.getByTestId("runs-pane-runs")).toContainText("Runs of kept");
    await page.getByTestId("wf-picker").click();
    await page.getByTestId("wf-picker-all").click();
    await expect(page.getByTestId("runs-pane-runs")).toContainText("Every run, newest first");

    await page.getByTestId("workflows-tab-designer").click();
    await expect(page).toHaveURL(/#\/designer\/kept$/);
    await expect(page.getByTestId("flow-node-a")).toBeVisible();

    await page.getByTestId("workflows-tab-schedules").click();
    await page.getByTestId("wf-picker").click();
    await page.getByTestId("wf-picker-all").click();
    await expect(page.getByTestId("schedule-workflow")).toHaveAttribute("data-value", "");
    await expect(page.getByTestId("schedule-add")).toBeDisabled();
    await page.getByTestId("wf-picker").click();
    await page.getByTestId("wf-picker-option-kept").click();
    await expect(page.getByTestId("schedule-workflow")).toHaveAttribute("data-value", "kept");
    await page.getByTestId("schedule-cron").fill("0 9 * * 1");
    await page.getByTestId("schedule-add").click();
    await expect(page.getByTestId("schedule-row-1")).toContainText("kept");
    await expect(page.getByTestId("btn-new")).toBeVisible();
  } finally {
    await srv.stop();
  }
});

test("E23.2-1 a new block shows the one field that defines it, and the rest stays closed", async ({ chief, page }) => {
  expect(chief.importWorkflow("name: draft\nnodes:\n  - { id: read, type: agent, mcp: [], prompt: x }\n").code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.addInitScript(() => sessionStorage.setItem("chief-step-fold", "closed"));
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${srv.url}/#/designer/draft`);
    await expect(page.getByTestId("palette")).toHaveAttribute("data-ready", "true");
    await page.getByTestId("flow-node-read").click();
    await expect(page.getByTestId("step-blurb")).toContainText("answers once");
    await expect(page.getByTestId("node-prompt")).toBeVisible();
    await expect(page.getByTestId("node-reach")).toHaveAttribute("data-open", "false");
    await expect(page.getByTestId("node-when-fold")).toHaveAttribute("data-open", "false");
    await expect(page.getByTestId("node-model")).toHaveCount(0);
    await expect(page.getByTestId("node-when")).toHaveCount(0);

    await page.getByTestId("node-reach-toggle").click();
    await expect(page.getByTestId("node-model")).toBeVisible();
    await page.getByTestId("node-when-fold-toggle").click();
    await expect(page.getByTestId("node-when")).toBeVisible();
  } finally {
    await srv.stop();
  }
});
