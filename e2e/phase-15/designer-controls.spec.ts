import { expect, test } from "../helpers";
import type { Page } from "@playwright/test";

// Tasks 15.100 and 15.108.
const tid = (page: Page, id: string) => page.getByTestId(id);

const flowNode = (page: Page, id: string) => page.getByTestId(`flow-node-${id}`);

/** The panel is closed on a wide window until it is asked for, and the workflow's actions live in it. */
async function openPanel(page: Page) {
  if (!(await tid(page, "wf-settings").isVisible().catch(() => false))) await tid(page, "panel-toggle").click();
  await expect(tid(page, "wf-settings")).toBeVisible();
}

test("E15.100-1 the danger block is one button and a bin, there is no draft notice, and Agent CLI has no \"?\"", async ({ chief, page }) => {
  chief.importWorkflow("name: never-ran\nnodes:\n  - { id: a, type: gate, kind: approve, value: ok }\n");
  chief.importWorkflow("name: used\nnodes:\n  - { id: a, type: gate, kind: approve, value: ok }\n");
  chief.run(["run", "used"]);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1360, height: 950 });
    await page.goto(`${srv.url}/#/designer/never-ran`);
    await openPanel(page);

    const danger = tid(page, "wf-danger");
    await expect(danger).toContainText("Archive workflow");
    await expect(danger).not.toContainText("When this workflow is finished");
    await expect(tid(page, "wf-archive-note")).toHaveCount(0);
    await expect(tid(page, "wf-delete-note")).toHaveCount(0);
    await expect(tid(page, "wf-delete")).toHaveAttribute("aria-label", /^Delete/);
    await expect(tid(page, "wf-delete")).toBeEnabled();
    await expect(danger.locator("button")).toHaveCount(2);

    await tid(page, "wf-delete").click();
    await expect(tid(page, "delete-modal")).toBeVisible();
    await tid(page, "delete-no").click();
    await expect(tid(page, "delete-modal")).toHaveCount(0);
    expect((await srv.api("GET", "/api/workflows")).body.map((w: any) => w.name).sort()).toEqual(["never-ran", "used"]);

    await page.goto(`${srv.url}/#/designer/used`);
    await openPanel(page);
    await expect(tid(page, "wf-delete")).toBeDisabled();
    await expect(tid(page, "wf-delete")).toHaveAttribute("title", /1 run is kept in full/);
    await expect(tid(page, "wf-archive")).toHaveText("Archive workflow");

    // Fields whose label cannot explain them keep their "?".
    await expect(tid(page, "help-wf-agent")).toHaveCount(0);
    await expect(tid(page, "help-wf-base-dir")).toBeVisible();

    // A stored working copy is opened, and no notice appears above it.
    await srv.api("PUT", `/api/drafts/${encodeURIComponent("designer:used")}`, {
      value: { definition: { name: "used", nodes: [{ id: "a", type: "gate", kind: "approve", value: "ok" }] }, baseDir: null },
    });
    await page.reload();
    await expect(tid(page, "flow-node-a")).toBeVisible();
    await expect(tid(page, "draft-notice")).toHaveCount(0);
    await expect(tid(page, "draft-discard")).toHaveCount(0);
  } finally {
    await srv.stop();
  }
});

test("E15.108-1 a restored draft is on the canvas with no notice, and the draft is still kept", async ({ chief, page }) => {
  chief.importWorkflow("name: kept\nnodes:\n  - { id: a, type: agent, prompt: 'stored text' }\n");
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1360, height: 950 });
    // A working copy that differs from the stored workflow.
    await srv.api("PUT", `/api/drafts/${encodeURIComponent("designer:kept")}`, {
      value: { definition: { name: "kept", nodes: [{ id: "a", type: "agent", prompt: "" }] }, baseDir: null },
    });
    await page.goto(`${srv.url}/#/designer/kept`);
    await expect(tid(page, "flow-node-a")).toBeVisible();

    await flowNode(page, "a").click();
    await expect(tid(page, "node-prompt")).toHaveValue("");
    await expect(tid(page, "draft-notice")).toHaveCount(0);
    await expect(tid(page, "draft-discard")).toHaveCount(0);

    expect((await srv.api("GET", "/api/workflows/kept")).body.definition.nodes[0].prompt).toBe("stored text");
    await page.reload();
    await expect(tid(page, "flow-node-a")).toBeVisible();
    await flowNode(page, "a").click();
    await expect(tid(page, "node-prompt")).toHaveValue("");

    await tid(page, "node-prompt").fill("stored text");
    await expect(tid(page, "autosave-status")).toHaveAttribute("data-dirty", "false", { timeout: 15_000 });
    await expect.poll(async () => (await srv.api("GET", "/api/drafts")).body["designer:kept"]).toBeUndefined();
  } finally {
    await srv.stop();
  }
});
