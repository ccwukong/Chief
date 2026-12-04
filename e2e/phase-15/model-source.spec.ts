import { expect, test } from "../helpers";
import type { Locator, Page } from "@playwright/test";

/** Task 15.101: one "from …" line under a model picker, in the CLI's own name. */
const tid = (page: Page, id: string) => page.getByTestId(id);

/** Leaf "from …" lines in the field's whole box, not just its `<label>` (Settings keeps its hint outside it). */
const sourceLines = (box: Locator) => box.evaluate((el) =>
  [...el.querySelectorAll("*")]
    .filter((n) => n.children.length === 0 && /^from /.test((n.textContent ?? "").trim()))
    .map((n) => (n.textContent ?? "").trim()));

test("E15.101-1 a model picker says where its list comes from once, in the CLI's name", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1360, height: 1000 });

// The harness fakes Claude Code; the other CLIs are absent.
    await srv.api("PUT", "/api/settings", { "assistant-adapter": "claude-code" });
    await page.goto(`${srv.url}/#/settings/bot`);
    await expect(tid(page, "setting-bot-model")).toHaveAttribute("data-loaded", "true");
    const settingsField = tid(page, "setting-bot-model-field");
    await expect.poll(() => sourceLines(settingsField)).toEqual(["from Claude Code"]);

    await tid(page, "setting-bot-adapter").selectOption("auto");
    await expect(tid(page, "bot-model-hint")).toContainText("Following the page");
    await expect.poll(() => sourceLines(settingsField)).toEqual([]);
    await expect.poll(async () => (await settingsField.textContent())?.match(/from /g)?.length).toBe(1);

    await srv.api("POST", "/api/workflows/import", { yaml: "name: hint\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n" });
    await page.goto(`${srv.url}/#/designer/hint`);
    await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
    await tid(page, "flow-node-a").click();
    await expect(tid(page, "node-model")).toHaveAttribute("data-loaded", "true");
    await expect.poll(() => sourceLines(page.locator('label:has([data-testid="node-model"])'))).toEqual(["from Claude Code"]);
  } finally {
    await srv.stop();
  }
});
