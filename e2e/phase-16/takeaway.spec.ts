import { expect, fake, test, type Chief, type Server } from "../helpers";

/** Tasks 16.10–16.14: what Chief writes down about a run, since 26.8 only for a workflow with `learn: true`. */

const WF = `
name: weekly
learn: true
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

test("E16.11-1 a takeaway outlives its run, and a run of a workflow that does not learn gets none", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  expect(chief.importWorkflow(WF.replace("name: weekly\nlearn: true", "name: plain")).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const id = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, id);
    await ready(chief, srv, id);
    expect((await srv.api("DELETE", `/api/runs/${id}`)).status).toBe(200);
    expect((await srv.api("GET", `/api/runs/${id}/takeaway`)).body.takeaway).toMatchObject({ status: "ready", steps_exist: false });

    const calls = chief.calls().length;
    const plain = (await srv.api("POST", "/api/runs", { workflow: "plain" })).body.run.id;
    await finished(chief, srv, plain);
    expect((await srv.api("GET", `/api/runs/${plain}/takeaway`)).body).toEqual({ takeaway: null, on: false });
    expect(chief.calls(), "its two steps, and no call nobody reads").toHaveLength(calls + 2);
  } finally {
    await srv.stop();
  }
});

test("E16.12-1 repeated feedback is kept for its step, and the next takeaway is told what the last one found", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const first = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, first);
    const t = await ready(chief, srv, first);
    expect(t.body.lessons).toEqual([{ text: "Lead with the numbers.", step: "brief" }]);

    const second = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, second);
    const next = await ready(chief, srv, second);
    expect(chief.calls().find((c) => c.prompt.startsWith("Brief") && c.prompt.includes("- For this step: Lead with the numbers."))).toBeTruthy();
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

test("E16.13-1 a takeaway teaches: ideas with why and when, and questions to check them, held to their limits", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const idea = (n: number) => ({ idea: `Idea ${n} holds beyond this run.`, why: `Because of mechanism ${n}.`, here: `The brief showed it ${n}.`, next: `When you brief again, first check ${n}.`, step: n === 2 ? "nowhere" : "brief" });
  const reply = { ...REPLY, learn: [idea(1), idea(2), idea(3), idea(4), { why: "an idea with no idea" }], check: [{ q: "What would you check first?", a: "The reader, before the writer." }, { q: "No answer" }, { q: "Q2?", a: "A2." }, { q: "Q3?", a: "A3." }] };
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief, reply) } });
  try {
    const id = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, id);
    await ready(chief, srv, id);
    // Held to three ideas; an idea without its sentence is dropped, and a step the run does not have is not cited.
    const body = (await srv.api("GET", `/api/runs/${id}/takeaway`)).body.takeaway.body;
    expect(body.learn.map((l: any) => l.step)).toEqual(["brief", null, "brief"]);
    expect(body.check).toEqual([{ q: "What would you check first?", a: "The reader, before the writer." }, { q: "Q2?", a: "A2." }]);
    const prompt = chief.calls().at(-1)!.prompt;
    expect(prompt).toContain("A summary is not knowledge");
    expect(prompt).toContain("An invented lesson is worse than none");
  } finally { await srv.stop(); }
});

test("E16.14-1 runs are no longer read together: nothing showed it, so no call is spent on it", async ({ chief }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    for (let i = 0; i < 6; i++) {
      const id = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
      await finished(chief, srv, id);
      await ready(chief, srv, id);
    }
    expect(chief.calls(), "two steps and one takeaway a run").toHaveLength(18);
    expect((await srv.api("GET", "/api/patterns")).status).toBe(404);
  } finally { await srv.stop(); }
});
