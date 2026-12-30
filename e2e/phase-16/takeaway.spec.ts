import type { Page } from "@playwright/test";
import { expect, fake, test, type Chief, type Server } from "../helpers";

/** Tasks 16.10–16.12: what a person keeps from a run. */
const tid = (page: Page, id: string) => page.getByTestId(id);

const WF = `
name: weekly
nodes:
  - { id: collect, type: agent, mcp: [], prompt: 'Collect ${fake({ output: { items: ["a", "b"] } })}' }
  - { id: brief, type: agent, mcp: [], prompt: 'Brief ${fake({ output: { text: "two items" } })}' }
edges: [collect -> brief]
`;

/** What the fake CLI answers when it is asked for a takeaway: more than the limits allow, and one step that does not exist. */
const REPLY = {
  outcome: "Two items were collected and briefed.",
  points: [
    { text: "Item a was found", step: "collect" }, { text: "Item b was found", step: "collect" }, { text: "The brief names both", step: "brief" },
    { text: "Point four", step: "nowhere" }, { text: "Point five", step: "brief" }, { text: "Point six is one too many", step: "brief" },
  ],
  decisions: [],
  remember: ["one", "two", "three", "four"],
  open: ["Send it"],
  learn: [{ idea: "Item b is the one that slips.", why: "It was found and then briefed.", here: "The brief named it.", next: "When you brief, look for item b first.", step: "collect" }],
  lessons: [{ text: "Lead with the numbers.", step: "brief" }],
  new_since_last: ["Item b is new"],
};

function rules(chief: Chief, reply: unknown = REPLY) {
  return chief.file("takeaway-rules.json", JSON.stringify([{ match: "writing the takeaway", over_directive: true, turns: [{ text: "```json\n" + JSON.stringify(reply) + "\n```" }] }]));
}
const ready = async (chief: Chief, srv: Server, runId: number) => {
  await chief.until(async () => (await srv.api("GET", `/api/runs/${runId}/takeaway`)).body.takeaway?.status === "ready");
  return (await srv.api("GET", `/api/runs/${runId}/takeaway`)).body.takeaway;
};
const finished = (chief: Chief, srv: Server, runId: number) => chief.until(async () => (await srv.api("GET", `/api/runs/${runId}`)).body.run.status === "completed");

test("E16.10-1 a completed run gets a takeaway, held to its limits, recorded, and switched off where asked", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  expect(chief.importWorkflow(WF.replace("name: weekly", "name: quiet\ntakeaway: false")).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const id = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, id);
    const t = await ready(chief, srv, id);

    // The limits Chief enforces whatever the model sent: five points, three things to remember.
    expect(t).toMatchObject({ run_id: id, workflow_name: "weekly", status: "ready", note: "", source_deleted_at: null });
    expect(t.body.outcome).toBe("Two items were collected and briefed.");
    expect(t.body.points).toHaveLength(5);
    expect(t.body.remember).toEqual(["one", "two", "three"]);
    // A point citing a step the run does not have keeps its text and loses the link.
    expect(t.body.points.map((p: any) => p.step)).toEqual(["collect", "collect", "brief", null, "brief"]);

    const call = chief.calls().at(-1)!;
    expect(call.prompt).toContain("You are writing the takeaway of one finished run");
    expect(call.prompt).toContain("## Run");
    expect(call.resume).toBeNull();
    const record = (await srv.api("GET", `/api/runs/${id}/transcript`)).body.map((m: any) => m.kind);
    expect(record).toEqual(expect.arrayContaining(["takeaway_prompt", "takeaway_answer"]));
    const run = (await srv.api("GET", `/api/runs/${id}`)).body;
    expect(run.node_runs.map((n: any) => [n.node_id, n.status])).toEqual([["collect", "completed"], ["brief", "completed"]]);
    expect(run.node_runs[1].output).toMatchObject({ text: "two items" });

    const calls = chief.calls().length;
    const quiet = (await srv.api("POST", "/api/runs", { workflow: "quiet" })).body.run.id;
    await finished(chief, srv, quiet);
    expect((await srv.api("GET", `/api/runs/${quiet}/takeaway`)).body).toEqual({ takeaway: null, on: false });
    expect(chief.calls()).toHaveLength(calls + 2);
    expect((await srv.api("POST", `/api/runs/${quiet}/takeaway`)).status).toBe(202);
    expect((await ready(chief, srv, quiet)).body.outcome).toBe("Two items were collected and briefed.");

    await srv.api("PUT", "/api/settings", { takeaways: false });
    const off = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, off);
    expect((await srv.api("GET", `/api/runs/${off}/takeaway`)).body).toEqual({ takeaway: null, on: false });

    expect(chief.importWorkflow("name: waiting\nnodes:\n  - { id: ok, type: gate, kind: approve, value: x }\n").code).toBe(0);
    const w = (await srv.api("POST", "/api/runs", { workflow: "waiting" })).body.run.id;
    const early = await srv.api("POST", `/api/runs/${w}/takeaway`);
    expect(early.status).toBe(400);
    expect(early.body.error).toContain("a takeaway is written from a run that completed");
  } finally {
    await srv.stop();
  }
});

test("E16.11-1 a finished run suggests gists, and the ones you save are listed and outlive the run", async ({ chief, page }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const id = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, id);
    await ready(chief, srv, id);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    await expect(tid(page, "gist-suggest")).toBeVisible();
    await expect(tid(page, "gist-pick-0")).not.toBeChecked();
    await expect(tid(page, "gist-save")).toBeDisabled();
    await tid(page, "gist-pick-0").click();
    await tid(page, "gist-own").fill("Item b is the one to watch.");
    await tid(page, "gist-save").click();
    await expect(tid(page, "gist-saved")).toHaveText(/Saved 2 gists/);
    await expect(tid(page, "gist-kept")).toContainText("Item b is the one to watch.");
    await expect.poll(async () => (await srv.api("GET", `/api/gists?run=${id}`)).body).toHaveLength(2);

    await page.goto(`${srv.url}/#/gists`);
    await expect(tid(page, "nav-library")).toHaveAttribute("aria-current", "page");
    await expect(tid(page, "nav-library")).toContainText("Gists");
    const suggested = page.getByTestId(/^gist-\d+$/).filter({ hasText: "Item b is the one that slips." });
    const own = page.getByTestId(/^gist-\d+$/).filter({ hasText: "Item b is the one to watch." });
    await expect(suggested).toContainText("weekly");
    await expect(suggested.locator("a")).toHaveAttribute("href", `#/runs/${id}/full?step=collect`);
    await expect(own).toBeVisible();

    await tid(page, "library-search").fill("one to watch");
    await expect(own).toBeVisible();
    await expect(suggested).toHaveCount(0);
    await tid(page, "library-search").fill("nothing like this");
    await expect(tid(page, "library-empty")).toHaveText("Nothing matches.");
    await tid(page, "library-search").fill("");

    expect((await srv.api("DELETE", `/api/runs/${id}`)).status).toBe(200);
    await expect(suggested.locator("[data-testid^='gist-gone-']")).toContainText(`run #${id} (deleted)`);
    await expect(suggested.locator("a")).toHaveCount(0);

    await own.locator("[data-testid^='gist-remove-']").click();
    await expect(own).toHaveCount(0);
    await expect(suggested).toBeVisible();
  } finally {
    await srv.stop();
  }
});

test("E16.12-1 repeated feedback can be added to the step's prompt, and the next run is told what the last one found", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const first = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, first);
    const t = await ready(chief, srv, first);
    expect(t.body.lessons).toEqual([{ text: "Lead with the numbers.", step: "brief" }]);

    const applied = await srv.api("POST", `/api/takeaways/${t.id}/apply-lesson`, { index: 0 });
    expect(applied.body).toEqual({ workflow: "weekly", step: "brief" });
    await srv.api("POST", `/api/takeaways/${t.id}/apply-lesson`, { index: 0 });
    const prompt = (await srv.api("GET", "/api/workflows/weekly")).body.definition.nodes.find((n: any) => n.id === "brief").prompt as string;
    expect(prompt).toContain("Standing feedback (from earlier runs):\n- Lead with the numbers.");
    expect(prompt.match(/Lead with the numbers\./g)).toHaveLength(1);
    expect((await srv.api("POST", `/api/takeaways/${t.id}/apply-lesson`, { index: 5 })).status).toBe(400);

    const second = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, second);
    const next = await ready(chief, srv, second);
    expect(chief.calls().find((c) => c.prompt.startsWith("Brief") && c.prompt.includes("Lead with the numbers."))).toBeTruthy();
    const asked = chief.calls().at(-1)!.prompt;
    expect(asked).toContain(`## The previous run's takeaway (run #${first})`);
    expect(asked).toContain("Compare with the previous run's takeaway");
    expect(next.body.new_since_last).toEqual(["Item b is new"]);
    const firstAsk = chief.calls().find((c) => c.prompt.includes("writing the takeaway"))!.prompt;
    expect(firstAsk).toContain("there is no earlier run to compare with");
  } finally {
    await srv.stop();
  }
});

test("E16.13-1 a takeaway teaches: ideas with why and when, a question to check them, and a run without one says what it would get", async ({ chief, page }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const idea = (n: number) => ({ idea: `Idea ${n} holds beyond this run.`, why: `Because of mechanism ${n}.`, here: `The brief showed it ${n}.`, next: `When you brief again, first check ${n}.`, step: n === 2 ? "nowhere" : "brief" });
  const reply = { ...REPLY, learn: [idea(1), idea(2), idea(3), idea(4), { why: "an idea with no idea" }], check: [{ q: "What would you check first?", a: "The reader, before the writer." }, { q: "No answer" }, { q: "Q2?", a: "A2." }, { q: "Q3?", a: "A3." }] };
  const srv = await chief.serve({ env: { FAKE_CLAUDE_RULES: rules(chief, reply) } });
  try {
    const id = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, id);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    const box = tid(page, "gist-suggest");
    await expect(box.locator("h2")).toHaveText("Gists from this run");
    await expect(tid(page, "gist-why")).toContainText("suggest a few gists");
    const write = tid(page, "gist-suggest-write");
    await expect(write).toHaveText("Suggest gists");
    expect((await box.boundingBox())!.y, "the result comes first (25.5)").toBeGreaterThan((await tid(page, "run-result").boundingBox())!.y);
    await expect(tid(page, "run-takeaway")).toHaveCount(0);
    await write.click();

    // Held to three ideas; an idea without its sentence is dropped. A missing step is not linked.
    await expect(tid(page, "gist-idea-0")).toBeVisible();
    await expect(tid(page, "gist-idea-2")).toBeVisible();
    await expect(tid(page, "gist-idea-3")).toHaveCount(0);
    await expect(tid(page, "gist-idea-0")).toContainText("Idea 1 holds beyond this run.");
    await expect(tid(page, "gist-idea-0")).toContainText("Because of mechanism 1.");
    await expect(tid(page, "gist-idea-0")).toContainText("Next time: When you brief again, first check 1.");
    await expect(tid(page, "gist-idea-0").locator("a")).toHaveAttribute("href", `#/runs/${id}/full?step=brief`);
    await expect(tid(page, "gist-idea-1").locator("a"), "a step the run does not have is not linked").toHaveCount(0);

    const body = (await srv.api("GET", `/api/runs/${id}/takeaway`)).body.takeaway.body;
    expect(body.learn.map((l: any) => l.step)).toEqual(["brief", null, "brief"]);
    expect(body.check).toEqual([{ q: "What would you check first?", a: "The reader, before the writer." }, { q: "Q2?", a: "A2." }]);
    const prompt = chief.calls().at(-1)!.prompt;
    expect(prompt).toContain("A summary is not knowledge");
    expect(prompt).toContain("An invented lesson is worse than none");
  } finally { await srv.stop(); }
});

test("E16.14-1 the runs are read together: ideas that recur, a workflow to change, a workflow to make, each resting on runs it was given", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  // What the fake answers when the takeaways are read together. `A` and `B` stand for the two runs' numbers.
  const together = (a: number, b: number) => ({
    ideas: [
      { idea: "Briefs get read when the numbers lead.", why: "Both briefs were skimmed for the count first.", next: "When you brief, put the count first.", runs: [a, b] },
      { idea: "Seen in one run only.", why: "x", next: "y", runs: [a] },
      { idea: "Rests on a run nobody gave.", why: "x", next: "y", runs: [a, 999] },
    ],
    improve: [
      { workflow: "weekly", step: "brief", change: "Tell the brief step to open with the number of items.", because: "Both runs' briefs buried the count.", runs: [a, b] },
      { workflow: "weekly", step: "no-such-step", change: "Declare the week as an input.", because: "Both runs were about one week.", runs: [a, b] },
      { workflow: "nowhere", step: null, change: "x", because: "y", runs: [a, b] },
    ],
    create: [{ name: "Send The Brief", what: "Sends the weekly brief to the team once it is written.", because: "Sending was left open in both runs.", runs: [a, b] }, { name: "once", what: "x", because: "y", runs: [b] }],
  });
  const file = (a: number, b: number) => chief.file("together-rules.json", JSON.stringify([
    { match: "writing the takeaway", over_directive: true, turns: [{ text: "```json\n" + JSON.stringify(REPLY) + "\n```" }] },
    { match: "what the runs say TOGETHER", over_directive: true, turns: [{ text: "```json\n" + JSON.stringify(together(a, b)) + "\n```" }] },
  ]));
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: file(1, 2) } });
  try {
    const a = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, a);
    await ready(chief, srv, a);
    const early = await srv.api("POST", "/api/patterns");
    expect([early.status, early.body.error]).toEqual([400, "Patterns need at least two runs with a takeaway."]);

    const b = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, b);
    await ready(chief, srv, b);
    expect([a, b]).toEqual([1, 2]);
    expect((await srv.api("POST", "/api/patterns")).status).toBe(202);
    const v = await chief.until(async () => {
      const got = (await srv.api("GET", "/api/patterns")).body;
      return got.patterns && !got.pending ? got : undefined;
    }) as any;
    expect(v.patterns.body.ideas.map((x: any) => x.idea)).toEqual(["Briefs get read when the numbers lead."]);
    expect(v.patterns.body.ideas[0].runs.sort()).toEqual([a, b]);
    expect(v.patterns.body.improve.map((x: any) => x.step)).toEqual(["brief", null]);
    expect(v.patterns.body.improve.some((x: any) => x.workflow === "nowhere")).toBe(false);
    expect(v.patterns.body.create.map((x: any) => x.name)).toEqual(["send-the-brief"]);

    expect([v.pending, v.error, v.fresh, v.patterns.covers]).toEqual([false, null, 0, [b, a]]);
    const prompt = chief.calls().filter((c) => c.prompt.includes("what the runs say TOGETHER")).at(-1)!.prompt;
    expect(prompt).toContain("Two items were collected and briefed.");
    expect(prompt).toContain('"weekly"');
    expect(prompt).toContain("An invented pattern is worse than none");
    const c = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, c);
    await ready(chief, srv, c);
    await expect.poll(async () => (await srv.api("GET", "/api/patterns")).body.fresh).toBe(1);
  } finally { await srv.stop(); }
});
