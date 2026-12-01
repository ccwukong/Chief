import type { Page } from "@playwright/test";
import { expect, fake, test, type Chief } from "../helpers";

/**
 * Phase 16, tasks 16.5–16.9: a step that repeats until its result is good enough.
 *
 * Asked 2026-12-01: *"a PR review may incur multiple runs of reviewer's feedback until the reviewers are happy with all
 * the fixes … everytime the agent finished a writing, the engineering manager may have some feedback to improve, and it
 * may require multiple rounds of back and forth … until the user is happy at the human gate step."* Until now the only
 * way round was a new run per round, started by hand.
 *
 * The graph stays acyclic: a `loop` is a container, like a for-each, whose steps run in order and whose `until` is read
 * at the end of each round. The cases drive both ways a round can end — a person at a gate, an agent's verdict — and
 * the edges: the round limit, the old `map` spelling, and what validation refuses.
 */
const tid = (page: Page, id: string) => page.getByTestId(id);
const show = (chief: Chief, id = 1) => chief.run(["runs", "show", String(id), "--json"]).json();
const rounds = (d: any, node: string) => d.node_runs.filter((n: any) => n.node_id === node).map((n: any) => [n.item_index, n.status, n.output]);

/** Draft → a person's verdict, at most two rounds before Chief asks. */
const HUMAN = `
name: review
nodes:
  - id: cycle
    type: loop
    max-rounds: 2
    until: "{{round.verdict.output.approved}}"
    nodes:
      - id: draft
        type: agent
        mcp: []
        prompt: 'Write it. Feedback: {{previous.verdict.output.text}} ${fake({ output: { text: "v1" } }, { output: { text: "v2" } }, { output: { text: "v3" } })}'
      - { id: verdict, type: gate, kind: approve, value: "{{round.draft.output.text}}" }
  - { id: publish, type: agent, mcp: [], prompt: 'Publish {{nodes.cycle.output.last.draft.text}} after {{nodes.cycle.output.rounds}} rounds ${fake({ output: { ok: true } })}' }
edges: [cycle -> publish]
`;

test("E16.5-1 a for-each step is written for-each, and a workflow that still says map runs unchanged", ({ chief }) => {
  // The old spelling still reads, and is written back as the new one.
  expect(chief.importWorkflow(`name: legacy\ninputs: { items: [a, b] }\nnodes:\n  - { id: each, type: map, over: "{{inputs.items}}", node: { type: agent, mcp: [], prompt: 'do {{item}} ${fake({ output: { ok: true } })}' } }\n`).code).toBe(0);
  const exported = chief.run(["workflow", "export", "legacy"]).stdout;
  expect(exported).toContain("type: for-each");
  expect(exported).not.toMatch(/type: map\b/);
  const r = chief.run(["run", "legacy", "--json"]).json();
  expect(r.run.status).toBe("completed");
  expect(r.node_runs.map((n: any) => [n.node_id, n.node_type, n.item_index, n.status])).toEqual([["each", "for-each", null, "completed"], ["each-item", "agent", 0, "completed"], ["each-item", "agent", 1, "completed"]]);
  expect(chief.calls().map((c) => c.prompt.split(" <fake>")[0])).toEqual(["do a", "do b"]);

  // The new spelling is the one the schema names, and the message about {{item}} uses it.
  expect(chief.importWorkflow(`name: modern\ninputs: { items: [a] }\nnodes:\n  - { id: each, type: for-each, over: "{{inputs.items}}", node: { type: agent, mcp: [], prompt: 'do {{item}}' } }\n`).code).toBe(0);
  const bad = chief.importWorkflow("name: stray\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'do {{item}}' }\n");
  expect(bad.code).not.toBe(0);
  expect(bad.stdout + bad.stderr).toContain("only available inside a for-each step");
});

test("E16.6-1 a loop repeats its steps until an agent's verdict is true, each step keeping its own conversation unless it says fresh", ({ chief }) => {
  // The fixer improves on its second turn; the reviewer is a fresh session every round and approves what is good.
  expect(chief.importWorkflow(`
name: fix-until-clean
nodes:
  - { id: plan, type: agent, mcp: [], prompt: 'Plan ${fake({ output: { goal: "ship" } })}' }
  - id: cycle
    type: loop
    until: "{{round.review.output.approved}}"
    nodes:
      - id: fix
        type: agent
        mcp: []
        prompt: 'Fix it (round {{loop.round}}). Reviewer said: {{previous.review.output.feedback}} ${fake({ output: { good: false, text: "v1" } }, { output: { good: true, text: "v2" } })}'
      - id: review
        type: agent
        mcp: []
        session: fresh
        output-schema: { approved: boolean, feedback: string }
        prompt: 'Review {{round.fix.output.text}} <fake>{"output":{"approved":{{round.fix.output.good}},"feedback":"tighten {{round.fix.output.text}}"}}</fake>'
  - { id: after, type: agent, mcp: [], prompt: 'Report {{nodes.cycle.output.last.fix.text}} in {{nodes.cycle.output.rounds}} rounds, passed {{nodes.cycle.output.passed}} ${fake({ output: { ok: true } })}' }
edges: [plan -> cycle, cycle -> after]
`).code).toBe(0);
  const r = chief.run(["run", "fix-until-clean", "--json"]);
  expect(r.code, r.stdout + r.stderr).toBe(0);
  const d = r.json();
  expect(d.run.status).toBe("completed");

  // Two rounds, recorded side by side: the same step ids, the round in `item_index`, under the loop's own node run.
  expect(rounds(d, "fix")).toEqual([[0, "completed", expect.objectContaining({ text: "v1" })], [1, "completed", expect.objectContaining({ text: "v2" })]]);
  expect(rounds(d, "review").map(([i, , o]: any) => [i, o.approved])).toEqual([[0, false], [1, true]]);
  const loop = d.node_runs.find((n: any) => n.node_id === "cycle");
  expect(loop).toMatchObject({ node_type: "loop", status: "completed", output: { rounds: 2, passed: true, last: { fix: { text: "v2" }, review: { approved: true } } } });
  for (const n of d.node_runs.filter((x: any) => ["fix", "review"].includes(x.node_id))) expect(n.parent_node_run_id).toBe(loop.id);

  const calls = chief.calls();
  const [, fix1, review1, fix2, review2, after] = calls;
  // Round 1 has no round before it: the placeholder reads as nothing rather than failing the step.
  expect(fix1.prompt).toContain("Fix it (round 1). Reviewer said:  <fake>");
  expect(fix1.resume).toBeNull();
  // What came before the loop came before its steps.
  expect(fix1.prompt).toContain('Result of step "plan"');
  // Round 2: the fixer continues its own conversation and is given the reviewer's words…
  expect(fix2.resume).toBe(fix1.session);
  expect(fix2.prompt).toContain("This is round 2 of the same task");
  expect(fix2.prompt).toContain("Reviewer said: tighten v1");
  expect(fix2.prompt).not.toContain('Result of step "plan"');
  // …while the reviewer, which said `session: fresh`, starts clean and sees this round's fix.
  expect(review2.resume).toBeNull();
  expect(review2.session).not.toBe(review1.session);
  expect(review2.prompt).toContain("Review v2");
  // After the loop, a step reads the last round and how it ended.
  expect(after.prompt).toContain("Report v2 in 2 rounds, passed true");
  expect(calls).toHaveLength(6);

  // What validation refuses: a backwards arrow is still a cycle, and a loop's placeholders have rules.
  const refuse = (yaml: string, message: string | RegExp) => { const v = chief.importWorkflow(yaml); expect(v.code, yaml).not.toBe(0); expect((v.stdout + v.stderr).replaceAll('\\"', '"')).toMatch(message); };
  refuse("name: c\nnodes:\n  - { id: a, type: agent, prompt: x }\n  - { id: b, type: agent, prompt: y }\nedges: [a -> b, b -> a]\n", "workflow has a cycle");
  refuse("name: c\nnodes:\n  - { id: l, type: loop, nodes: [{ id: a, type: agent, prompt: x }] }\n", /until/);
  refuse("name: c\nnodes:\n  - { id: l, type: loop, until: 'done when {{round.a.output.ok}}', nodes: [{ id: a, type: agent, prompt: x }] }\n", "`until` is one value");
  refuse("name: c\nnodes:\n  - { id: l, type: loop, until: '{{round.a.output.ok}}', nodes: [{ id: a, type: agent, prompt: 'see {{round.b.output}}' }, { id: b, type: agent, prompt: y }] }\n", "has not run yet in the round");
  refuse("name: c\nnodes:\n  - { id: l, type: loop, until: '{{round.zz.output.ok}}', nodes: [{ id: a, type: agent, prompt: x }] }\n", "is not a step of this loop");
  refuse("name: c\nnodes:\n  - { id: a, type: agent, prompt: 'see {{previous.a.output}}' }\n", "only available inside a loop");
  refuse("name: c\nnodes:\n  - { id: a, type: agent, prompt: x }\n  - { id: l, type: loop, until: '{{round.a.output.ok}}', nodes: [{ id: a, type: agent, prompt: x }] }\n", 'duplicate node id "a"');
});

test("E16.7-1 at a loop's gate a person approves, asks for changes or rejects; at the round limit Chief asks instead of failing", ({ chief }) => {
  expect(chief.importWorkflow(HUMAN).code).toBe(0);
  chief.run(["run", "review"]);
  let d = show(chief);
  expect(d.run.status).toBe("waiting_gate");
  // The gate says it is in a loop, and so offers the third answer.
  expect(d.gates[0]).toMatchObject({ kind: "approve", status: "waiting", payload: { value: "v1", revise: true, round: 1, "max-rounds": 2 } });

  // "Ask for changes" needs the change: it is what the next round is given.
  const empty = chief.run(["gate", "answer", "1", '{"decision":"revise"}']);
  expect(empty.code).not.toBe(0);
  expect(empty.stderr).toContain("say what should change");

  chief.run(["gate", "answer", "1", '{"decision":"revise","text":"shorter please"}']);
  d = show(chief);
  expect(rounds(d, "verdict")[0]).toEqual([0, "completed", { approved: false, value: "v1", text: "shorter please" }]);
  expect(d.gates[1]).toMatchObject({ status: "waiting", payload: { value: "v2", round: 2 } });
  // The feedback went to the same conversation, as round 2.
  const [first, second] = chief.calls();
  expect(second.resume).toBe(first.session);
  expect(second.prompt).toContain("Feedback: shorter please");

  // Two rounds without approval is the limit here: the run does not fail, it asks.
  chief.run(["gate", "answer", "2", '{"decision":"revise","text":"add numbers"}']);
  d = show(chief);
  expect(d.run.status).toBe("waiting_gate");
  expect(d.gates[2]).toMatchObject({ kind: "input", reason: "loop_limit", status: "waiting", payload: { options: ["continue", "accept", "stop"], rounds: 2 } });
  expect(d.gates[2].payload.message).toContain("has run 2 rounds and is not done");
  expect(chief.calls()).toHaveLength(2);

  // Continue: as many rounds again, and round 3 still carries the last feedback.
  chief.run(["gate", "answer", "3", '{"option":"continue"}']);
  expect(chief.calls()[2].prompt).toContain("Feedback: add numbers");
  chief.run(["gate", "answer", "4", '{"decision":"approve"}']);
  d = show(chief);
  expect(d.run.status).toBe("completed");
  expect(d.node_runs.find((n: any) => n.node_id === "cycle").output).toMatchObject({ rounds: 3, passed: true, last: { draft: { text: "v3" }, verdict: { approved: true, value: "v3" } } });
  expect(chief.calls().at(-1)!.prompt).toContain("Publish v3 after 3 rounds");

  // Accept at the limit: the loop ends with what it has, and says it did not pass.
  chief.run(["run", "review"]);
  chief.run(["gate", "answer", "5", '{"decision":"revise","text":"one"}']);
  chief.run(["gate", "answer", "6", '{"decision":"revise","text":"two"}']);
  chief.run(["gate", "answer", "7", '{"option":"accept"}']);
  d = show(chief, 2);
  expect(d.run.status).toBe("completed");
  expect(d.node_runs.find((n: any) => n.node_id === "cycle").output).toMatchObject({ rounds: 2, passed: false, accepted: true });

  // Reject still cancels the run, in a loop as anywhere.
  chief.run(["run", "review"]);
  chief.run(["gate", "answer", "8", '{"decision":"reject"}']);
  expect(show(chief, 3).run.status).toBe("cancelled");

  // And outside a loop there is no next round to send changes to, so the answer does not exist.
  expect(chief.importWorkflow("name: plain\nnodes:\n  - { id: ok, type: gate, kind: approve, value: x }\n").code).toBe(0);
  chief.run(["run", "plain"]);
  const outside = chief.run(["gate", "answer", "9", '{"decision":"revise","text":"change it"}']);
  expect(outside.code).not.toBe(0);
  expect(outside.stderr).toContain('`decision` must be "approve" or "reject"');
});

test("E16.9-1 the designer offers Loop, shows a loop's steps in its panel and stores what is changed there", async ({ chief, page }) => {
  expect(chief.importWorkflow(HUMAN).code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${srv.url}/#/designer/review`);
    // The palette names both repeating steps for what they do.
    await expect(tid(page, "palette-map")).toContainText("For each");
    await expect(tid(page, "palette-loop")).toContainText("Loop");

    // On the canvas the loop is one box that says what it repeats.
    const box = tid(page, "flow-node-cycle");
    await expect(box).toHaveAttribute("data-node-type", "loop");
    await expect(box).toContainText("draft → verdict");
    await box.click();
    // Selecting a step opens the panel by itself. Waited for, not looked at once: an immediate look raced the render,
    // found nothing, and pressed the toggle — which closed the panel that was just opening (found 2026-12-01).
    await expect(tid(page, "node-panel")).toBeVisible();
    await expect(tid(page, "node-panel")).toHaveAttribute("data-node-type", "loop");

    // Its own fields, and its steps in order with the first one open.
    await expect(tid(page, "node-until")).toHaveValue("{{round.verdict.output.approved}}");
    await expect(tid(page, "node-max-rounds")).toHaveValue("2");
    await expect(tid(page, "loop-steps").locator("> li")).toHaveCount(2);
    await expect(tid(page, "loop-step-id")).toHaveValue("draft");
    await expect(tid(page, "loop-step-session")).toHaveValue("continue");

    // The gate's panel says what a loop adds to it.
    await tid(page, "loop-step-open-1").click();
    await expect(tid(page, "loop-step-id")).toHaveValue("verdict");
    await expect(tid(page, "loop-gate-note")).toContainText("Ask for changes");

    // A change is stored like every other change in the designer: no Save button.
    await tid(page, "node-max-rounds").fill("4");
    await tid(page, "loop-step-open-0").click();
    await tid(page, "loop-step-session").selectOption("fresh");
    await expect(tid(page, "autosave-status")).toHaveAttribute("data-dirty", "false", { timeout: 15_000 });
    const stored = (await srv.api("GET", "/api/workflows/review")).body.definition.nodes.find((n: any) => n.id === "cycle");
    expect(stored).toMatchObject({ type: "loop", "max-rounds": 4, until: "{{round.verdict.output.approved}}" });
    expect(stored.nodes.map((s: any) => [s.id, s.type, s.session ?? null])).toEqual([["draft", "agent", "fresh"], ["verdict", "gate", null]]);
  } finally {
    await srv.stop();
  }
});

test("E16.8-1 on the run page a loop's gate offers Ask for changes, its rounds are listed in order, and the takeaway leads back to a step", async ({ chief, page }) => {
  expect(chief.importWorkflow(HUMAN).code).toBe(0);
  const reply = { outcome: "The text was approved in round two.", points: [{ text: "The final text is v2", step: "draft" }], decisions: [{ text: "Asked for a shorter text", step: "verdict" }], remember: [], open: [], lessons: [], new_since_last: [] };
  const rulesFile = chief.file("takeaway-rules.json", JSON.stringify([{ match: "writing the takeaway", over_directive: true, turns: [{ text: "```json\n" + JSON.stringify(reply) + "\n```" }] }]));
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rulesFile } });
  try {
    const id = (await srv.api("POST", "/api/runs", { workflow: "review" })).body.run.id;
    await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "waiting_gate");
    await page.setViewportSize({ width: 1280, height: 950 });
    await page.goto(`${srv.url}/#/runs/${id}/full`);

    // The question is inside the loop, and the loop's tab is the one that asks.
    await expect(tid(page, "node-tab-cycle")).toHaveAttribute("data-asking", "true");
    await expect(tid(page, "node-tab-cycle")).toHaveAttribute("aria-selected", "true");
    await expect(tid(page, "gate-round")).toContainText("Round 1 of at most 2");
    await expect(tid(page, "gate-reading")).toContainText("v1");

    // Ask for changes needs the change, and sends the run round again rather than ending it.
    await expect(tid(page, "gate-revise")).toBeDisabled();
    await tid(page, "gate-text").fill("shorter please");
    await tid(page, "gate-revise").click();
    await expect(tid(page, "gate-round")).toContainText("Round 2 of at most 2");
    await expect(tid(page, "gate-reading")).toContainText("v2");
    expect((await srv.api("GET", `/api/runs/${id}`)).body.run.status).toBe("waiting_gate");

    // Both rounds are there, in order, each with its steps, named by round rather than by an index in brackets.
    const loop = (await srv.api("GET", `/api/runs/${id}`)).body.node_runs.find((n: any) => n.node_id === "cycle");
    await expect(tid(page, `loop-round-${loop.id}-1`)).toContainText("Round 1");
    await expect(tid(page, `loop-round-${loop.id}-1`)).toContainText("verdict · round 1");
    await expect(tid(page, `loop-round-${loop.id}-2`)).toContainText("draft · round 2");

    // Approve ends the loop; the run finishes, and what to keep from it is above its result.
    await tid(page, "gate-approve").click();
    await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");
    await expect(tid(page, `takeaway-outcome-${id}`)).toHaveText("The text was approved in round two.", { timeout: 20_000 });
    await expect(tid(page, "run-takeaway")).toBeVisible();
    await expect(tid(page, "run-result")).toBeVisible();

    // "from draft" opens that step where it ran: inside the loop, its last round.
    await page.goto(`${srv.url}/#/library`);
    await tid(page, `takeaway-points-${id}`).locator("a").first().click();
    await expect(page).toHaveURL(new RegExp(`#/runs/${id}/full\\?step=draft`));
    await expect(tid(page, "node-tab-cycle")).toHaveAttribute("aria-selected", "true");
    await expect(tid(page, "node-details-title")).toContainText("draft · round 2");
  } finally {
    await srv.stop();
  }
});
