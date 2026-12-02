import { expect, test } from "../helpers";

/** Task 15.99: one record on a run's page; chief's events are `system` rows in the replay. */
test("E15.99-1 a run's page has one record: chief's own events are in the replay, with what they reported", async ({ chief, page }) => {
  chief.importWorkflow("name: one-record\nnodes:\n  - { id: echo, type: agent, prompt: 'say hi' }\n");
  chief.run(["run", "one-record"]);
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/runs/1`);
    await expect(page.getByTestId("replay")).toBeVisible();

    await expect(page.getByTestId("event-log")).toHaveCount(0);
    await expect(page.locator('[data-testid="event-row"]')).toHaveCount(0);

    const kinds = await page.locator('[data-testid^="replay-row-"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.kind));
    expect(kinds).toEqual(expect.arrayContaining(["run_input", "run_started", "node_running", "node_completed", "run_completed"]));
    expect(kinds.indexOf("run_input")).toBeLessThan(kinds.indexOf("run_completed"));

    await page.locator('[data-testid^="replay-row-"][data-kind="node_completed"]').first().click();
    await expect(page.getByTestId("replay-kind")).toHaveText("node_completed");
    await expect(page.getByTestId("replay-content")).toContainText("attempt 1");
    await expect(page.getByTestId("replay-content")).toContainText("phase forward");

    await page.locator('[data-testid^="replay-row-"][data-kind="run_completed"]').first().click();
    await expect(page.getByTestId("replay-kind")).toHaveText("run_completed");
    await expect(page.getByTestId("replay-content")).toHaveCount(0);
  } finally {
    await srv.stop();
  }
});
