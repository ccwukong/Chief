import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chooseWorkflow, expect, fake, test } from "../helpers";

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
  expect(add(`0 9 ${day(later)} *`, "skip").json().missed).toBe("skip");                // 2: the same, skip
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

test("E21.1-2 Schedules: Catch up if missed, ticked for a new schedule (21.7) and changed on a row, saved without a Save button", async ({ chief, page }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const srv = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  const rows = async () => (await srv.api("GET", "/api/schedules")).body as any[];
  try {
    await page.goto(`${srv.url}/#/schedules`);
    await chooseWorkflow(page, "tick");
    await expect(tid("schedule-missed"), "a new schedule catches up unless unticked").toBeChecked();
    await tid("schedule-cron").fill("0 9 * * 1");
    await tid("schedule-add").click();
    await expect.poll(async () => (await rows()).map((r) => r.missed)).toEqual(["catch-up"]);
    // The form clears once Add's request returns: typing before then would be wiped.
    await expect(tid("schedule-cron")).toHaveValue("");
    await expect(tid("schedule-missed"), "the form is ticked again for the next one").toBeChecked();
    await tid("schedule-cron").fill("0 9 * * 2");
    await tid("schedule-missed").click();
    await tid("schedule-add").click();
    await expect.poll(async () => (await rows()).map((r) => r.missed).sort()).toEqual(["catch-up", "skip"]);
    await expect(tid("schedule-missed")).toBeChecked();
    await srv.api("DELETE", "/api/schedules/2");
    await page.reload();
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

test("E21.7-1 a new schedule catches up unless it says skip, from the CLI, the API and Chief bot", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  expect(chief.run(["schedule", "add", "tick", "0 9 * * 1", "--json"]).json().missed).toBe("catch-up");
  expect(chief.run(["schedule", "add", "tick", "0 9 * * 2", "--missed", "skip", "--json"]).json().missed).toBe("skip");
  const block = (b: unknown) => `Scheduled.\n\n\`\`\`chief-schedule\n${JSON.stringify(b)}\n\`\`\`\n`;
  const srv = await chief.serve();
  try {
    expect((await srv.api("POST", "/api/schedules", { workflow: "tick", cron: "0 9 * * 3", inputs: {} })).body.missed).toBe("catch-up");
    const ask = async (question: string) => { await srv.api("DELETE", "/api/assistant"); return (await srv.api("POST", "/api/assistant", { question })).body.conversation.at(-1).meta; };
    const plain = await ask(`every thursday ${fake({ text: block({ action: "create", workflow: "tick", cron: "0 9 * * 4" }) })}`);
    expect(plain.schedule_error).toBeNull();
    expect(plain.schedule.description).toContain("catching up if missed");
    const onTime = await ask(`a reminder on friday, only at nine ${fake({ text: block({ action: "create", workflow: "tick", cron: "0 9 * * 5", missed: "skip" }) })}`);
    expect(onTime.schedule.description).not.toContain("catching up");
    expect((await srv.api("GET", "/api/schedules")).body.map((s: any) => [s.cron, s.missed]).sort()).toEqual([
      ["0 9 * * 1", "catch-up"], ["0 9 * * 2", "skip"], ["0 9 * * 3", "catch-up"], ["0 9 * * 4", "catch-up"], ["0 9 * * 5", "skip"],
    ]);
  } finally { await srv.stop(); }
});

test("E21.7-2 a catch-up run notifies that it is catching up, and a catch-up schedule due this minute fires on time without one", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const ws = join(chief.dir, "ws");
  chief.run(["settings", "set", "workspace-dir", JSON.stringify(ws)]);
  chief.run(["settings", "set", "notify-command", JSON.stringify(`sh ${chief.file("notify.sh", "cat >> events.jsonl\necho >> events.jsonl\n")}`)]);
  const later = new Date(); later.setDate(later.getDate() + 2); later.setHours(10, 0, 20, 0);
  const day = (d: Date) => `${d.getDate()} ${d.getMonth() + 1}`;
  expect(chief.run(["schedule", "add", "tick", `0 9 ${day(later)} *`]).code).toBe(0);          // 1: missed at 09:00, catches up
  expect(chief.run(["schedule", "add", "tick", `0 10 ${day(later)} *`]).code).toBe(0);         // 2: due this minute, on time
  const s = await chief.serve({ env: { CHIEF_SCHEDULER_NOW: local(later), CHIEF_SCHEDULER_TICK_MS: "100" } });
  try {
    await chief.until(async () => (await s.api("GET", "/api/runs")).body.filter((r: any) => r.status === "completed").length === 2);
    await settle(400);
    const runs = (await s.api("GET", "/api/runs")).body;
    expect(runs).toHaveLength(2);
    const at = (h: number) => { const d = new Date(later); d.setHours(h, 0, 0, 0); return key(d); };
    const scheduled: Record<number, any> = {};
    for (const r of runs) scheduled[r.id] = (await s.api("GET", `/api/runs/${r.id}/events?format=json`)).body.find((e: any) => e.type === "scheduled").payload;
    const caught = runs.find((r: any) => scheduled[r.id].schedule_id === 1).id;
    const onTime = runs.find((r: any) => scheduled[r.id].schedule_id === 2).id;
    expect(scheduled[caught]).toEqual({ schedule_id: 1, cron: `0 9 ${day(later)} *`, caught_up: true, due: at(9) });
    expect(scheduled[onTime], "on time: no catching up").toEqual({ schedule_id: 2, cron: `0 10 ${day(later)} *` });

    const shown = readFileSync(join(chief.home, "..", "notify.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((n) => n.caught_up);
    expect(shown).toEqual([{ run: caught, caught_up: at(9), message: `tick run ${caught}: catching up ${at(9).replace("T", " ")}, missed while Chief was not running` }]);
    const file = join(ws, ".chief-notify", "events.jsonl");
    await chief.until(() => existsSync(file) && readFileSync(file, "utf8").includes("run_caught_up"));
    const sent = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.event === "run_caught_up");
    expect(sent).toEqual([{ event: "run_caught_up", workflow: "tick", run_id: caught, gate_id: null, gate_kind: null, node_id: null, title: shown[0].message, url: `${s.url}/#/runs/${caught}` }]);
  } finally { await s.stop(); }
});
