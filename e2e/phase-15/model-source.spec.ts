import { expect, test } from "../helpers";
import type { Page } from "@playwright/test";

/** Task 15.101, as the picker of 26.6 does it: the list names each CLI once, over its models. */
const tid = (page: Page, id: string) => page.getByTestId(id);

test("E15.101-1 a model picker says where its list comes from once, in the CLI's name", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1360, height: 1000 });
    await srv.api("POST", "/api/workflows/import", { yaml: "name: hint\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n" });

    // The harness fakes Claude Code; the other CLIs are absent, so they are not offered.
    for (const [at, testid] of [["settings", "setting-model"], ["designer/hint", "node-model"]]) {
      await page.goto(`${srv.url}/#/${at}`);
      if (testid === "node-model") await tid(page, "flow-node-a").click();
      await expect(tid(page, testid)).toHaveAttribute("data-loaded", "true");
      await tid(page, testid).click();
      const groups = tid(page, `${testid}-list`).getByRole("group");
      await expect(groups).toHaveCount(1);
      await expect(groups).toHaveAttribute("aria-label", "Claude Code");
      await expect(tid(page, `${testid}-option-claude-code-opus`)).not.toContainText("Claude Code");
    }
  } finally {
    await srv.stop();
  }
});
