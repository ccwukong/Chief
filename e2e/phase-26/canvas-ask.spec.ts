import type { Page } from "@playwright/test";
import { expect, fake, test } from "../helpers";

/** Task 26.9: the designer's ask box is on the canvas and takes nothing from the settings panel. */
const tid = (page: Page, id: string) => page.getByTestId(id);

test("E26.9-1 on a laptop screen the ask box stays on the canvas, opens there, and goes back to one line", async ({ chief, page }) => {
  chief.importWorkflow("name: roomy\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n");
  const srv = await chief.serve();
  const box = async (id: string) => (await tid(page, id).boundingBox())!;
  const onCanvas = async (height: number) => {
    const canvas = await box("canvas"), side = await box("side-panel"), ask = await box("assistant-panel");
    expect(side.y + side.height, "the panel reaches the foot of the window").toBeGreaterThan(height - 2);
    expect(ask.x + ask.width, "beside the panel, not over it").toBeLessThanOrEqual(side.x);
    expect(ask.x).toBeGreaterThanOrEqual(canvas.x);
    expect(ask.y).toBeGreaterThanOrEqual(canvas.y);
    expect(ask.y + ask.height).toBeLessThanOrEqual(canvas.y + canvas.height);
    return ask;
  };
  try {
    for (const [width, height] of [[1440, 790], [1280, 720]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.url}/#/designer/roomy`);
      await tid(page, "flow-node-a").click();
      await expect(tid(page, "side-panel")).toBeVisible();
      expect((await onCanvas(height)).height, "one line").toBeLessThan(52);
      const zoom = (await page.locator(".react-flow__controls").boundingBox())!;
      expect((await box("assistant-panel")).x, "clear of the zoom buttons").toBeGreaterThanOrEqual(zoom.x + zoom.width);

      await tid(page, "assistant-question").click();
      await expect(tid(page, "assistant-suggestion-0")).toBeVisible();
      await onCanvas(height);
      await tid(page, "assistant-question").fill("half a thought");
      await tid(page, "flow-node-a").click({ position: { x: 20, y: 12 } });
      await expect(tid(page, "assistant-suggestion-0")).toHaveCount(0);
      await expect(tid(page, "assistant-question"), "what was typed is kept").toHaveValue("half a thought");
      expect((await onCanvas(height)).height).toBeLessThan(52);
    }

    // An answer opens over the canvas, stays while a step is looked at, and is one press away once hidden.
    await tid(page, "assistant-question").fill(`explain ${fake({ text: "It looks at x. ".repeat(60) })}`);
    await tid(page, "assistant-question").press("Enter");
    await expect(tid(page, "assistant-turn-assistant")).toContainText("It looks at x.");
    await onCanvas(720);
    await tid(page, "flow-node-a").click({ position: { x: 20, y: 12 } });
    await expect(tid(page, "assistant-turn-assistant")).toBeVisible();
    await tid(page, "assistant-close").click();
    await expect(tid(page, "assistant-turn-assistant")).toHaveCount(0);
    expect((await onCanvas(720)).height).toBeLessThan(52);
    await tid(page, "assistant-unfold").click();
    await expect(tid(page, "assistant-turn-assistant")).toBeVisible();
    await tid(page, "assistant-question").press("Escape");
    await expect(tid(page, "assistant-turn-assistant")).toHaveCount(0);

    await page.setViewportSize({ width: 375, height: 760 });
    await tid(page, "assistant-question").click();
    const ask = await box("assistant-panel");
    expect(ask.x + ask.width).toBeLessThanOrEqual(375);
    expect(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { await srv.stop(); }
});
