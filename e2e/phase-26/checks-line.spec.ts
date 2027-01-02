import type { Page } from "@playwright/test";
import { expect, test } from "../helpers";

/** Task 26.11: what checking a workflow found is one line in the designer's panel. */
const tid = (page: Page, id: string) => page.getByTestId(id);

test("E26.11-1 the designer's checks are one line that opens, moves nothing when it arrives, and opens by itself on an error", async ({ chief, page }) => {
  chief.importWorkflow("name: two\nnodes:\n  - { id: a, type: agent, mcp: [nowhere], prompt: 'x' }\n  - { id: b, type: agent, mcp: [elsewhere], prompt: 'y' }\nedges: [a -> b]\n");
  const srv = await chief.serve();
  const top = async (id: string) => Math.round((await tid(page, id).boundingBox())!.y);
  try {
    await page.setViewportSize({ width: 1440, height: 790 });
    let answer = () => {};
    const held = new Promise<void>((r) => { answer = r; });
    await page.route("**/api/workflows/validate", async (r) => { await held; await r.continue(); });
    await page.goto(`${srv.url}/#/designer/two`);
    await tid(page, "flow-node-a").click();
    await expect(tid(page, "node-prompt")).toHaveValue("x");
    await expect(tid(page, "validation-wait")).toBeVisible();
    const before = await top("panel-tabs");
    answer();
    await expect(tid(page, "validation-summary")).toHaveText("2 problems on this machine");
    expect(await top("panel-tabs"), "nothing moves when the answer arrives").toBe(before);
    await expect(tid(page, "validation-details"), "folded").toHaveCount(0);

    await tid(page, "validation-toggle").click();
    await expect(tid(page, "validation-environment")).toContainText("nowhere");
    await expect(tid(page, "validation-estimates")).toContainText("a: ~");
    await tid(page, "validation-toggle").click();
    await expect(tid(page, "validation-details")).toHaveCount(0);

    // An error keeps the change from being saved, so it is not behind a press; once fixed, the line folds again.
    await tid(page, "node-prompt").fill("see {{nodes.ghost.output.x}}");
    await expect(tid(page, "validation-errors")).toContainText("ghost");
    await expect(tid(page, "validation-summary")).toContainText("1 error");
    await tid(page, "node-prompt").fill("fine");
    await expect(tid(page, "validation-summary")).toHaveText("2 problems on this machine");
    await expect(tid(page, "validation-details")).toHaveCount(0);

    await page.setViewportSize({ width: 375, height: 760 });
    await tid(page, "validation-toggle").click();
    await expect(tid(page, "validation-details")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 790 });
    await page.screenshot({ path: process.env.CHIEF_SHOT || test.info().outputPath("checks.png") });
  } finally { await srv.stop(); }
});
