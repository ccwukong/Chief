import type { Page } from "@playwright/test";
import { expect, fake, showStep, test, gotoRuns } from "../helpers";

/** Task 15.93: the steps of a run are tabs. */
const tid = (page: Page, id: string) => page.getByTestId(id);
// Step tabs only: "Not started" (`node-tab-pending`) has no `data-node-id`.
const tabs = (page: Page) => page.evaluate(() => [...document.querySelectorAll('[data-testid^="node-tab-"][data-node-id]')].map((t) => ({
  node: t.getAttribute("data-node-id"), status: t.getAttribute("data-status"), active: t.getAttribute("data-state") === "active",
})));
const rowsInView = (page: Page) => page.evaluate(() => [...document.querySelectorAll('[data-testid^="node-run-"]')].map((r) => r.getAttribute("data-node-id")));
const activeStep = async (page: Page) => (await tabs(page)).find((t) => t.active)?.node;
/** A step's attempt id; its row is only in the DOM while its tab is selected. */
const rowId = async (page: Page, node: string) => {
  await showStep(page, node);
  return (await page.locator(`[data-testid^="node-run-"][data-node-id="${node}"]`).getAttribute("data-testid"))!.replace("node-run-", "");
};

test("E15.93-1 a run's steps are tabs, the step asking is the one selected, and no question hides behind a tab", async ({ chief, page }) => {
  chief.importWorkflow(`name: three\nnodes:\n  - { id: collect, type: agent, prompt: 'collect the evidence ${fake({ output: { ok: 1 } })}' }\n  - { id: ask, type: gate, kind: approve, value: ship }\n  - { id: write, type: agent, prompt: 'write it up' }\nedges: [collect -> ask, ask -> write]\n`);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 950 });
    const run = await srv.api("POST", "/api/runs", { workflow: "three", inputs: {} });
    const id = run.body.run.id;
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run?.status, { timeout: 30_000 }).toBe("waiting_gate");
    await page.goto(`${srv.url}/#/runs/${id}`);
    await expect(tid(page, "node-tabs")).toBeVisible();

    const strip = await tabs(page);
    expect(strip.map((t) => t.node)).toEqual(["collect", "ask"]);
    expect(strip.map((t) => t.status)).toEqual(["completed", "waiting_gate"]);
    await expect(tid(page, "node-tab-pending")).toContainText("Not started");
    await expect(tid(page, "nodes-count")).toContainText("2 steps");

    expect(await activeStep(page)).toBe("ask");
    await expect(tid(page, "node-asking-ask")).toBeVisible();
    expect(await rowsInView(page), "only the selected step's row is in the DOM").toEqual(["ask"]);

    await tid(page, `node-run-${await rowId(page, "ask")}`).click();
    await expect(tid(page, "node-details")).toHaveAttribute("data-for", "ask");
    await showStep(page, "collect");
    expect(await rowsInView(page)).toEqual(["collect"]);
    await expect(tid(page, "node-details"), "the opened details went with its step").toHaveCount(0);

    await expect(tid(page, "waiting-elsewhere")).toContainText("Waiting for your answer in: ask");
    await tid(page, "waiting-go-ask").click();
    expect(await activeStep(page), "the link selects the step that is asking").toBe("ask");
    await expect(page.locator('[data-reason="node"]'), "and its form is in that step's panel").toBeVisible();

    await showStep(page, "collect");
    await tid(page, "gate-notice-go").click();
    expect(await activeStep(page)).toBe("ask");
    await expect(page.locator('[data-reason="node"]')).toBeInViewport();

    await tid(page, "node-tab-pending").click();
    await expect(tid(page, "not-started")).toContainText("write");

    await showStep(page, "ask");
    await tid(page, "gate-approve").click();
    await expect(tid(page, "run-status")).toHaveText("completed", { timeout: 30_000 });
    await expect(tid(page, "node-asking-ask")).toHaveCount(0);
    await expect(tid(page, "node-tab-ask")).toHaveAttribute("data-status", "completed");

    const n = await page.evaluate(() => {
      const strip = document.querySelector('[data-testid="node-tabs"]')!;
      const card = document.querySelector('[data-testid="timeline"]')!;
      return { stripSideways: strip.scrollWidth > strip.clientWidth + 1, cardSideways: card.scrollWidth > card.clientWidth + 1 };
    });
    expect(n.stripSideways, "the step strip does not scroll sideways").toBe(false);
    expect(n.cardSideways, "and neither does the card").toBe(false);
  } finally {
    await srv.stop();
  }
});

test("E15.93-2 the step tabs fit the run's narrow panel, and work there as they do on the page", async ({ chief, page }) => {
  chief.importWorkflow(`name: two\nnodes:\n  - { id: one, type: agent, prompt: 'first ${fake({ output: { ok: 1 } })}' }\n  - { id: two, type: agent, prompt: 'second ${fake({ output: { ok: 2 } })}' }\nedges: [one -> two]\n`);
  const srv = await chief.serve();
  try {
    const run = await srv.api("POST", "/api/runs", { workflow: "two", inputs: {} });
    const id = run.body.run.id;
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run?.status, { timeout: 30_000 }).toBe("completed");
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoRuns(page, srv.url);
    await expect(tid(page, "sidenav")).toBeVisible();
    await page.locator(`[data-testid="run-row-${id}"]`).click();
    await expect(tid(page, "node-tabs")).toBeVisible();
// The panel is ~850 px wide at this viewport.
    const inside = await page.evaluate(() => {
      const strip = document.querySelector('[data-testid="node-tabs"]')!;
      const panel = document.querySelector('[data-testid="run-panel"]')!;
      return {
        stripRight: Math.round(strip.getBoundingClientRect().right),
        panelRight: Math.round(panel.getBoundingClientRect().right),
        sideways: strip.scrollWidth > strip.clientWidth + 1,
      };
    });
    expect(inside.sideways, "the strip fits the panel").toBe(false);
    expect(inside.stripRight).toBeLessThanOrEqual(inside.panelRight + 1);
    await showStep(page, "two");
    expect(await rowsInView(page)).toEqual(["two"]);
  } finally {
    await srv.stop();
  }
});
