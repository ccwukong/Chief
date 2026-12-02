import { expect, fake, test } from "../helpers";
import type { Page } from "@playwright/test";

/** Task 15.106: chief bot writes schedules — create with JSON inputs, change and delete by `#id`. */
const tid = (page: Page, id: string) => page.getByTestId(id);

/** A reply with one fenced `chief-schedule` block. */
const withSchedule = (text: string, block: unknown) => `${text}\n\n\`\`\`chief-schedule\n${JSON.stringify(block)}\n\`\`\`\n`;

test("E15.106-1 chief bot creates a schedule with the inputs in a sentence, changes it by #id, and deletes it", async ({ chief, page }) => {
// `team` has no default, so a schedule for this workflow must carry it.
  chief.importWorkflow("name: em-daily-operation\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'collect for {{inputs.team}}' }\n");
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 950 });
// Each question on a fresh conversation: a follow-up resumes the CLI session, which the fake answers from its turn list.
    const ask = async (question: string) => {
      await srv.api("DELETE", "/api/assistant");
      return srv.api("POST", "/api/assistant", { question });
    };

    const created = await ask(`schedule em-daily-operation every weekday at 10am for the payments team ${fake({ text: withSchedule("Scheduled.", { action: "create", workflow: "em-daily-operation", cron: "0 10 * * 1-5", inputs: { team: "payments" } }) })}`);
    expect(created.status).toBe(200);
    const made = (created.body.conversation as any[]).at(-1).meta;
    expect(made.schedule_error, "chief accepted it").toBeNull();
    expect(made.schedule).toMatchObject({ action: "create", workflow: "em-daily-operation", cron: "0 10 * * 1-5", inputs: { team: "payments" } });
    expect(made.schedule.id, "and it has the id the answer shows").toBe(1);
    expect(made.schedule.description, "the time in words, for the person to check at a glance").toContain("every weekday at 10:00");
    const rows = (await srv.api("GET", "/api/schedules")).body as any[];
    expect(rows.map((s) => ({ cron: s.cron, inputs: s.inputs }))).toEqual([{ cron: "0 10 * * 1-5", inputs: { team: "payments" } }]);

    const missing = await ask(`schedule em-daily-operation every day at 6 ${fake({ text: withSchedule("Scheduled.", { action: "create", workflow: "em-daily-operation", cron: "0 6 * * *", inputs: {} }) })}`);
    const refused = (missing.body.conversation as any[]).at(-1).meta;
    expect(refused.schedule, "nothing was written").toBeNull();
    expect(refused.schedule_error).toContain("team");
    expect((await srv.api("GET", "/api/schedules")).body.length, "still one schedule").toBe(1);

    const moved = await ask(`move #1 to 18:30 ${fake({ text: withSchedule("Moved.", { action: "update", id: 1, cron: "30 18 * * 1-5" }) })}`);
    expect((moved.body.conversation as any[]).at(-1).meta.schedule).toMatchObject({ action: "update", id: 1, cron: "30 18 * * 1-5" });
    expect((await srv.api("GET", "/api/schedules")).body[0].cron).toBe("30 18 * * 1-5");

    const paused = await ask(`pause #1 ${fake({ text: withSchedule("Paused.", { action: "update", id: 1, enabled: false }) })}`);
    expect((paused.body.conversation as any[]).at(-1).meta.schedule).toMatchObject({ action: "update", id: 1, enabled: false });
    const off = (await srv.api("GET", "/api/schedules")).body[0];
    expect(off.enabled).toBe(false);
    expect(off.cron, "the expression is untouched").toBe("30 18 * * 1-5");

    const gone = await ask(`remove #1 ${fake({ text: withSchedule("Removed.", { action: "delete", id: 1 }) })}`);
    const removed = (gone.body.conversation as any[]).at(-1).meta;
    expect(removed.schedule_error).toBeNull();
    expect(removed.schedule).toMatchObject({ action: "delete", id: 1, cron: "30 18 * * 1-5", inputs: { team: "payments" } });
    expect((await srv.api("GET", "/api/schedules")).body).toEqual([]);

    const again = await ask(`schedule em-daily-operation every weekday at 10am for the payments team ${fake({ text: withSchedule("Scheduled.", { action: "create", workflow: "em-daily-operation", cron: "0 10 * * 1-5", inputs: { team: "payments" } }) })}`);
    expect(again.status).toBe(200);
    await page.goto(`${srv.url}/#/schedules`);
    await expect(tid(page, "schedule-row-2")).toBeVisible();
    await expect(tid(page, "schedule-id-2")).toHaveText("#2");
    await expect(tid(page, "schedule-cron-2")).toHaveValue("0 10 * * 1-5");
    await expect(tid(page, "schedule-inputs-summary-2")).toHaveText("team: payments");
    await page.goto(`${srv.url}/#/runs`);
    await tid(page, "nav-assistant").click();
    await expect(tid(page, "assistant-panel")).toBeVisible();
    const line = page.locator('[data-testid="assistant-schedule"]').last();
    await expect(line).toHaveAttribute("data-action", "create");
    await expect(line).toContainText("#2");
  } finally {
    await srv.stop();
  }
});

test("E15.106-2 a delete is shown as an amber line naming what went, and never as a change that left something behind", async ({ chief, page }) => {
  chief.importWorkflow("name: nightly\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n");
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 950 });
    expect((await srv.api("POST", "/api/schedules", { workflow: "nightly", cron: "0 2 * * *" })).status).toBe(201);

// Fresh conversation per question, as in E15.106-1.
    const ask = async (question: string) => { await srv.api("DELETE", "/api/assistant"); return srv.api("POST", "/api/assistant", { question }); };
    const wrong = await ask(`remove #1 ${fake({ text: withSchedule("Removed.", { action: "delete", id: 1, cron: "0 3 * * *" }) })}`);
    const bad = (wrong.body.conversation as any[]).at(-1).meta;
    expect(bad.schedule).toBeNull();
    expect(bad.schedule_error).toContain("only `id`");
    expect((await srv.api("GET", "/api/schedules")).body.length, "nothing was removed").toBe(1);

    const ok = await ask(`remove #1 ${fake({ text: withSchedule("Removed.", { action: "delete", id: 1 }) })}`);
    expect((ok.body.conversation as any[]).at(-1).meta.schedule).toMatchObject({ action: "delete", id: 1 });
    await page.goto(`${srv.url}/#/runs`);
    await tid(page, "nav-assistant").click();
    const line = page.locator('[data-testid="assistant-schedule"]').last();
    await expect(line).toHaveAttribute("data-action", "delete");
    await expect(line).toContainText("Removed schedule #1 of nightly");
    await expect(line).toContainText("To bring it back");
    await expect(line).toContainText("0 2 * * *");
// Chromium reports these tokens as `oklch`: amber's hue is ~91°, teal's ~180°.
    const tone = await line.evaluate((el) => getComputedStyle(el).borderTopColor);
    const hue = Number(tone.match(/oklch\([\d.]+\s+[\d.]+\s+([\d.]+)/)?.[1] ?? NaN);
    expect(hue, `an amber border, not teal (${tone})`).toBeGreaterThan(60);
    expect(hue).toBeLessThan(120);
    await expect(line.locator("a"), "and no 'it is on the Schedules page' link").toHaveCount(0);
  } finally {
    await srv.stop();
  }
});
