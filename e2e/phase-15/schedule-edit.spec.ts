import { expect, test } from "../helpers";
import type { Page } from "@playwright/test";

/** Task 15.105: a schedule is edited in place (written on blur/Enter, Escape reverts) and shows a quotable `#id`. */
const tid = (page: Page, id: string) => page.getByTestId(id);

test("E15.105-1 WHEN and INPUTS are editable in place, and a refused value is not kept", async ({ chief, page }) => {
// `team` has no default, so a schedule without it is refused.
  chief.importWorkflow("name: em-daily-operation\nnodes:\n  - { id: a, type: agent, prompt: 'for {{inputs.team}}' }\n");
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 950 });
    expect((await srv.api("POST", "/api/schedules", { workflow: "em-daily-operation", cron: "0 10 * * 1-5", inputs: { team: "payments" } })).status).toBe(201);
    await page.goto(`${srv.url}/#/schedules`);
    await expect(tid(page, "schedule-row-1")).toBeVisible();

    await expect(tid(page, "schedule-id-1")).toHaveText("#1");
    await expect(tid(page, "schedule-id-1")).toHaveAttribute("title", /quote it to Chief bot/);
    await expect(tid(page, "schedule-row-1")).toHaveAttribute("data-schedule-id", "1");

    const cron = tid(page, "schedule-cron-1");
    await expect(cron).toHaveValue("0 10 * * 1-5");
    await expect(tid(page, "schedule-description-1")).toHaveText("every weekday at 10:00");
    await cron.fill("0 7 * * *");
    await cron.blur();
    await expect.poll(async () => (await srv.api("GET", "/api/schedules")).body[0].cron).toBe("0 7 * * *");
    await expect(tid(page, "schedule-description-1")).toHaveText("every day at 07:00");
    await expect(tid(page, "schedule-row-1"), "one row, not a new schedule").toBeVisible();
    expect((await srv.api("GET", "/api/schedules")).body.length).toBe(1);

    await cron.fill("30 6 * * *");
    await cron.press("Enter");
    await expect.poll(async () => (await srv.api("GET", "/api/schedules")).body[0].cron).toBe("30 6 * * *");
    await cron.fill("0 0 * * *");
    await cron.press("Escape");
    await expect(cron).toHaveValue("30 6 * * *");
    expect((await srv.api("GET", "/api/schedules")).body[0].cron, "Escape saved nothing").toBe("30 6 * * *");

// Inputs use the run card's form (15.121); its fields save themselves.
    const inputs = tid(page, "schedule-inputs-summary-1");
    await expect(inputs).toHaveText("team: payments");
    await inputs.click();
    const field = tid(page, "schedule-inputs-1-team-input");
    await expect(field).toHaveValue("payments");
    await field.fill("platform");
    await expect.poll(async () => (await srv.api("GET", "/api/schedules")).body[0].inputs).toEqual({ team: "platform" });
    await tid(page, "schedule-inputs-1-view-json").click();
    const json = tid(page, "schedule-inputs-1");
    await json.fill('{"other":"x"}');
    await expect(tid(page, "schedule-inputs-error-1")).toContainText(/team/i);
    await expect.poll(async () => (await srv.api("GET", "/api/schedules")).body[0].inputs, "the refused value is not kept").toEqual({ team: "platform" });
    await json.fill('{"team":');
    await expect(tid(page, "schedule-inputs-1-problem")).toBeVisible();
    await expect.poll(async () => (await srv.api("GET", "/api/schedules")).body[0].inputs).toEqual({ team: "platform" });
    await json.fill('{"team":"payments"}');
    await tid(page, "schedule-inputs-done-1").click();
    await expect(tid(page, "schedule-inputs-summary-1")).toHaveText("team: payments");

    await cron.fill("not a cron");
    await cron.blur();
    await expect(tid(page, "schedule-cron-error-1")).toBeVisible();
    await expect(cron).toHaveValue("30 6 * * *");
    expect((await srv.api("GET", "/api/schedules")).body[0].cron).toBe("30 6 * * *");
  } finally {
    await srv.stop();
  }
});

test("E15.105-2 the page says chief bot can do this, and its button opens the panel", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 950 });
    await page.goto(`${srv.url}/#/schedules`);
    const hint = tid(page, "schedules-bot-hint");
    await expect(hint).toBeVisible();
    await expect(hint).toContainText("Chief bot");
    await expect(hint).toContainText("adds, changes, pauses and removes");
    await expect(hint).toContainText("#3");
    await expect(tid(page, "assistant-panel")).toHaveCount(0);
    await tid(page, "schedules-ask-bot").click();
    await expect(tid(page, "assistant-panel")).toBeVisible();
    await expect(tid(page, "assistant-context")).toBeVisible();
    await expect(page).toHaveURL(/#\/schedules$/);
  } finally {
    await srv.stop();
  }
});
