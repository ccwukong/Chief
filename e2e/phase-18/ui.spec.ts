import type { Page } from "@playwright/test";
import { expect, test } from "../helpers";

/** Phase 18 cases that need the page. */
const tid = (page: Page, id: string) => page.getByTestId(id);

test("E18.4-2 the Claude Code settings have a switch for the user's own settings, which saves itself and survives a refresh", async ({ chief, page }) => {
  const srv = await chief.serve();
  const settings = () => srv.api("GET", "/api/settings").then((r) => r.body);
  try {
    await page.goto(`${srv.url}/#/settings/agents`);
    await tid(page, "provider-claude-code").click();
    const box = tid(page, "setting-claude-code-user-settings");
    await expect(box, "on by default").toBeChecked();
    await expect(tid(page, "claude-user-settings")).toContainText("~/.claude/settings.json");
    await box.click();
    await expect(box).not.toBeChecked();
    await expect.poll(async () => (await settings())["claude-code.user-settings"]).toBe(false);

    await page.reload();
    await tid(page, "provider-claude-code").click();
    await expect(tid(page, "setting-claude-code-user-settings"), "the choice is kept").not.toBeChecked();

    // Only Claude Code has the switch: the other CLIs have no settings file chief can leave out.
    await tid(page, "provider-opencode").click();
    await expect(tid(page, "provider-settings")).toContainText("OpenCode settings");
    await expect(tid(page, "setting-claude-code-user-settings")).toHaveCount(0);
  } finally {
    await srv.stop();
  }
});
