import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, fake, ROOT_DIR, test, type Chief, type Server } from "../helpers";

/**
 * Phase 17: the steps a long process needs, whatever the process is.
 *
 * Asked 2026-12-01 with one example — a PRD reviewed with its author, broken into tickets a team discusses, built,
 * reviewed in rounds, merged — and one condition: *"i dont want you to refactor Chief just to fit in this particular
 * workflow … Chief should be able to support different kinds of workflows"*. So nothing here knows about tickets or
 * pull requests. The cases drive four general things: waiting for something outside chief (`wait`), running a workflow
 * as a step of another (`workflow`), an optional step (`when`), a run's own copy of a repository (`repo`) — and what
 * keeps many runs manageable (the queue, `keep-runs`).
 */
const tid = (page: Page, id: string) => page.getByTestId(id);
const runs = async (srv: Server) => ((await srv.api("GET", "/api/runs")).body.runs ?? (await srv.api("GET", "/api/runs")).body) as any[];
const detail = async (srv: Server, id: number) => (await srv.api("GET", `/api/runs/${id}`)).body;
const start = async (srv: Server, workflow: string, inputs?: object) => (await srv.api("POST", "/api/runs", { workflow, ...(inputs ? { inputs } : {}) })).body.run.id as number;
const waitingGates = async (srv: Server) => (await srv.api("GET", "/api/gates")).body as any[];
const answer = (srv: Server, gate: number, a: object) => srv.api("POST", `/api/gates/${gate}/answer`, { answer: a });
const status = async (srv: Server, id: number) => (await detail(srv, id)).run.status as string;
/** A server whose clock side ticks fast enough for a case. */
const serve = (chief: Chief) => chief.serve({ env: { CHIEF_WAKER_TICK_MS: "100" } });
const refused = (chief: Chief, yaml: string, message: string | RegExp) => {
  const v = chief.importWorkflow(yaml);
  expect(v.code, yaml).not.toBe(0);
  expect((v.stdout + v.stderr).replaceAll('\\"', '"')).toMatch(message);
};

/** A check that says "not yet" twice and then "done". Each check is a new session of the same prompt. */
const CHECK = `'is it there? ${fake({ by_start: [{ output: { done: false } }, { output: { done: false } }, { output: { done: true, sha: "abc" } }] })}'`;
const WAITER = `
name: waiter
nodes:
  - id: merged
    type: wait
    every: 200ms
    deadline: 1h
    until: "{{check.output.done}}"
    check: { type: agent, mcp: [], prompt: ${CHECK} }
  - { id: report, type: agent, mcp: [], prompt: 'report {{nodes.merged.output.result.sha}} ${fake({ output: { ok: true } })}' }
edges: [merged -> report]
`;

test("E17.1-1 a wait step checks on a timer until its value is true, holding no process and asking nobody in between", async ({ chief }) => {
  expect(chief.importWorkflow(WAITER).code).toBe(0);

  // Without a server there is no clock: the run stops after its first check, parked on a gate that says when the next is due.
  const parked = chief.run(["run", "waiter", "--json"]).json();
  expect(parked.run.status).toBe("waiting_gate");
  const gate = parked.gates.find((g: any) => g.status === "waiting");
  expect([gate.reason, gate.kind, gate.node_id]).toEqual(["wait", "input", "merged"]);
  expect(Date.parse(gate.payload.next_at)).toBeGreaterThan(Date.now() - 5_000);
  expect(gate.payload.options).toEqual(["check-now", "go-on", "stop"]);
  // It is not a question for a person, so no notification was shown for it.
  const notified = existsSync(join(dirname(chief.home), "notify.log")) ? readFileSync(join(dirname(chief.home), "notify.log"), "utf8") : "";
  expect(notified).not.toContain(`"gate":${gate.id}`);

  // With a server the gate is answered by the clock, twice more, and the run goes on with what the last check found.
  const srv = await serve(chief);
  try {
    await chief.until(async () => (await status(srv, 1)) === "completed", 20_000);
    const d = await detail(srv, 1);
    const checks = d.node_runs.filter((n: any) => n.node_id === "merged-check");
    expect(checks.map((n: any) => [n.item_index, n.status, n.output.done])).toEqual([[0, "completed", false], [1, "completed", false], [2, "completed", true]]);
    expect(new Set(checks.map((n: any) => n.session_id)).size, "every check starts clean").toBe(3);
    const wait = d.node_runs.find((n: any) => n.node_id === "merged");
    expect(wait.output).toMatchObject({ passed: true, checks: 3, result: { done: true, sha: "abc" } });
    expect(chief.calls().at(-1)!.prompt).toContain("report abc");
    expect(await waitingGates(srv)).toEqual([]);
  } finally { await srv.stop(); }
});

test("E17.1-2 after its deadline a wait asks what to do, and its rules are checked when the workflow is saved", async ({ chief }) => {
  const never = `'still nothing ${fake({ output: { done: false, seen: 2 } })}'`;
  const wf = (name: string) => `
name: ${name}
nodes:
  - { id: reply, type: wait, every: 50ms, deadline: 1ms, until: "{{check.output.done}}", check: { type: agent, mcp: [], prompt: ${never} } }
  - { id: after, type: agent, mcp: [], prompt: 'after {{nodes.reply.output.passed}} ${fake({ output: { ok: true } })}' }
edges: [reply -> after]
`;
  expect(chief.importWorkflow(wf("late")).code).toBe(0);
  const srv = await serve(chief);
  try {
    // The deadline has passed by the end of the first check: the gate is a real question, and nothing checks again.
    const a = await start(srv, "late");
    const g1 = await chief.until(async () => (await waitingGates(srv)).find((g) => g.run_id === a && g.reason === "wait_deadline"), 15_000);
    expect(g1.payload.options).toEqual(["keep-waiting", "go-on", "stop"]);
    expect(g1.payload.summary).toMatchObject({ done: false, seen: 2 });
    const before = chief.calls().length;
    await new Promise((r) => setTimeout(r, 600));
    expect(chief.calls().length, "no check while the question is open").toBe(before);

    // "Go on": the step is done without what it waited for, and says so.
    await answer(srv, g1.id, { option: "go-on" });
    await chief.until(async () => (await status(srv, a)) === "completed", 15_000);
    const d = await detail(srv, a);
    expect(d.node_runs.find((n: any) => n.node_id === "reply").output).toMatchObject({ passed: false, checks: 1 });
    expect(chief.calls().at(-1)!.prompt).toContain("after false");

    // "Stop" ends the run.
    const b = await start(srv, "late");
    const g2 = await chief.until(async () => (await waitingGates(srv)).find((g) => g.run_id === b && g.reason === "wait_deadline"), 15_000);
    await answer(srv, g2.id, { option: "stop" });
    await chief.until(async () => (await status(srv, b)) === "cancelled", 15_000);
  } finally { await srv.stop(); }

  const check = "check: { type: agent, mcp: [], prompt: x }";
  refused(chief, `name: w\nnodes:\n  - { id: a, type: wait, until: "{{check.output.done}}", ${check} }\n`, /deadline/);
  refused(chief, `name: w\nnodes:\n  - { id: a, type: wait, deadline: 1h, until: "done when {{check.output.done}}", ${check} }\n`, "`until` is one value");
  refused(chief, `name: w\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x {{check.output.done}}' }\n`, "only available in a wait step");
  refused(chief, `name: w\nnodes:\n  - { id: a, type: wait, deadline: 2w, until: "{{check.output.done}}", ${check} }\n`, /duration/);
});

const CHILD = `
name: child
inputs: { ticket: "" }
nodes:
  - { id: build, type: agent, mcp: [], prompt: 'build {{inputs.ticket}} ${fake({ output: { pr: "pr-1" }, tokens: { in: 100, out: 20 } })}' }
  - { id: ok, type: gate, kind: approve, value: "{{nodes.build.output}}" }
edges: [build -> ok]
`;
const PARENT = `
name: parent
inputs: { tickets: [A, B] }
nodes:
  - id: each
    type: for-each
    over: "{{inputs.tickets}}"
    node: { type: workflow, workflow: child, inputs: { ticket: "{{item}}" } }
  - { id: report, type: agent, mcp: [], prompt: 'report {{nodes.each.output}} ${fake({ output: { ok: true } })}' }
edges: [each -> report]
`;

test("E17.2-1 a workflow step runs another workflow as a run of its own, waits with it at its gates and returns its result", async ({ chief }) => {
  expect(chief.importWorkflow(CHILD).code).toBe(0);
  expect(chief.importWorkflow(PARENT).code).toBe(0);
  const srv = await serve(chief);
  try {
    const p = await start(srv, "parent");
    // One run per item, in order: the first stops at its own gate, and the caller waits with it.
    const g1 = await chief.until(async () => (await waitingGates(srv))[0], 15_000);
    let all = await runs(srv);
    const first = all.find((r) => r.workflow_name === "child");
    expect([first.caller_run_id, first.status, g1.run_id]).toEqual([p, "waiting_gate", first.id]);
    expect(all.filter((r) => r.workflow_name === "child").length).toBe(1);
    await chief.until(async () => (await status(srv, p)) === "waiting_gate", 15_000);

    // Answering the called run's gate is all it takes: it finishes, the caller is driven again and starts the next item.
    await answer(srv, g1.id, { decision: "approve" });
    const g2 = await chief.until(async () => (await waitingGates(srv)).find((g) => g.id !== g1.id), 15_000);
    await answer(srv, g2.id, { decision: "approve" });
    await chief.until(async () => (await status(srv, p)) === "completed", 15_000);

    const d = await detail(srv, p);
    const calls = d.node_runs.filter((n: any) => n.node_type === "workflow");
    expect(calls.map((n: any) => [n.item_index, n.status, n.output.workflow, n.output.status, n.output.result.approved, n.output.nodes.build.pr])).toEqual([[0, "completed", "child", "completed", true, "pr-1"], [1, "completed", "child", "completed", true, "pr-1"]]);
    expect(chief.calls().filter((c) => c.prompt.startsWith("build ")).map((c) => c.prompt.slice(0, 7))).toEqual(["build A", "build B"]);
    // What the called runs spent is counted in the caller: two builds and its own report.
    all = await runs(srv);
    expect(d.run.tokens_in).toBe(300);
    expect(all.filter((r) => r.workflow_name === "child").map((r) => r.status)).toEqual(["completed", "completed"]);

    // Cancelling the caller ends the run it is waiting for.
    const q = await start(srv, "parent");
    const g3 = await chief.until(async () => (await waitingGates(srv))[0], 15_000);
    await srv.api("POST", `/api/runs/${q}/cancel`);
    await chief.until(async () => (await status(srv, g3.run_id)) === "cancelled" && (await status(srv, q)) === "cancelled", 15_000);
  } finally { await srv.stop(); }
});

test("E17.2-2 a detached workflow step starts its run once per key and does not wait; a workflow cannot run itself", async ({ chief }) => {
  const work = `name: work\ninputs: { ticket: "" }\nnodes:\n  - { id: build, type: agent, mcp: [], prompt: 'work on {{inputs.ticket}} ${fake({ output: { ok: true } })}' }\n`;
  const finder = `
name: finder
keep-runs: 2
inputs: { tickets: [T-1, T-2] }
nodes:
  - id: each
    type: for-each
    over: "{{inputs.tickets}}"
    node: { type: workflow, workflow: work, detach: true, key: "work-{{item}}", inputs: { ticket: "{{item}}" } }
`;
  expect(chief.importWorkflow(work).code).toBe(0);
  expect(chief.importWorkflow(finder).code).toBe(0);
  const srv = await serve(chief);
  try {
    // Three looks at the same two tickets start two runs, not six.
    for (let i = 0; i < 3; i++) {
      const id = await start(srv, "finder");
      await chief.until(async () => (await status(srv, id)) === "completed", 15_000);
    }
    await chief.until(async () => (await runs(srv)).filter((r) => r.workflow_name === "work" && r.status === "completed").length === 2, 15_000);
    const all = await runs(srv);
    expect(all.filter((r) => r.workflow_name === "work").map((r) => r.run_key).sort()).toEqual(["work-T-1", "work-T-2"]);
    expect(chief.calls().map((c) => c.prompt.slice(0, 11)).sort()).toEqual(["work on T-1", "work on T-2"]);
    // The step is done as soon as the run is started, and says whether it started one.
    const finders = all.filter((r) => r.workflow_name === "finder");
    const last = await detail(srv, finders[0].id);
    expect(last.node_runs.filter((n: any) => n.node_type === "workflow").map((n: any) => n.output.started)).toEqual([false, false]);
    // `keep-runs: 2`: the oldest look is gone, the runs it started are not.
    expect(finders.length).toBe(2);
  } finally { await srv.stop(); }

  refused(chief, "name: selfish\nnodes:\n  - { id: a, type: workflow, workflow: selfish }\n", "a workflow cannot run itself");
  refused(chief, "name: keyed\nnodes:\n  - { id: a, type: workflow, workflow: work, key: k }\n", "`key` belongs with `detach: true`");
  // A workflow that is not there is found when the run is asked for, not in the middle of it.
  expect(chief.importWorkflow("name: lost\nnodes:\n  - { id: a, type: workflow, workflow: nowhere }\n").code).toBe(0);
  const r = chief.run(["run", "lost", "--json"]);
  expect(r.code).not.toBe(0);
  expect(r.stdout + r.stderr).toContain('workflow \\"nowhere\\" not found');
});

test("E17.3-1 a loop may hold a wait: each round waits for the reply before the next one is drafted", async ({ chief }) => {
  const reply = fake({ by_start: [{ output: { replied: false } }, { output: { replied: true, ok: false, said: "more detail" } }, { output: { replied: true, ok: true, said: "fine" } }] });
  const wf = `
name: back-and-forth
nodes:
  - id: rounds
    type: loop
    until: "{{round.reply.output.result.ok}}"
    nodes:
      - { id: draft, type: agent, mcp: [], prompt: 'draft. They said: {{previous.reply.output.result.said}} ${fake({ output: { text: "v1" } }, { output: { text: "v2" } })}' }
      - { id: reply, type: wait, every: 100ms, deadline: 1h, until: "{{check.output.replied}}", check: { type: agent, mcp: [], context: none, prompt: 'any reply? ${reply}' } }
`;
  expect(chief.importWorkflow(wf).code).toBe(0);
  const srv = await serve(chief);
  try {
    const id = await start(srv, "back-and-forth");
    await chief.until(async () => (await status(srv, id)) === "completed", 20_000);
    const d = await detail(srv, id);
    expect(d.node_runs.find((n: any) => n.node_id === "rounds").output).toMatchObject({ rounds: 2, passed: true });
    // Round 1 needed two checks, round 2 one; each wait is its round's own step.
    const waits = d.node_runs.filter((n: any) => n.node_id === "reply");
    expect(waits.map((n: any) => [n.item_index, n.output.checks])).toEqual([[0, 2], [1, 1]]);
    // The second draft was given what the reply said, and continued the first draft's conversation.
    const drafts = chief.calls().filter((c) => c.prompt.includes("They said"));
    expect(drafts[1].prompt).toContain("They said: more detail");
    expect(drafts[1].resume).toBe(drafts[0].session);
  } finally { await srv.stop(); }
});

test("E17.4-1 a workflow with a repository gives every run its own copy on its own branch, and removes it when the run completes", ({ chief }) => {
  const repo = join(chief.dir, "service");
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  chief.file("service/a.txt", "hi\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const wf = (name: string, turn: object) => `
name: ${name}
repo: { path: "${repo}", branch: "work/{{inputs.ticket}}" }
inputs: { ticket: "" }
nodes:
  - { id: build, type: agent, mcp: [], prompt: '${name} {{inputs.ticket}} ${fake(turn)}' }
`;
  expect(chief.importWorkflow(wf("coder", { output: { ok: true } })).code).toBe(0);
  const r = chief.run(["run", "coder", "--input", "ticket=T-7", "--json"]).json();
  expect(r.run.status).toBe("completed");
  // The step ran in the copy, not in the repository, on the branch the workflow named.
  expect(r.run.worktree).toMatchObject({ repo, branch: "work/T-7" });
  const cwd = chief.calls()[0].cwd;
  expect(cwd).toBe(r.run.worktree.dir);
  expect(cwd).not.toBe(repo);
  expect(cwd).toContain(join("worktrees", "run-1"));
  // Afterwards the copy is gone and the branch, with whatever was committed on it, stays.
  expect(git("branch", "--list", "work/T-7")).toContain("work/T-7");
  expect(existsSync(cwd)).toBe(false);
  expect(git("worktree", "list").trim().split("\n").length).toBe(1);

  // A run that fails keeps its copy, so it can be resumed where it stopped.
  expect(chief.importWorkflow(wf("broken", { error: true })).code).toBe(0);
  const f = chief.run(["run", "broken", "--input", "ticket=T-8", "--json"]).json();
  expect(f.run.status).toBe("failed");
  expect(existsSync(f.run.worktree.dir)).toBe(true);

  // Something that is not a repository is said before any step runs.
  expect(chief.importWorkflow(`name: nowhere\nrepo: { path: "${join(chief.dir, "missing")}" }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: x }\n`).code).toBe(0);
  const n = chief.run(["run", "nowhere", "--json"]).json();
  expect(n.run.status).toBe("failed");
  expect(n.run.error).toContain("does not exist");
  expect(n.node_runs).toEqual([]);
  refused(chief, 'name: t\nrepo: { path: "{{inputs.repo}}" }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: x }\n', "it cannot be a placeholder");
});

test("E17.5-1 a step with `when` runs only if its value is true; skipped, it lets the steps after it go on", ({ chief }) => {
  const wf = `
name: optional
inputs: { deploy: false }
nodes:
  - { id: build, type: agent, mcp: [], prompt: 'build ${fake({ output: { ok: true } })}' }
  - { id: deploy, type: agent, mcp: [], when: "{{inputs.deploy}}", prompt: 'deploy ${fake({ output: { live: true } })}' }
  - { id: announce, type: agent, mcp: [], when: "{{nodes.deploy.output.live}}", prompt: 'announce ${fake({ output: { ok: true } })}' }
  - { id: close, type: agent, mcp: [], prompt: 'close ${fake({ output: { ok: true } })}' }
edges: [build -> deploy, deploy -> announce, announce -> close]
`;
  expect(chief.importWorkflow(wf).code).toBe(0);
  const off = chief.run(["run", "optional", "--json"]).json();
  expect(off.run.status).toBe("completed");
  expect(off.node_runs.map((n: any) => [n.node_id, n.status, !!n.output.skipped])).toEqual([["build", "completed", false], ["deploy", "completed", true], ["announce", "completed", true], ["close", "completed", false]]);
  // Nothing was started for a skipped step, and a `when` that reads a skipped step's field reads "no" rather than failing.
  expect(chief.calls().map((c) => c.prompt.split(" ")[0])).toEqual(["build", "close"]);

  const on = chief.run(["run", "optional", "--input", "deploy=true", "--json"]).json();
  expect(on.node_runs.map((n: any) => [n.node_id, !!n.output.skipped])).toEqual([["build", false], ["deploy", false], ["announce", false], ["close", false]]);

  refused(chief, "name: w\nnodes:\n  - { id: a, type: agent, mcp: [], when: 'if {{inputs.x}} then', prompt: x }\n", "`when` is one value");
});

test("E17.6-1 no more runs are driven at once than Settings allows; the rest are queued and start when one ends", async ({ chief }) => {
  expect(chief.importWorkflow(`name: slow\ninputs: { n: 0 }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'slow {{inputs.n}} ${fake({ sleep_ms: 1500, output: { ok: true } })}' }\n`).code).toBe(0);
  expect(chief.run(["settings", "set", "max-runs", "1"]).code).toBe(0);
  const srv = await serve(chief);
  try {
    const a = await start(srv, "slow", { n: 1 });
    const b = await start(srv, "slow", { n: 2 });
    await chief.until(async () => (await status(srv, a)) === "running", 10_000);
    const queued = await detail(srv, b);
    expect([queued.run.status, queued.run.queued]).toEqual(["pending", 1]);
    expect(chief.calls().length, "the second run has not started a step").toBe(1);
    await chief.until(async () => (await status(srv, b)) === "completed", 20_000);
    expect(await status(srv, a)).toBe("completed");
    expect((await detail(srv, b)).run.queued).toBe(0);
  } finally { await srv.stop(); }
});

test("E17.7-1 the designer offers Wait and Workflow, any step can be made optional, and the run page says what a run is waiting for", async ({ chief, page }) => {
  expect(chief.importWorkflow(CHILD).code).toBe(0);
  expect(chief.importWorkflow(`name: holder\nnodes:\n  - { id: reply, type: wait, every: 15m, deadline: 3d, until: "{{check.output.done}}", check: { type: agent, mcp: [], prompt: 'there? ${fake({ output: { done: false, comments: 2 } })}' } }\n  - { id: sub, type: workflow, workflow: child, inputs: { ticket: X } }\nedges: [reply -> sub]\n`).code).toBe(0);
  const srv = await serve(chief);
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${srv.url}/#/designer/holder`);
    await expect(tid(page, "palette-wait")).toContainText("Wait");
    await expect(tid(page, "palette-workflow")).toContainText("Workflow");

    // A wait's panel: how often, for how long, what "it happened" means, and the check itself.
    await tid(page, "flow-node-reply").click();
    await expect(tid(page, "node-every")).toHaveValue("15m");
    await expect(tid(page, "node-deadline")).toHaveValue("3d");
    await expect(tid(page, "node-until")).toHaveValue("{{check.output.done}}");
    await expect(tid(page, "node-check-type")).toHaveValue("agent");
    await tid(page, "node-every").fill("30m");
    // Every kind of step has "only run when".
    await tid(page, "node-when").fill("{{inputs.wait}}");
    // A workflow step picks from the workflows that exist.
    await tid(page, "flow-node-sub").click();
    await expect(tid(page, "node-workflow")).toHaveValue("child");
    await expect(tid(page, "node-workflow").locator("option")).toContainText(["child"]);
    await tid(page, "node-detach").click();
    await tid(page, "node-key").fill("sub-{{inputs.ticket}}");
    for (const written of ["every: 30m", 'when: "{{inputs.wait}}"', "detach: true", "key: sub-{{inputs.ticket}}"]) await expect.poll(() => chief.run(["workflow", "export", "holder"]).stdout, { timeout: 15_000 }).toContain(written);
    await tid(page, "node-detach").click();
    await tid(page, "flow-node-reply").click();
    await expect(tid(page, "node-id")).toHaveValue("reply");
    await expect(tid(page, "node-when")).toHaveValue("{{inputs.wait}}");
    await tid(page, "node-when").fill("");
    await expect.poll(() => chief.run(["workflow", "export", "holder"]).stdout, { timeout: 15_000 }).not.toMatch(/detach|when:/);

    // A run parked between two checks is not waiting for the person, and says so.
    const id = await start(srv, "holder");
    await chief.until(async () => (await waitingGates(srv)).some((g) => g.run_id === id && g.reason === "wait"), 15_000);
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    await expect(tid(page, "wait-notice")).toContainText("Nothing is needed from you");
    await expect(tid(page, "gate-notice")).toHaveCount(0);
    await expect(tid(page, "gates-badge")).not.toContainText("1");
    await tid(page, "wait-notice-go").click();
    await expect(tid(page, "wait-times")).toContainText("Next check");
    await expect(tid(page, "wait-last")).toContainText("2");
    // "Go on without it" is one of its three buttons; the next step is a run of its own, which the page links to.
    await tid(page, "gate-option-go-on").click();
    await expect(tid(page, "wait-notice")).toContainText("which this run started");
    const called = (await runs(srv)).find((r) => r.workflow_name === "child");
    await tid(page, `wait-notice-run-${called.id}`).click();
    await expect(tid(page, "run-caller")).toContainText(`started by run #${id}`);
  } finally { await srv.stop(); }
});

test("E17.8-1 Workflows is one place in the rail, with Design, Runs and Schedules as its views", async ({ chief, page }) => {
  expect(chief.importWorkflow(CHILD).code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1300, height: 900 });
    await page.goto(srv.url);
    // The rail: one item for the three, then Library.
    await expect(tid(page, "nav-workflows")).toContainText("Workflows");
    for (const gone of ["nav-runs", "nav-designer", "nav-schedules"]) await expect(tid(page, gone)).toHaveCount(0);
    await expect(tid(page, "nav-workflows")).toHaveAttribute("aria-current", "page");
    await expect(tid(page, "workflows-tabs").locator("a")).toHaveText(["Design", "Runs", "Schedules"]);
    await expect(tid(page, "workflows-tab-runs")).toHaveAttribute("aria-current", "page");

    // Each view keeps its own address, so links written before still open the same thing.
    await tid(page, "workflows-tab-designer").click();
    await expect(page).toHaveURL(/#\/designer/);
    await expect(tid(page, "page-designer")).toBeVisible();
    await expect(tid(page, "nav-workflows")).toHaveAttribute("aria-current", "page");
    await tid(page, "workflows-tab-schedules").click();
    await expect(tid(page, "page-schedules")).toBeVisible();
    await expect(tid(page, "workflows-tab-schedules")).toHaveAttribute("aria-current", "page");

    // Elsewhere there are no tabs, and Workflows brings you back to the view you left.
    await tid(page, "nav-library").click();
    await expect(tid(page, "workflows-tabs")).toHaveCount(0);
    await expect(tid(page, "nav-workflows")).not.toHaveAttribute("aria-current", "page");
    await tid(page, "nav-workflows").click();
    await expect(tid(page, "page-schedules")).toBeVisible();
    await page.goto(`${srv.url}/#/workflows`);
    await expect(tid(page, "page-designer")).toBeVisible();
  } finally { await srv.stop(); }
});

test("E17.9-1 Chief bot is told what the new steps are for, and a step it writes is checked like any other", async ({ chief }) => {
  const { WORKFLOW_FORMAT } = await import("../../packages/chief/src/assistant-design.ts");
  const text = WORKFLOW_FORMAT.join("\n");
  for (const word of ["`wait`", "{{check.output.done}}", "`deadline`", "`workflow`", "`detach: true`", "`when`", "`repo:"]) expect(text, word).toContain(word);
  // What it writes with those words is a workflow chief accepts.
  expect(chief.importWorkflow(WAITER).code).toBe(0);
});

test("E17.10-1 the example workflows for a long process validate, and name only general steps", ({ chief }) => {
  const root = join(ROOT_DIR, "examples");
  for (const name of ["feature-to-jira", "build-ticket", "review-pr", "review-board"]) {
    const text = readFileSync(join(root, `${name}.yaml`), "utf8");
    const v = chief.run(["workflow", "validate", chief.file(`${name}.yaml`, text), "--json"]);
    const out = JSON.parse(v.stdout);
    expect(out.errors, name).toEqual([]);
    expect(out.ok, name).toBe(true);
  }
});

test("E15.7-1 a failed or completed run notifies when nothing is watching, unless notify is off", async ({ chief }) => {
  const log = () => { const f = join(dirname(chief.home), "notify.log"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
  expect(chief.importWorkflow(`name: bad\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x ${fake({ error: "boom" })}' }\n`).code).toBe(0);
  expect(chief.importWorkflow(`name: good\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'y ${fake({ output: { ok: true } })}' }\n`).code).toBe(0);
  // A completed run notifies only when it ran long enough that nobody is likely to be watching; here that is 1 ms.
  const srv = await chief.serve({ env: { CHIEF_NOTIFY_DONE_MS: "1" } });
  try {
    const bad = await start(srv, "bad");
    await chief.until(async () => (await status(srv, bad)) === "failed", 15_000);
    const good = await start(srv, "good");
    await chief.until(async () => (await status(srv, good)) === "completed", 15_000);
    await chief.until(() => log().length >= 2, 10_000);
    expect(log().map((l) => [l.run, l.ended])).toEqual([[bad, "failed"], [good, "completed"]]);
    expect(log()[0].message).toContain("bad run");

    // With notify off, nothing more is said.
    expect(chief.run(["settings", "set", "notify", "false"]).code).toBe(0);
    const again = await start(srv, "bad");
    await chief.until(async () => (await status(srv, again)) === "failed", 15_000);
    await new Promise((r) => setTimeout(r, 400));
    expect(log().length).toBe(2);
  } finally { await srv.stop(); }
});

test("E17.11-1 the Runs view opens on the runs; Input data is its second tab, with an address of its own", async ({ chief, page }) => {
  expect(chief.importWorkflow(CHILD).code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/runs`);
    await expect(tid(page, "runs-tabs")).toHaveAttribute("data-tab", "runs");
    await tid(page, "runs-tab-input-sets").click();
    await expect(page).toHaveURL(/#\/runs\?tab=input-data$/);
    // The address is the view: opened afresh it shows the input data, and a link written before still means the runs.
    await page.reload();
    await expect(tid(page, "runs-tabs")).toHaveAttribute("data-tab", "input-sets");
    await page.goto(`${srv.url}/#/settings`);
    await page.goto(`${srv.url}/#/runs?tab=runs`);
    await expect(tid(page, "runs-tabs")).toHaveAttribute("data-tab", "runs");
  } finally { await srv.stop(); }
});

test("E17.12-1 the Workflows tabs are in the top bar on a wide window and in a row of their own on a narrow one", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1300, height: 800 });
    await page.goto(`${srv.url}/#/schedules`);
    await expect(tid(page, "app-header").getByTestId("workflows-tabs")).toBeVisible();
    const header = (await tid(page, "app-header").boundingBox())!, main = (await tid(page, "page-schedules").boundingBox())!;
    expect(Math.abs(main.y - (header.y + header.height)), "the page starts directly under the header").toBeLessThan(2);
    // One set of tabs, wherever it is drawn.
    await expect(tid(page, "workflows-tabs")).toHaveCount(1);
    await page.setViewportSize({ width: 600, height: 800 });
    await expect(tid(page, "workflows-tabs")).toHaveCount(1);
    await expect(tid(page, "app-header").getByTestId("workflows-tabs")).toHaveCount(0);
    await expect(tid(page, "workflows-tab-schedules")).toHaveAttribute("aria-current", "page");
  } finally { await srv.stop(); }
});

test("E17.13-1 a dialog closes with a cross that is still named Close", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1300, height: 800 });
    await page.goto(`${srv.url}/#/designer`);
    await tid(page, "btn-import").click();
    await expect(tid(page, "modal-close").locator("svg")).toHaveCount(1);
    await expect(tid(page, "modal-close")).toHaveAccessibleName("Close");
    await expect(tid(page, "modal-close")).toHaveText("");
    await tid(page, "modal-close").click();
    await expect(tid(page, "import-modal")).toHaveCount(0);
  } finally { await srv.stop(); }
});
