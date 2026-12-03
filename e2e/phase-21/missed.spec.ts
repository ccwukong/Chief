import { expect, fake, test } from "../helpers";

/** 21.1: a schedule missed while Chief was not running can run once when it is back. */
const WF = `name: tick\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'tick ${fake({ output: { ok: true } })}' }\n`;
const pad = (n: number) => String(n).padStart(2, "0");
/** Local `YYYY-MM-DDTHH:MM:SS`, the form CHIEF_SCHEDULER_NOW is read in. */
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const key = (d: Date) => local(d).slice(0, 16);
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("E21.1-1 a catch-up schedule fires once for the latest occurrence it missed, within seven days and after it was made; skip lets it pass", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  // Nine days from now, at 10:00:20 local: what Chief sees when it is started again.
  const later = new Date(); later.setDate(later.getDate() + 9); later.setHours(10, 0, 20, 0);
  const day = (d: Date) => `${d.getDate()} ${d.getMonth() + 1}`;
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  const add = (cron: string, missed?: string) => chief.run(["schedule", "add", "tick", cron, ...(missed ? ["--missed", missed] : []), "--json"]);
  expect(add(`0 9 ${day(later)} *`, "catch-up").json().missed).toBe("catch-up");      // 1: missed once, at 09:00 today+9
  expect(add(`0 9 ${day(later)} *`).json().missed).toBe("skip");                        // 2: the same, skip
  expect(add("30 9 * * *", "catch-up").code).toBe(0);                                   // 3: missed every day
  expect(add(`0 9 ${day(tomorrow)} *`, "catch-up").code).toBe(0);                       // 4: only occurrence 8 days back
  const bad = chief.run(["schedule", "add", "tick", "0 9 * * *", "--missed", "later"]);
  expect(bad.code).toBe(1);
  expect(bad.stderr).toContain('missed must be "skip" or "catch-up"');
  expect(chief.run(["schedule", "list"]).stdout).toMatch(/MISSED[\s\S]*catch-up[\s\S]*skip/);

  const s = await chief.serve({ env: { CHIEF_SCHEDULER_NOW: local(later), CHIEF_SCHEDULER_TICK_MS: "100" } });
  try {
    await chief.until(async () => (await s.api("GET", "/api/runs")).body.filter((r: any) => r.status === "completed").length === 2);
    await settle(600); // several more ticks
    const runs = (await s.api("GET", "/api/runs")).body;
    expect(runs, "one run each for schedules 1 and 3, and none again").toHaveLength(2);
    const fired: Record<number, any> = {};
    for (const r of runs) {
      const ev = (await s.api("GET", `/api/runs/${r.id}/events?format=json`)).body.find((e: any) => e.type === "scheduled").payload;
      fired[ev.schedule_id] = ev;
    }
    const at = (h: number, m: number) => { const d = new Date(later); d.setHours(h, m, 0, 0); return key(d); };
    expect(fired[1]).toEqual({ schedule_id: 1, cron: `0 9 ${day(later)} *`, caught_up: true, due: at(9, 0) });
    expect(fired[3], "three or more missed: one run, for the latest").toEqual({ schedule_id: 3, cron: "30 9 * * *", caught_up: true, due: at(9, 30) });
    const sched = (await s.api("GET", "/api/schedules")).body;
    expect(sched.map((x: any) => x.last_run_at)).toEqual([at(9, 0), null, at(9, 30), null]);
    expect(sched.map((x: any) => x.missed)).toEqual(["catch-up", "skip", "catch-up", "catch-up"]);
  } finally { await s.stop(); }

  // An occurrence before the schedule existed is not a miss.
  const before = new Date(Date.now() - 2 * 60_000);
  chief.run(["schedule", "rm", "1"]); chief.run(["schedule", "rm", "3"]);
  expect(add(`${before.getMinutes()} ${before.getHours()} ${day(before)} *`, "catch-up").code).toBe(0);
  const s2 = await chief.serve({ env: { CHIEF_SCHEDULER_NOW: local(new Date(Date.now() + 60 * 60_000)), CHIEF_SCHEDULER_TICK_MS: "100" } });
  try {
    await settle(800);
    expect((await s2.api("GET", "/api/runs")).body).toHaveLength(2);
  } finally { await s2.stop(); }

  // `schedule set` changes it either way.
  expect(chief.run(["schedule", "set", "2", "--missed", "catch-up", "--json"]).json().missed).toBe("catch-up");
  expect(chief.run(["schedule", "set", "2", "--missed", "skip", "--json"]).json().missed).toBe("skip");
  expect(chief.run(["schedule", "set", "2"]).stderr).toContain("--missed skip|catch-up");
});

test("E21.1-2 Schedules: Catch up if missed on a new schedule and on a row, saved without a Save button", async ({ chief, page }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const srv = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  const rows = async () => (await srv.api("GET", "/api/schedules")).body as any[];
  try {
    await page.goto(`${srv.url}/#/schedules`);
    await tid("schedule-cron").fill("0 9 * * 1");
    await tid("schedule-missed").click();
    await tid("schedule-add").click();
    await expect.poll(async () => (await rows()).map((r) => r.missed)).toEqual(["catch-up"]);
    await expect(tid("schedule-missed"), "the form is clear for the next one").not.toBeChecked();
    await expect(tid("schedule-missed-1")).toBeChecked();
    await tid("schedule-missed-1").click();
    await expect.poll(async () => (await rows())[0].missed).toBe("skip");
    await expect(tid("schedule-missed-1")).not.toBeChecked();
    await tid("schedule-missed-1").click();
    await expect.poll(async () => (await rows())[0].missed).toBe("catch-up");
    await expect(page.getByRole("button", { name: /^save$/i })).toHaveCount(0);
  } finally { await srv.stop(); }
});

test("E21.1-3 Chief bot's chief-schedule block can ask for catch-up, and anything else is refused", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const block = (b: unknown) => `Scheduled.\n\n\`\`\`chief-schedule\n${JSON.stringify(b)}\n\`\`\`\n`;
  const srv = await chief.serve();
  try {
    const ask = async (question: string) => { await srv.api("DELETE", "/api/assistant"); return srv.api("POST", "/api/assistant", { question }); };
    const made = (await ask(`digest every monday, even if I was away ${fake({ text: block({ action: "create", workflow: "tick", cron: "0 9 * * 1", missed: "catch-up" }) })}`)).body.conversation.at(-1).meta;
    expect(made.schedule_error).toBeNull();
    expect(made.schedule.description).toContain("catching up if missed");
    expect((await srv.api("GET", "/api/schedules")).body.map((s: any) => s.missed)).toEqual(["catch-up"]);
    const refused = (await ask(`and later ${fake({ text: block({ action: "create", workflow: "tick", cron: "0 9 * * 2", missed: "later" }) })}`)).body.conversation.at(-1).meta;
    expect(refused.schedule).toBeNull();
    expect(refused.schedule_error).toContain('`missed` must be "skip" or "catch-up"');
    expect((await srv.api("GET", "/api/schedules")).body).toHaveLength(1);
  } finally { await srv.stop(); }
});
