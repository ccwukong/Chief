import { expect, test } from "../helpers";
import type { Page } from "@playwright/test";

/** Task 15.107: a suggestion wraps inside the panel instead of overflowing it. */
const tid = (page: Page, id: string) => page.getByTestId(id);

const suggestions = (page: Page) => page.evaluate(() => {
  const panel = document.getElementById("assistant-panel")!.getBoundingClientRect();
  return [...document.querySelectorAll('[data-testid^="assistant-suggestion-"]')].map((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      text: (el.textContent ?? "").trim(),
      w: Math.round(r.width), h: Math.round(r.height),
      right: Math.round(r.right),
      panelRight: Math.round(panel.right), panelLeft: Math.round(panel.left),
      wrap: cs.whiteSpace,
    };
  });
});

test("E15.107-1 a suggestion wraps inside the panel, and the long ones take two lines", async ({ chief, page }) => {
  chief.importWorkflow("name: roomy\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n");
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1200, height: 850 });
    await page.goto(`${srv.url}/#/designer/roomy`);
    await expect(tid(page, "sidenav")).toBeVisible();
    if (!(await tid(page, "assistant-panel").isVisible().catch(() => false))) await tid(page, "nav-assistant").click();
    await expect(tid(page, "assistant-suggestion-0")).toBeVisible();

    const list = await suggestions(page);
    expect(list.length, "the designer's suggestions are the long ones").toBeGreaterThan(2);
    for (const s of list) {
      expect(s.wrap, `"${s.text}" may wrap`).toBe("normal");
      expect(s.right, `"${s.text}" ends inside the panel`).toBeLessThanOrEqual(s.panelRight);
      expect(s.w + 8, `"${s.text}" leaves room on both sides`).toBeLessThanOrEqual(s.panelRight - s.panelLeft + 1);
    }
// A wrapped pill is taller than the shortest (one-line) one.
    const oneLine = Math.min(...list.map((s) => s.h));
    const longest = list.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    expect(longest.h, `"${longest.text}" wraps onto a second line`).toBeGreaterThan(oneLine);
    expect(longest.h, "and no more than a couple of lines").toBeLessThan(oneLine * 3);

    expect(await page.evaluate(() => { const p = document.getElementById("assistant-panel")!; return p.scrollWidth > p.clientWidth + 1; })).toBe(false);
    await page.setViewportSize({ width: 375, height: 700 });
    await page.waitForTimeout(300);
    for (const s of await suggestions(page)) {
      expect(s.right, `"${s.text}" fits a phone`).toBeLessThanOrEqual(375);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  } finally {
    await srv.stop();
  }
});
