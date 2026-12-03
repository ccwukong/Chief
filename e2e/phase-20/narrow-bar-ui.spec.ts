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
      for (const id of ["wf-picker", "btn-new", "btn-run", "btn-import", "btn-export", "btn-clone"]) {
        const box = (await tid(id).boundingBox())!;
        expect(box, `${id} at ${width} px`).not.toBeNull();
        expect(box.y, `${id} at ${width} px: not above the window`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${id} at ${width} px: not past its right edge`).toBeLessThanOrEqual(width);
      }
      const inTopRow = await tid("page-bar").getByTestId("designer-bar").count();
      expect(inTopRow, `the bar is in the top row at ${width} px`).toBe(width >= 1280 ? 1 : 0);
      await tid("btn-import").click();
      await expect(tid("import-tab-yaml")).toBeVisible();
      await page.keyboard.press("Escape");
    }
  } finally {
    await srv.stop();
  }
});
