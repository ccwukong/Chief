import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXAMPLES, expect, fake, test, type Chief } from "../helpers";

/** Phase 19: workflows that do real work. */
const show = (chief: Chief, id: number) => chief.run(["runs", "show", String(id), "--json"]).json();

function gitRepo(chief: Chief, name: string): string {
  const repo = join(chief.dir, name);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, `${name}.txt`), `${name}\n`);
  git("add", ".");
  git("commit", "-qm", "init");
  return repo;
}

test("E19.1-1 a run works in the repository its input names", ({ chief }) => {
  const one = gitRepo(chief, "one"), two = gitRepo(chief, "two");
  expect(chief.importWorkflow(`
name: anyrepo
repo: { path: "{{inputs.repo}}" }
inputs: { repo: "" }
nodes:
  - { id: a, type: agent, mcp: [], prompt: 'work ${fake({ output: { ok: true } })}' }
`).code).toBe(0);
  for (const [i, repo] of [[1, one], [2, two]] as const) {
    const r = chief.run(["run", "anyrepo", "--input", `repo=${repo}`, "--json"]).json();
    expect(r.run.status).toBe("completed");
    expect(r.run.worktree.repo, `run ${i} used the repository it named`).toBe(repo);
    expect(chief.calls().at(-1)!.cwd).toContain(join("worktrees", `run-${i}`));
  }
  const empty = chief.run(["run", "anyrepo", "--json"]).json();
  expect(empty.run.status).toBe("failed");
  expect(empty.run.error).toContain("the repository's path is empty");
  expect(chief.calls()).toHaveLength(2);

  const bad = chief.run(["workflow", "validate", chief.file("bad.yaml", `name: bad\nrepo: { path: "{{nodes.a.output.x}}" }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: x }\n`), "--json"]);
  expect(bad.code).toBe(1);
  expect(bad.json().errors.join("\n")).toContain("so it can read only {{inputs.…}}");
});

test("E19.2-1 a workflow step runs the workflow a placeholder names, checked when the step runs", ({ chief }) => {
  for (const name of ["alpha", "beta"]) expect(chief.importWorkflow(`name: ${name}\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: '${name} ${fake({ output: { name } })}' }\n`).code).toBe(0);
  const imported = chief.importWorkflow(`
name: dispatcher
inputs: { jobs: [{ workflow: alpha }, { workflow: beta }, { workflow: gamma }] }
nodes:
  - id: each
    type: for-each
    over: "{{inputs.jobs}}"
    on-error: continue
    node: { type: workflow, workflow: "{{item.workflow}}" }
`);
  expect(imported.code, imported.stderr).toBe(0);
  expect(imported.stdout).toContain("the workflow to run is chosen when the step runs");
  const r = chief.run(["run", "dispatcher", "--json"]).json();
  const items = r.node_runs.filter((n: any) => n.node_id === "each-item").sort((a: any, b: any) => a.item_index - b.item_index);
  expect(items.map((n: any) => n.status)).toEqual(["completed", "completed", "failed"]);
  expect(items[0].output.result).toMatchObject({ name: "alpha" });
  expect(items[1].output.result).toMatchObject({ name: "beta" });
  expect(items[2].error).toContain('workflow "gamma" not found');
  expect(existsSync(chief.home)).toBe(true);
});

test("E19.3-1 a check step's exit code is its result, its command is fixed text, and widening it needs approval", ({ chief }) => {
  const dir = join(chief.dir, "proj");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "ok.txt"), "here\n");
  expect(chief.importWorkflow(`
name: checks
nodes:
  - { id: present, type: check, cwd: proj, command: "test -f ok.txt && echo found" }
  - { id: absent, type: check, cwd: proj, command: "echo looking >&2; test -f missing.txt" }
  - { id: stdin, type: check, cwd: proj, input: { want: "{{nodes.present.output.passed}}" }, command: "cat" }
  - { id: report, type: agent, mcp: [], prompt: 'present={{nodes.present.output.passed}} absent={{nodes.absent.output.passed}} ${fake({ output: { ok: true } })}' }
edges: [present -> absent, absent -> stdin, stdin -> report]
`).code).toBe(0);
  const r = chief.run(["run", "checks", "--json"]);
  expect(r.code, r.stdout + r.stderr).toBe(0);
  const d = show(chief, 1);
  const out = (id: string) => d.node_runs.find((n: any) => n.node_id === id).output;
  expect(out("present")).toMatchObject({ passed: true, exit_code: 0, output: "found" });
  expect(out("absent"), "a failing command is a result, not a failed step").toMatchObject({ passed: false, exit_code: 1, output: "looking" });
  expect(JSON.parse(out("stdin").output), "data arrives on stdin").toEqual({ want: true });
  expect(chief.calls()[0].prompt).toContain("present=true absent=false");

  const placeholder = chief.run(["workflow", "validate", chief.file("p.yaml", "name: p\nnodes:\n  - { id: c, type: check, command: 'echo {{inputs.x}}' }\n"), "--json"]);
  expect(placeholder.code).toBe(1);
  expect(placeholder.json().errors.join("\n")).toContain("`command` is fixed text");

  expect(chief.importWorkflow("name: online\nnodes:\n  - { id: c, type: check, command: 'true', sandbox: { network: true } }\n").code).toBe(0);
  // Refused before the run starts, like a widened script.
  const refused = chief.run(["run", "online", "--json"]);
  expect(refused.code).toBe(1);
  expect(refused.json().error).toContain("widens the sandbox (network) and is not approved");
  expect(chief.run(["workflow", "approve", "online"]).code).toBe(0);
  expect(chief.run(["run", "online", "--json"]).json().node_runs[0].output.passed).toBe(true);
});

test("E19.4-1 an approve gate in a repository run carries what the run changed there", ({ chief }) => {
  const repo = gitRepo(chief, "svc");
  expect(chief.importWorkflow(`
name: changer
repo: { path: "${repo}" }
nodes:
  - { id: edit, type: agent, mcp: [], prompt: 'edit ${fake({ write_file: { path: "added.txt", content: "new line\\n" }, output: { ok: true } })}' }
  - { id: ship, type: gate, kind: approve, value: "{{nodes.edit.output}}" }
edges: [edit -> ship]
`).code).toBe(0);
  const r = chief.run(["run", "changer", "--json"]).json();
  expect(r.run.status).toBe("waiting_gate");
  const gate = r.gates.find((g: any) => g.status === "waiting");
  expect(gate.payload.changes.files).toEqual(["added.txt"]);
  expect(gate.payload.changes.diff).toContain("added.txt");
  expect(gate.payload.changes.base).toMatch(/^[0-9a-f]{12}$/);

  // Without a repository there is nothing to show, and nothing is added.
  expect(chief.importWorkflow(`name: plain\nnodes:\n  - { id: ship, type: gate, kind: approve, value: x }\n`).code).toBe(0);
  const plain = chief.run(["run", "plain", "--json"]).json();
  expect(plain.gates[0].payload.changes).toBeUndefined();
});

test("E19.5-1 files a step makes are kept, named to the next step, served, and deleted with the run", async ({ chief }) => {
  expect(chief.importWorkflow(`
name: reporter
nodes:
  - { id: write, type: agent, mcp: [], prompt: 'write ${fake({ write_file: { path: "report.md", content: "# Findings" }, output: { ok: true } })}' }
  - { id: read, type: agent, mcp: [], prompt: 'read ${fake({ output: { ok: true } })}' }
edges: [write -> read]
`).code).toBe(0);
  expect(chief.run(["run", "reporter"]).code).toBe(0);
  const d = show(chief, 1);
  const write = d.node_runs.find((n: any) => n.node_id === "write");
  expect(write.state.files).toEqual([{ path: "report.md", size: 10, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  expect(d.node_runs.find((n: any) => n.node_id === "read").state?.files, "a step that made nothing lists nothing").toBeUndefined();
  const told = chief.calls()[1].prompt;
  expect(told).toContain('Files step "write" made');
  expect(told).toContain(join("runs", "1", "files", String(write.id), "report.md"));

  const srv = await chief.serve();
  try {
    const got = await fetch(`${srv.url}/api/runs/1/files/${write.id}?path=report.md`);
    expect(got.status).toBe(200);
    expect(await got.text()).toBe("# Findings");
    expect((await fetch(`${srv.url}/api/runs/1/files/${write.id}?path=../../chief.db`)).status, "only a kept path").toBe(404);
  } finally {
    await srv.stop();
  }
  expect(chief.run(["runs", "rm", "1"]).code).toBe(0);
  expect(existsSync(join(chief.home, "runs", "1")), "the kept files go with the run").toBe(false);
});

test("E19.6-1 a step reads the previous completed run of its workflow, and finds empty text in the first", ({ chief }) => {
  expect(chief.importWorkflow(`
name: watch
inputs: { ticker: KO }
nodes:
  - id: price
    type: agent
    mcp: []
    prompt: 'price of {{inputs.ticker}}; last time {{last-run.inputs.ticker}} was {{last-run.nodes.price.output.value}} (run {{last-run.id}}) ${fake({ by_start: [{ output: { value: 61 } }, { output: { value: 64 } }] })}'
`).code).toBe(0);
  expect(chief.run(["run", "watch"]).code).toBe(0);
  expect(chief.calls()[0].prompt, "a first run reads empty text").toContain("price of KO; last time  was  (run )");
  expect(chief.run(["run", "watch"]).code).toBe(0);
  expect(chief.calls()[1].prompt).toContain("price of KO; last time KO was 61 (run 1)");

  const v = chief.run(["workflow", "validate", chief.file("bad.yaml", "name: bad\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: '{{last-run.nodes.nope.output}} {{last-run.everything}}' }\n"), "--json"]).json();
  expect(v.ok).toBe(false);
  expect(v.errors.join("\n")).toContain('refers to "nope", which is not a step of this workflow');
  expect(v.errors.join("\n")).toContain("the previous run offers");
});

test("E19.7-1 what a workflow costs comes from its own completed runs, and nothing is invented for a step that never ran", ({ chief }) => {
  const wf = (extra = "") => `name: priced\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'a ${fake({ by_start: [{ cost: 0.1, output: { ok: 1 } }, { cost: 0.3, output: { ok: 2 } }, { cost: 0.2, output: { ok: 3 } }] })}' }\n${extra}`;
  expect(chief.importWorkflow(wf()).code).toBe(0);
  const none = chief.run(["workflow", "cost", "priced"]);
  expect(none.stdout).toContain("no completed run yet");
  for (let i = 0; i < 3; i++) expect(chief.run(["run", "priced"]).code).toBe(0);
  expect(chief.importWorkflow(wf("  - { id: b, type: agent, mcp: [], prompt: 'b' }\nedges: [a -> b]\n")).code).toBe(0);
  const c = chief.run(["workflow", "cost", "priced", "--json"]).json();
  expect(c.runs).toBe(3);
  expect(c.run.median_usd).toBeCloseTo(0.2, 6);
  expect(c.run.min_usd).toBeCloseTo(0.1, 6);
  expect(c.run.max_usd).toBeCloseTo(0.3, 6);
  expect(c.steps.a.runs).toBe(3);
  expect(c.steps.b, "no figure for a step that never ran").toBeUndefined();
  expect(c.never_ran).toEqual(["b"]);
  expect(c.cost_reported).toBe(true);
  const text = chief.run(["workflow", "cost", "priced"]).stdout;
  expect(text).toContain("median $0.2000  range $0.1000–$0.3000");
  expect(text).toContain("never completed (no figure): b");
});

test("E19.8-1 the watchlist compares with its previous run, and the stack evaluation's check reads the files it kept", ({ chief }) => {
  const rules = chief.file("rules.json", JSON.stringify([
    { match: "For each of these", turns: [{ by_start: [{ output: { items: [{ name: "KO", now: "$61", sources: "x" }] } }, { output: { items: [{ name: "KO", now: "$64", sources: "x" }] } }] }] },
    { match: "Compare what was found now", turns: [{ output: { summary: "s", changes: [] } }] },
    { match: "The candidates are", turns: [{ write_file: { path: "comparison.md", content: "| a | b |" }, output: { recommendation: "NATS", summary: "s" } }] },
  ]));
  const env = { FAKE_CLAUDE_RULES: rules };
  // Import copies: an imported file's folder is the workflow's folder, and a step must not write into the checkout.
  const copy = (name: string) => chief.file(name, readFileSync(join(EXAMPLES, name), "utf8"));
  expect(chief.run(["workflow", "import", copy("watchlist.yaml")]).code).toBe(0);
  for (let i = 0; i < 2; i++) expect(chief.run(["run", "watchlist"], { env }).code).toBe(0);
  const compares = chief.calls().filter((c) => c.prompt.includes("Compare what was found now"));
  // The step's own run's findings come along as an earlier result anyway; the previous look is the {{last-run}} part.
  expect(compares[0].prompt, "the first look has nothing before it").toContain("The previous look () found:\n\n");
  expect(compares[1].prompt, "the second sees the first").toMatch(/The previous look \(\d{4}-[^)]+\) found:\n\[[\s\S]*?"now": "\$61"/);

  expect(chief.run(["workflow", "import", copy("stack-evaluation.yaml")]).code).toBe(0);
  const r = chief.run(["run", "stack-evaluation", "--json"], { env }).json();
  expect(r.run.status).toBe("waiting_gate");
  const research = r.node_runs.find((n: any) => n.node_id === "research");
  expect(research.state.files.map((f: any) => f.path)).toEqual(["comparison.md"]);
  const written = r.node_runs.find((n: any) => n.node_id === "written").output;
  expect(written, "the missing decision record is a fact the gate can be read against").toMatchObject({ passed: false });
});
