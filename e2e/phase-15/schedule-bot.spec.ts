import { expect, fake, roomyLayout, test, openBot } from "../helpers";

/** Task 15.32: chief bot writes a schedule via a fenced `chief-schedule` block. */

const block = (tag: string, v: unknown) => "```" + tag + "\n" + JSON.stringify(v, null, 2) + "\n```";
const DAILY = { name: "daily", nodes: [{ id: "a", type: "agent", prompt: "A" }], edges: [] };
const imported = "name: daily\nnodes:\n  - { id: a, type: agent, prompt: 'A' }\n";
const schedules = async (s: any) => (await s.api("GET", "/api/schedules")).body;

test("E15.32-1 the assistant schedules the workflow on the canvas, through the same check the form gets", async ({ chief }) => {
  const s = await chief.serve();
  try {
    chief.importWorkflow(imported);
    const q = `every weekday at 9am ${fake({ text: `Scheduled it: every weekday at 09:00.\n\n${block("chief-schedule", { action: "create", cron: "0 9 * * 1-5" })}` })}`;
    const a = await s.api("POST", "/api/assistant", { question: q, workflow: { definition: DAILY } });

    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ answer: "Scheduled it: every weekday at 09:00.", schedule_error: null, change: null });
    expect(a.body.schedule).toMatchObject({ action: "create", workflow: "daily", cron: "0 9 * * 1-5" });
    expect(a.body.schedule.id).toBeGreaterThan(0);
    expect(a.body.schedule.description).toContain("09:00");
    expect(a.body.schedule.description).toContain("next");
    expect(a.body.conversation.at(-1).meta.schedule).toMatchObject({ id: a.body.schedule.id });

    expect(await schedules(s)).toMatchObject([{ id: a.body.schedule.id, workflow_name: "daily", cron: "0 9 * * 1-5", enabled: true }]);

    const prompt = chief.calls().at(-1)!.prompt;
    expect(prompt).toContain("## Schedules");
    expect(prompt).toContain("## Schedules of this workflow");
    expect(prompt).toContain("None.");
    expect(a.body.answer).not.toContain("chief-schedule");
  } finally {
    await s.stop();
  }
});

test("E15.32-2 an expression chief will not accept is refused once, corrected in the same session, and only the correction is written", async ({ chief }) => {
  const s = await chief.serve();
  try {
    chief.importWorkflow(imported);
    const q = `at 9 ${fake(
      { text: `Scheduling it.\n\n${block("chief-schedule", { action: "create", cron: "0 99 * * *" })}` },
      { text: `My mistake.\n\n${block("chief-schedule", { action: "create", cron: "0 9 * * *" })}` },
    )}`;
    const a = await s.api("POST", "/api/assistant", { question: q, workflow: { definition: DAILY } });

    expect(a.body).toMatchObject({ answer: "My mistake.", schedule_error: null, cost_usd: 0.02 });
    expect(a.body.schedule).toMatchObject({ cron: "0 9 * * *" });
    const fix = chief.calls().at(-1)!;
    expect(fix.prompt).toContain("Chief did not accept that");
    expect(fix.prompt).toContain("invalid cron expression");
    expect(fix.prompt).toContain("chief-schedule block");
    const rows = await schedules(s);
    expect(rows).toMatchObject([{ cron: "0 9 * * *" }]);
    expect(rows.length).toBe(1);
  } finally {
    await s.stop();
  }
});

test("E15.32-3 a schedule that is still wrong writes nothing, and the reply says why", async ({ chief }) => {
  const s = await chief.serve();
  try {
    chief.importWorkflow(imported);
// Four fields, twice: the correction is refused as well.
    const q = `every day ${fake(
      { text: `Scheduling it.\n\n${block("chief-schedule", { action: "create", cron: "0 9 * *" })}` },
      { text: `${block("chief-schedule", { action: "create", cron: "0 9 * *" })}` },
    )}`;
    const a = await s.api("POST", "/api/assistant", { question: q, workflow: { definition: DAILY } });

    expect(a.body.schedule).toBeNull();
    expect(a.body.schedule_error).toContain("5 fields");
    expect(await schedules(s)).toEqual([]);
  } finally {
    await s.stop();
  }
});

test("E15.32-4 an existing schedule is changed by id, and one belonging to another workflow is refused", async ({ chief }) => {
  const s = await chief.serve();
  try {
    chief.importWorkflow(imported);
    chief.importWorkflow("name: other\nnodes:\n  - { id: b, type: agent, prompt: 'B' }\n");
    const mine = (await s.api("POST", "/api/schedules", { workflow: "daily", cron: "0 9 * * *" })).body;
    const theirs = (await s.api("POST", "/api/schedules", { workflow: "other", cron: "0 8 * * *" })).body;

    const a = await s.api("POST", "/api/assistant", { question: `pause the daily one ${fake({ text: `Paused it.\n\n${block("chief-schedule", { action: "update", id: mine.id, enabled: false })}` })}`, workflow: { definition: DAILY } });
    expect(a.body).toMatchObject({ answer: "Paused it.", schedule_error: null });
    expect(a.body.schedule).toMatchObject({ action: "update", id: mine.id, workflow: "daily", enabled: false });
    expect((await schedules(s)).find((r: any) => r.id === mine.id).enabled).toBe(false);
    const prompt = chief.calls().at(-1)!.prompt;
    expect(prompt).toContain(`#${mine.id}: \`0 9 * * *\``);
    expect(prompt).toContain("enabled");

// Clear the conversation so the second question gets a fresh prompt.
    await s.api("DELETE", "/api/assistant");
    const b = await s.api("POST", "/api/assistant", { question: `pause ${theirs.id} ${fake({ text: `Done.\n\n${block("chief-schedule", { action: "update", id: theirs.id, enabled: false })}` })}`, workflow: { definition: DAILY } });
    expect(b.body.schedule).toBeNull();
    expect(b.body.schedule_error).toContain(`belongs to "other"`);
    expect((await schedules(s)).find((r: any) => r.id === theirs.id).enabled).toBe(true);
  } finally {
    await s.stop();
  }
});

test("E15.32-5 the chatbox writes it: asked in the designer, the panel says what was scheduled and the Schedules page has it", async ({ chief, page }) => {
  chief.importWorkflow(imported);
  const srv = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  try {
    await roomyLayout(srv);
    await page.goto(`${srv.url}/#/designer/daily`);
    await openBot(page);
    await expect(tid("assistant-panel")).toHaveAttribute("data-designing", "daily");

    await tid("assistant-question").fill(`run this every weekday at 9am ${fake({ text: `Scheduled it for every weekday at 09:00.\n\n${block("chief-schedule", { action: "create", cron: "0 9 * * 1-5" })}` })}`);
    await tid("assistant-send").click();

    await expect(tid("assistant-turn-assistant")).toContainText("every weekday at 09:00");
    await expect(tid("assistant-turn-assistant")).not.toContainText("chief-schedule");
    const card = tid("assistant-schedule");
    await expect(card).toHaveAttribute("data-action", "create");
    await expect(card).toContainText("Scheduled daily");
    await expect(card).toContainText("09:00");
    await expect(tid("assistant-schedule-error")).toHaveCount(0);

    await page.goto(`${srv.url}/#/schedules`);
    const row = page.locator('[data-testid^="schedule-row-"]').first();
    await expect(row).toBeVisible();
    await expect(row).toContainText("daily");
    await expect(row).toContainText("09:00");
  } finally {
    await srv.stop();
  }
});

test("E15.32-6 asked from the panel that is not the designer, it schedules the workflow it names — the case a person actually hits", async ({ chief }) => {
  const s = await chief.serve();
  try {
    chief.importWorkflow(imported);
    chief.importWorkflow("name: other\nnodes:\n  - { id: b, type: agent, prompt: 'B' }\n");
    const old = (await s.api("POST", "/api/schedules", { workflow: "other", cron: "0 8 * * *" })).body;

// No `workflow` in the request: the panel is open outside the designer.
    const a = await s.api("POST", "/api/assistant", { question: `schedule the daily workflow every weekday at 9am ${fake({ text: `Scheduled it.\n\n${block("chief-schedule", { action: "create", workflow: "daily", cron: "0 9 * * 1-5" })}` })}` });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ answer: "Scheduled it.", schedule_error: null, change: null, workflow: null });
    expect(a.body.schedule).toMatchObject({ action: "create", workflow: "daily", cron: "0 9 * * 1-5" });
    const prompt = chief.calls().at(-1)!.prompt;
    expect(prompt).toContain("## Schedules");
    expect(prompt).toContain(`#${old.id}: \`0 8 * * *\``);
    expect(prompt).toContain("other");

    await s.api("DELETE", "/api/assistant");
    const b = await s.api("POST", "/api/assistant", { question: `schedule it ${fake({ text: `Done.\n\n${block("chief-schedule", { action: "create", cron: "0 6 * * *" })}` })}` });
    expect(b.body.schedule).toBeNull();
    expect(b.body.schedule_error).toContain("say which workflow");
    expect((await schedules(s)).length).toBe(2);
  } finally {
    await s.stop();
  }
});
