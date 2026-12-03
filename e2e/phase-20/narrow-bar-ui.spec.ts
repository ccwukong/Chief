import { expect, fake, test } from "../helpers";

/** 20.11: the designer's bar stays in the window at every width, so its buttons can always be pressed. */

test("E20.11-1 at every window width the designer's bar is inside the window, on the top row only where it fits on one line", async ({ chief, page }) => {
  expect(chief.importWorkflow(`name: a-workflow-with-a-longish-name\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x ${fake({ output: { ok: true } })}' }\n`).code).toBe(0);
  const srv = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  try {
    for (const width of [1440, 1280, 1279, 1024, 900, 800]) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto(`${srv.url}/#/designer/a-workflow-with-a-longish-name`);
      await expect(tid("designer-status")).toContainText("Saved");
      // The bar moves between the top row and a row of its own as the width changes; it is measured once it has moved
      // (a measurement does not wait, and caught it mid-move on a loaded machine).
      await expect(tid("page-bar").getByTestId("designer-bar"), `the bar is in the top row at ${width} px`).toHaveCount(width >= 1280 ? 1 : 0);
      for (const id of ["wf-picker", "btn-new", "btn-run", "btn-import", "btn-export", "btn-clone"]) {
        await expect(tid(id)).toBeVisible();
        const box = (await tid(id).boundingBox())!;
        expect(box, `${id} at ${width} px`).not.toBeNull();
        expect(box.y, `${id} at ${width} px: not above the window`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${id} at ${width} px: not past its right edge`).toBeLessThanOrEqual(width);
      }
      await tid("btn-import").click();
      await expect(tid("import-tab-yaml")).toBeVisible();
      await page.keyboard.press("Escape");
    }

    // Chief bot's panel takes a third of the window: the bar leaves the top row while it would not fit, and comes back
    // when the panel closes (it once ran past the window's edge at 1440 px with the panel open).
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${srv.url}/#/designer/a-workflow-with-a-longish-name`);
    await expect(tid("designer-status")).toContainText("Saved");
    await expect(tid("page-bar").getByTestId("designer-bar")).toHaveCount(1);
    await tid("nav-assistant").click();
    await expect(tid("page-bar").getByTestId("designer-bar"), "not in the top row beside the panel").toHaveCount(0);
    for (const id of ["wf-picker", "btn-new", "btn-run", "btn-import", "btn-export", "btn-clone"]) {
      await expect(tid(id)).toBeVisible();
      const box = (await tid(id).boundingBox())!;
      expect(box.y, `${id} with the panel open: not above the window`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${id} with the panel open: not past its right edge`).toBeLessThanOrEqual(1440);
    }
    await tid("assistant-close").click();
    await expect(tid("page-bar").getByTestId("designer-bar"), "back in the top row").toHaveCount(1);
  } finally {
    await srv.stop();
  }
});
