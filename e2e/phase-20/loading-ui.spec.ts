import type { Page, Route } from "@playwright/test";
import { expect, fake, test } from "../helpers";

/**
 * 20.13: while a list is on its way, no page says there is nothing. Each request is held back until the page has been
 * looked at, then let through; only then may an empty list be called empty.
 */
async function holdBack(page: Page, pattern: string | RegExp) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(pattern, async (route: Route) => { await held; await route.continue(); });
  return release;
}

test("E20.13-2 while its list is on its way, no page says there is nothing: the bot's history, Schedules, Runs, the run record and the canvas", async ({ chief, page }) => {
  expect(chief.importWorkflow(`name: one\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'go ${fake({ output: { ok: true } })}' }\n`).code).toBe(0);
  expect(chief.run(["run", "one"]).code).toBe(0);
  const srv = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  try {
    // The canvas of a saved workflow, and the workflow menu, which asks for the list on the same first load.
    const releaseList = await holdBack(page, /\/api\/workflows(\?.*)?$/);
    let release = await holdBack(page, /\/api\/workflows\/one$/);
    await page.goto(`${srv.url}/#/designer/one`);
    await expect(tid("wf-picker")).toContainText("Loading workflows…");
    await expect(tid("wf-picker")).not.toContainText("No workflows yet");
    await expect(tid("canvas-loading")).toContainText("Loading one");
    await expect(tid("canvas-empty")).toHaveCount(0);
    releaseList();
    await tid("wf-picker").click();
    await expect(tid("wf-picker-option-one")).toBeVisible();
    await page.keyboard.press("Escape");
    release();
    await expect(tid("flow-node-a")).toBeVisible();
    await expect(tid("canvas-loading")).toHaveCount(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });

    await page.goto(`${srv.url}/#/schedules`);
    await expect(tid("wf-picker")).not.toContainText("No workflows yet");
    await tid("wf-picker").click();
    await expect(tid("wf-picker-option-one")).toBeVisible();
    await page.keyboard.press("Escape");

    // Runs uses the same menu, and does not say the list is empty once the workflows have arrived.
    await page.goto(`${srv.url}/#/runs`);
    await expect(tid("wf-picker")).toBeVisible();
    await expect(tid("wf-picker")).not.toContainText("No workflows yet");
    await expect(tid("workflows-panel")).toHaveCount(0);
    await tid("wf-picker").click();
    await expect(tid("wf-picker-option-one")).toBeVisible();
    await page.keyboard.press("Escape");

    // The run record.
    release = await holdBack(page, /\/api\/runs\/1\/transcript/);
    await page.goto(`${srv.url}/#/runs/1`);
    await expect(tid("replay-loading")).toBeVisible();
    await expect(page.getByText("Nothing recorded yet.")).toHaveCount(0);
    release();
    await expect(tid("replay-loading")).toHaveCount(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });

    // Chief bot's past conversations, from a fresh page: a change of `#/…` keeps the panel, and the list it read.
    release = await holdBack(page, /\/api\/assistant\/threads$/);
    await page.goto("about:blank");
    await page.goto(`${srv.url}/#/runs`);
    await tid("nav-assistant").click();
    await tid("assistant-history").click();
    await expect(tid("assistant-history-loading")).toBeVisible();
    await expect(tid("assistant-history-empty")).toHaveCount(0);
    release();
    await expect(tid("assistant-history-loading")).toHaveCount(0);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await srv.stop();
  }
});
