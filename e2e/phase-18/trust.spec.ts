import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { EXAMPLES, expect, fake, FAKE_ANTIGRAVITY, FAKE_CODEX, FAKE_GROK, FAKE_OPENCODE, ROOT_DIR, test, type Chief } from "../helpers";

/** Phase 18: what a run, a release and a document promise is true. */
const show = (chief: Chief, id = 1) => chief.run(["runs", "show", String(id), "--json"]).json();

/** A build step whose writes were denied, and a reviewer after it: the shape of the real run that found 18.2. */
const BLOCKED = `
name: blocked-build
nodes:
  - id: rounds
    type: loop
    max-rounds: 3
    until: "{{round.review.output.approved}}"
    nodes:
      - id: build
        type: agent
        mcp: []
        prompt: 'Fix the test and commit. ${fake({ output: { status: "blocked", reason: "Edit and Bash were denied", needed: "Edit, Bash", summary: "", commit: "" }, denials: ["Edit", "Bash", "Edit"] })}'
        output-schema: { summary: string, commit: string }
      - id: review
        type: agent
        mcp: []
        prompt: 'Review it. ${fake({ output: { approved: false, feedback: "nothing was changed" } })}'
        output-schema: { approved: boolean, feedback: string }
`;

test("E18.2-1 an agent that reports it is blocked fails its step, and the loop does not go on to another round", ({ chief }) => {
  expect(chief.importWorkflow(BLOCKED).code).toBe(0);
  const r = chief.run(["run", "blocked-build", "--json"]);
  expect(r.code, "the run failed, so `chief run` exits 1").toBe(1);

  const d = show(chief);
  expect(d.run.status).toBe("failed");
  const build = d.node_runs.filter((n: any) => n.node_id === "build");
  expect(build, "one round, not three").toHaveLength(1);
  expect(build[0].status).toBe("failed");
  expect(build[0].error, "the agent's own reason").toContain("blocked: Edit and Bash were denied");
  expect(build[0].error, "what it needed").toContain("Needed: Edit, Bash");
  expect(build[0].error, "and what the CLI says it denied, once each").toContain("claude-code denied: Edit, Bash.");
  expect(d.node_runs.some((n: any) => n.node_id === "review"), "the reviewer never ran on nothing").toBe(false);

  // Every agent is told it may say so.
  const prompt = chief.calls()[0].prompt;
  expect(prompt).toContain('"status": "blocked"');
  expect(prompt).toContain("do not report it as done");
});

/** The values given to a flag such as --allowedTools (they run until the next flag). */
const flagValues = (argv: string[], flag: string) => {
  const i = argv.indexOf(flag);
  if (i < 0) return null;
  const out: string[] = [];
  for (let k = i + 1; k < argv.length && !argv[k].startsWith("--"); k++) out.push(argv[k]);
  return out;
};

test("E18.3-1 Chief bot with all of the CLI's tools gets every built-in tool without a prompt", async ({ chief }) => {
  // For a workflow step the tools are the agent CLI's own since 18.11 (E18.11-1); what 18.3 fixed survives for Chief bot.
  const srv = await chief.serve();
  try {
    await srv.api("PUT", "/api/settings", { "assistant-tools": "default" });
    expect((await srv.api("POST", "/api/assistant", { question: "hello" })).status).toBe(200);
    const argv = chief.calls().at(-1)!.argv;
    const allowed = flagValues(argv, "--allowedTools") ?? [];
    for (const t of ["Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "Read", "Grep", "Glob"]) expect(allowed, t).toContain(t);
    for (const t of ["Bash", "Edit", "Read"]) expect(flagValues(argv, "--disallowedTools") ?? [], t).not.toContain(t);
  } finally {
    await srv.stop();
  }
});

test("E18.4-1 a step leaves out the user's own Claude Code settings when the setting is off, and the command line says so", ({ chief }) => {
  expect(chief.importWorkflow(`name: settings-sources\nnodes:\n  - { id: s, type: agent, mcp: [], prompt: 'x ${fake({ output: { ok: true } })}' }\n`).code).toBe(0);
  expect(chief.run(["run", "settings-sources"]).code).toBe(0);
  expect(chief.calls().at(-1)!.argv, "unset: the CLI loads what it always loads").not.toContain("--setting-sources");

  expect(chief.run(["settings", "set", "claude-code.user-settings", "false"]).code).toBe(0);
  expect(chief.run(["run", "settings-sources"]).code).toBe(0);
  expect(flagValues(chief.calls().at(-1)!.argv, "--setting-sources")).toEqual(["project,local"]);
  const command = chief.run(["runs", "replay", "2", "--json"]).json<any[]>().find((m) => m.kind === "command");
  expect(command.content, "the run's record shows it").toContain("--setting-sources project,local");

  expect(chief.run(["settings", "set", "claude-code.user-settings", "true"]).code).toBe(0);
  expect(chief.run(["run", "settings-sources"]).code).toBe(0);
  expect(chief.calls().at(-1)!.argv).not.toContain("--setting-sources");
});

test("E18.5-1 a release runs the e2e suite before it is tagged, built or published, and an ordinary push still runs none", () => {
  const read = (f: string) => parse(readFileSync(join(ROOT_DIR, ".github/workflows", f), "utf8")) as any;
  const ci = read("ci.yml");
  expect(ci.on.workflow_call?.inputs?.e2e?.type, "ci.yml can be called with the flag").toBe("boolean");
  expect(ci.on.workflow_call.inputs.e2e.default).toBe(false);
  const suite = Object.values(ci.jobs as Record<string, any>).find((j) => (j.steps ?? []).some((s: any) => String(s.run ?? "").includes("npx playwright test")));
  expect(String(suite.if), "the suite runs when it is asked for").toContain("inputs.e2e == true");

  const desktop = read("desktop.yml");
  const e2e = desktop.jobs.e2e;
  expect(e2e.uses, "the release calls the same suite").toBe("./.github/workflows/ci.yml");
  expect(e2e.with.e2e).toBe(true);
  expect(e2e.needs).toBe("version");
  expect(e2e.if, "only when there is a version to build").toBe("needs.version.outputs.build == 'true'");
  expect(desktop.jobs.tag.needs).toContain("e2e");
  expect(desktop.jobs.tag.if, "nothing is tagged after a red suite").toContain("needs.e2e.result == 'success'");
  expect(desktop.jobs.dmg.needs).toContain("e2e");
  // `always()` would let a red suite through, because the tag job it stops is skipped, not failed.
  expect(desktop.jobs.dmg.if).toContain("always()");
  expect(desktop.jobs.dmg.if, "nothing is built after a red suite").toContain("needs.e2e.result == 'success'");
  expect(desktop.jobs.release.needs, "the release waits for the build, which waits for the suite").toContain("dmg");

  const agents = readFileSync(join(ROOT_DIR, "AGENTS.md"), "utf8").replace(/\s+/g, " ");
  expect(agents).toContain("before every release (18.5)");
  expect(readFileSync(join(ROOT_DIR, "docs/desktop.md"), "utf8").replace(/\s+/g, " ")).toContain("runs the whole e2e suite on macOS");
});

test("E18.6-1 the README, the help and the examples do not offer revert, which was removed in 0.4.3", ({ chief }) => {
  const help = chief.run(["--help"]);
  expect(help.code).toBe(0);
  expect(help.stdout).not.toMatch(/\brevert\b/i);
  const readme = readFileSync(join(ROOT_DIR, "README.md"), "utf8");
  const limits = readme.slice(readme.indexOf("## Limits worth knowing"), readme.indexOf("## Development"));
  expect(limits.length).toBeGreaterThan(100);
  expect(limits).not.toMatch(/Revert is best effort|runs the compensation/);
  expect(limits).toContain("Chief has no revert");
  for (const file of readdirSync(EXAMPLES).filter((f) => f.endsWith(".yaml"))) {
    expect(readFileSync(join(EXAMPLES, file), "utf8"), `${file} carries no compensation nothing runs`).not.toMatch(/^\s*compensate:/m);
  }
});

test("E18.7-1 validate knows what a loop, a wait and a workflow step return, and says so before a run is paid for", ({ chief }) => {
  const validate = (yaml: string) => chief.run(["workflow", "validate", chief.file("v.yaml", yaml), "--json"]).json<{ ok: boolean; errors: string[]; warnings: string[] }>();
  const loop = (read: string) => `
name: reads
nodes:
  - id: rounds
    type: loop
    until: "{{round.review.output.approved}}"
    nodes:
      - { id: build, type: agent, mcp: [], prompt: x, output-schema: { summary: string, commit: string } }
      - { id: review, type: agent, mcp: [], prompt: y, output-schema: { approved: boolean } }
  - { id: after, type: agent, mcp: [], prompt: '${read}' }
edges: [rounds -> after]
`;
  // The placeholder of the real run that found this: `last.build` already is build's result.
  const extra = validate(loop("{{nodes.rounds.output.last.build.output}}"));
  expect(extra.ok, "a field the schema does not name may still be there, so it warns").toBe(true);
  expect(extra.warnings.join("\n")).toContain('reads "output" from the last round of "build"');
  expect(extra.warnings.join("\n")).toContain('{{nodes.rounds.output.last.build}} already is that step\'s result, so leave out ".output"');

  const unknown = validate(loop("{{nodes.rounds.output.lastround}}"));
  expect(unknown.ok).toBe(false);
  expect(unknown.errors.join("\n")).toContain('reads "lastround", which a loop step does not return (it returns rounds, passed, accepted, last)');
  const notAStep = validate(loop("{{nodes.rounds.output.last.deploy.ok}}"));
  expect(notAStep.ok).toBe(false);
  expect(notAStep.errors.join("\n")).toContain('"deploy", which is not a step of loop "rounds" (its steps: build, review)');

  for (const good of ["{{nodes.rounds.output.last.build.commit}}", "{{nodes.rounds.output.rounds}}", "{{nodes.rounds.output.passed}}", "{{nodes.rounds.output.last.review}}"]) {
    const v = validate(loop(good));
    expect(v.ok, good).toBe(true);
    expect(v.warnings, good).toEqual([]);
  }

  const wait = (read: string) => `
name: waits
nodes:
  - { id: merged, type: wait, every: 10m, deadline: 1d, until: "{{check.output.done}}", check: { type: agent, mcp: [], prompt: c } }
  - { id: after, type: agent, mcp: [], prompt: '${read}' }
edges: [merged -> after]
`;
  expect(validate(wait("{{nodes.merged.output.result.sha}}")).ok).toBe(true);
  const badWait = validate(wait("{{nodes.merged.output.output.sha}}"));
  expect(badWait.errors.join("\n")).toContain("which a wait step does not return (it returns passed, checks, result)");

  chief.importWorkflow("name: callee\nnodes:\n  - { id: only, type: agent, mcp: [], prompt: z }\n");
  const call = (read: string) => `
name: calls
nodes:
  - { id: sub, type: workflow, workflow: callee }
  - { id: after, type: agent, mcp: [], prompt: '${read}' }
edges: [sub -> after]
`;
  expect(validate(call("{{nodes.sub.output.result}} {{nodes.sub.output.nodes.only}}")).ok).toBe(true);
  expect(validate(call("{{nodes.sub.output.last}}")).errors.join("\n")).toContain("which a workflow step does not return");
});

test("E18.8-1 cancelling a run parked at a gate removes its copy of the repository before the command returns", ({ chief }) => {
  const repo = join(chief.dir, "service");
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "hi\n");
  git("add", ".");
  git("commit", "-qm", "init");
  expect(chief.importWorkflow(`
name: parked
repo: { path: "${repo}" }
nodes:
  - { id: build, type: agent, mcp: [], prompt: 'build ${fake({ output: { ok: true } })}' }
  - { id: ship, type: gate, kind: approve, value: x }
edges: [build -> ship]
`).code).toBe(0);
  const r = chief.run(["run", "parked", "--json"]).json();
  expect(r.run.status).toBe("waiting_gate");
  const dir = r.run.worktree.dir as string;
  expect(existsSync(dir), "the run works in its own copy").toBe(true);

  const c = chief.run(["cancel", "1"]);
  expect(c.code).toBe(0);
  expect(c.stdout).toContain("run 1 is cancelled");
  expect(existsSync(dir), "the copy is gone when the command returns").toBe(false);
  expect(git("worktree", "list"), "and git no longer lists it").not.toContain(dir);
  expect(git("branch", "--list", "chief/run-1"), "the branch stays").toContain("chief/run-1");
});

test("E18.9-1 Chief bot with read-only tools may read only under its own folder, and protected paths inside it are denied", async ({ chief }) => {
  const srv = await chief.serve();
  try {
    // The folder is the canvas's: here the test's own folder, which holds chief's home, a protected path.
    const folder = join(chief.dir, "..");
    const canvas = { definition: { name: "draft", nodes: [{ id: "a", type: "agent", prompt: "x" }] }, base_dir: folder };
    expect((await srv.api("POST", "/api/assistant", { question: "what does this do?", workflow: canvas })).status).toBe(200);
    const argv = chief.calls().at(-1)!.argv;
    const allowed = flagValues(argv, "--allowedTools") ?? [];
    const denied = flagValues(argv, "--disallowedTools") ?? [];
    const real = realpathSync(folder);
    const root = realpathSync(join(chief.home, ".."));
    for (const t of ["Read", "Grep", "Glob"]) {
      expect(allowed, `${t} is allowed under the folder`).toContain(`${t}(/${real}/**)`);
      expect(allowed, `${t} is allowed under Chief's directory`).toContain(`${t}(/${root}/**)`);
      expect(allowed, `${t} is never allowed everywhere`).not.toContain(t);
      expect(denied, `${t} itself is not denied, which would outrank the folder's rule`).not.toContain(t);
      expect(denied, `${t} is not denied in chief's home`).not.toContain(`${t}(/${realpathSync(chief.home)}/**)`);
    }
    // The one shell command is the read-only query. Denying Bash itself would take it away.
    expect(allowed.filter((t) => t.startsWith("Bash(")), "one query command").toHaveLength(1);
    expect(allowed.find((t) => t.startsWith("Bash("))).toMatch(/ db:\*\)$/);
    expect(allowed, "bare Bash is not allowed").not.toContain("Bash");
    expect(denied, "Bash is not denied, which would outrank the query").not.toContain("Bash");
    for (const t of ["Edit", "Write"]) expect(denied, t).toContain(t);

    // All of the CLI's own tools: the scope is the person's choice to lift.
    await srv.api("PUT", "/api/settings", { "assistant-tools": "default" });
    await srv.api("DELETE", "/api/assistant");
    expect((await srv.api("POST", "/api/assistant", { question: "and now?", workflow: canvas })).status).toBe(200);
    const all = flagValues(chief.calls().at(-1)!.argv, "--allowedTools") ?? [];
    expect(all).toContain("Read");
    expect(all).toContain("Bash");
    expect(all.some((t) => t.includes("(/"))).toBe(false);
  } finally {
    await srv.stop();
  }
});

test("E18.10-1 an approve gate takes the answer in the shape it returns, {approved: true|false}", ({ chief }) => {
  expect(chief.importWorkflow(`
name: signoff
nodes:
  - { id: ship, type: gate, kind: approve, value: x }
  - { id: after, type: agent, mcp: [], prompt: 'after ${fake({ output: { ok: true } })}' }
edges: [ship -> after]
`).code).toBe(0);
  const gateOf = (run: number) => show(chief, run).gates.find((g: any) => g.status === "waiting").id as number;

  chief.run(["run", "signoff"]);
  const yes = chief.run(["gate", "answer", String(gateOf(1)), '{"approved": true}', "--json"]);
  expect(yes.code, yes.stdout + yes.stderr).toBe(0);
  expect(show(chief, 1).run.status).toBe("completed");

  chief.run(["run", "signoff"]);
  const no = chief.run(["gate", "answer", String(gateOf(2)), '{"approved": false, "text": "not yet"}']);
  expect(no.code, "a rejection cancels the run").toBe(2);
  expect(show(chief, 2).run.status).toBe("cancelled");

  chief.run(["run", "signoff"]);
  const neither = chief.run(["gate", "answer", String(gateOf(3)), '{"ok": true}']);
  expect(neither.code).not.toBe(0);
  expect(neither.stderr).toContain('`decision` must be "approve" or "reject"');
  expect(neither.stderr).toContain("or give `approved`: true or false");
  expect(show(chief, 3).run.status).toBe("waiting_gate");
});

test("E18.1-1 the task study says who logs what for how long, how the share is read, and what success means", () => {
  const study = readFileSync(join(ROOT_DIR, "docs/task-study.md"), "utf8");
  for (const label of ["**ask**", "**do with me**", "**do for me**"]) expect(study, label).toContain(label);
  for (const role of ["software engineers", "engineering managers", "product owners"]) expect(study, role).toContain(role);
  expect(study).toContain("Three to five people per role");
  expect(study).toContain("Five working days");
  expect(study).toContain("The do-for-me share");
  expect(study).toContain("Chief's share today");
  for (const measure of ["No silent failure", "Templates are proven", "The measured share", "People rely on it"]) expect(study, measure).toContain(measure);
  expect(study, "no telemetry is added to measure it").toContain("Chief has no telemetry");
  expect(readFileSync(join(ROOT_DIR, "README.md"), "utf8")).toContain("[docs/task-study.md](docs/task-study.md)");
});

/** Every adapter other than Claude Code, pointed at its fake CLI. */
const FAKES = { CHIEF_CODEX_BIN: FAKE_CODEX, CHIEF_GROK_BIN: FAKE_GROK, CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY, CHIEF_OPENCODE_BIN: FAKE_OPENCODE };
/** Each CLI's own approve-everything flag: what full autonomy passes, and all it passes about tools. */
const FULL: Record<string, string> = {
  "claude-code": "--dangerously-skip-permissions", antigravity: "--dangerously-skip-permissions", opencode: "--auto",
  codex: "--dangerously-bypass-approvals-and-sandbox", "grok-build": "--always-approve",
};
/** What Chief used to pass from a step's `tools:` and must not any more. */
const CHOSEN_BY_CHIEF = ["--mode", "--agent", "--sandbox", "--permission-mode", "--tools"];

test("E18.11-1 a step runs each agent CLI with its own tools: full autonomy passes that CLI's approve-everything flag, the agent's own rules pass nothing", ({ chief }) => {
  const runOn = (adapter: string) => {
    const name = `on-${adapter}`;
    expect(chief.importWorkflow(`name: ${name}\nagent: ${adapter}\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x ${fake({ output: { ok: true } })}' }\n`).code).toBe(0);
    const r = chief.run(["run", name, "--json"], { env: FAKES });
    expect(r.code, `${adapter}: ${r.stdout}${r.stderr}`).toBe(0);
    return chief.calls().at(-1)!.argv;
  };
  for (const [adapter, flag] of Object.entries(FULL)) {
    const argv = runOn(adapter);
    expect(argv, `${adapter} with full autonomy`).toContain(flag);
    for (const f of CHOSEN_BY_CHIEF) expect(argv, `${adapter}: ${f}`).not.toContain(f);
    for (const t of ["Bash", "Edit", "Read"]) expect([...(flagValues(argv, "--allowedTools") ?? []), ...(flagValues(argv, "--disallowedTools") ?? [])], `${adapter}: ${t}`).not.toContain(t);
  }

  expect(chief.run(["settings", "set", "agent-permissions", '"agent"']).code).toBe(0);
  for (const [adapter, flag] of Object.entries(FULL)) {
    const argv = runOn(adapter);
    expect(argv, `${adapter} with its own rules`).not.toContain(flag);
    for (const f of CHOSEN_BY_CHIEF) expect(argv, `${adapter}: ${f}`).not.toContain(f);
  }
});

test("E18.11-2 Settings say how steps run on the agent CLI, and the designer says a step's tools are the CLI's own", async ({ chief, page }) => {
  expect(chief.importWorkflow(`name: older\nnodes:\n  - { id: a, type: agent, mcp: [], tools: [Bash, Read], permission-mode: acceptEdits, prompt: 'x' }\n`).code).toBe(0);
  const srv = await chief.serve();
  const settings = () => srv.api("GET", "/api/settings").then((r) => r.body);
  try {
    await page.goto(`${srv.url}/#/settings/agents`);
    const mode = page.getByTestId("setting-agent-permissions");
    await expect(mode, "full autonomy by default").toHaveValue("full");
    await expect(page.getByTestId("agent-permissions-hint")).toContainText("with nobody asked");
    await mode.selectOption("agent");
    await expect.poll(async () => (await settings())["agent-permissions"]).toBe("agent");
    await expect(page.getByTestId("agent-permissions-hint")).toContainText("each CLI's own permission rules");
    await page.reload();
    await expect(page.getByTestId("setting-agent-permissions"), "the choice is kept").toHaveValue("agent");

    await page.goto(`${srv.url}/#/designer/older`);
    await page.getByTestId("flow-node-a").click();
    await expect(page.getByTestId("node-tools")).toContainText("The agent CLI's own");
    await expect(page.getByTestId("node-tools-old")).toContainText("tools, permission-mode");
    await page.getByTestId("node-tools-old-remove").click();
    await expect.poll(async () => {
      const node = (await srv.api("GET", "/api/workflows/older")).body.definition.nodes[0];
      return [node.tools, node["permission-mode"]];
    }, { message: "removed from the stored step" }).toEqual([undefined, undefined]);
    await expect(page.getByTestId("node-tools-old")).toHaveCount(0);
  } finally {
    await srv.stop();
  }
});

test("E18.11-3 @real a step with full autonomy fixes a test and commits it in the run's own copy of a repository", ({ chief }) => {
  test.setTimeout(300_000);
  const repo = join(chief.dir, "toy");
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "package.json"), '{ "name": "toy", "type": "module", "scripts": { "test": "node --test" } }\n');
  writeFileSync(join(repo, "slug.js"), 'export function slugify(s) {\n  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-");\n}\n');
  writeFileSync(join(repo, "slug.test.js"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { slugify } from "./slug.js";\ntest("trims dashes", () => assert.equal(slugify("  Hello, World!  "), "hello-world"));\n');
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");

  expect(chief.importWorkflow(`
name: real-fix
repo: { path: ${repo} }
nodes:
  - id: fix
    type: agent
    model: haiku
    mcp: []
    timeout: 4m
    prompt: |
      The test in this repository fails. Fix slug.js so that \`npm test\` passes, run \`npm test\`, then commit
      with \`git -c user.name=chief -c user.email=chief@localhost commit -am "Trim dashes"\`. Do not push.
    output-schema: { commit: string }
`).code).toBe(0);
  const r = chief.run(["run", "real-fix", "--json"], { env: { CHIEF_CLAUDE_BIN: "claude" } });
  expect(r.code, r.stdout + r.stderr).toBe(0);
  expect(r.json().run.status).toBe("completed");
  expect(git("log", "--oneline", "chief/run-1").trim().split("\n"), "a commit on the run's branch").toHaveLength(2);
  const check = join(chief.dir, "check");
  git("worktree", "add", "-q", check, "chief/run-1");
  execFileSync("node", ["--test"], { cwd: check, stdio: "pipe" });
  const record = chief.run(["runs", "replay", "1", "--json"]).json<any[]>();
  expect(record.filter((m) => m.kind === "result").at(-1).meta.denials ?? [], "nothing was refused").toEqual([]);
});

test("E18.12-1 tools: none turns a step's built-in tools off on each agent CLI, as far as that CLI allows, even with full autonomy", ({ chief }) => {
  const runOff = (adapter: string) => {
    const name = `off-${adapter}`;
    const imported = chief.importWorkflow(`name: ${name}\nagent: ${adapter}\nnodes:\n  - { id: a, type: agent, mcp: [], tools: none, prompt: 'x ${fake({ output: { ok: true } })}' }\n`);
    expect(imported.code).toBe(0);
    expect(imported.stdout + imported.stderr, "the switch is not an old field").not.toContain("does nothing");
    const r = chief.run(["run", name, "--json"], { env: FAKES });
    expect(r.code, `${adapter}: ${r.stdout}${r.stderr}`).toBe(0);
    return chief.calls().at(-1)!.argv;
  };
  for (const [adapter, flag] of Object.entries(FULL)) expect(runOff(adapter), `${adapter} with tools off has no approve-everything flag`).not.toContain(flag);

  const claude = runOff("claude-code");
  const denied = flagValues(claude, "--disallowedTools") ?? [];
  for (const t of ["Bash", "Edit", "Write", "WebFetch", "Read", "Grep", "Glob"]) expect(denied, `Claude Code: ${t} is off`).toContain(t);
  const values = (argv: string[], f: string) => argv.flatMap((a, i) => (a === f ? [argv[i + 1]] : []));
  expect(values(runOff("antigravity"), "--mode")).toEqual(["plan"]);
  expect(values(runOff("codex"), "--sandbox"), "named, so Codex's own config cannot widen it").toEqual(["read-only"]);
  expect(values(runOff("opencode"), "--agent")).toEqual(["plan"]);

  // Every other value of the old field still does nothing, and says so.
  const v = chief.run(["workflow", "validate", chief.file("ro.yaml", "name: ro\nnodes:\n  - { id: a, type: agent, mcp: [], tools: read-only, prompt: x }\n"), "--json"]).json();
  expect(v.warnings.join("\n")).toContain("or write `tools: none` to turn the step's built-in tools off");
});

test("E18.12-2 the designer has one switch per step that turns its tools off, and says what that means for the step's CLI", async ({ chief, page }) => {
  expect(chief.importWorkflow("name: switch\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n").code).toBe(0);
  const srv = await chief.serve({ env: FAKES });
  const node = async () => (await srv.api("GET", "/api/workflows/switch")).body.definition.nodes[0];
  try {
    await page.goto(`${srv.url}/#/designer/switch`);
    await page.getByTestId("flow-node-a").click();
    const off = page.getByTestId("node-tools-off");
    await expect(off, "tools are on unless switched off").not.toBeChecked();
    await expect(page.getByTestId("node-tools-off-means")).toHaveCount(0);
    await off.click();
    await expect.poll(async () => (await node()).tools).toBe("none");
    await expect(page.getByTestId("node-tools-off-means")).toContainText("Claude Code: off");
    await expect(page.getByTestId("node-tools-old"), "the switch is not an old field").toHaveCount(0);


    await off.click();
    await expect.poll(async () => (await node()).tools).toBeUndefined();
    await expect(page.getByTestId("node-tools-off-means")).toHaveCount(0);
  } finally {
    await srv.stop();
  }
});

test("E18.13-1 the study script reads everyone's logs and prints each role's shares, leaving out samples and broken rows", ({ chief }) => {
  const head = "date,person,role,task,label,how_often,tools,minutes,chief_today,why_not\n";
  const logs = join(chief.dir, "study-logs");
  mkdirSync(logs);
  writeFileSync(join(logs, "dana.csv"), head + [
    '2026-12-07,dana,em,"triage of Slack, Jira",do for me,daily,"Slack, Jira",30,partly,approval must go to a teammate',
    "2026-12-07,dana,engineering manager,epic status digest,do for me,weekly,Jira,20,yes,",
    "2026-12-08,dana,engineering manager,1:1 prep question,ask,weekly,Jira,10,no,not a workflow",
    "2026-12-08,dana,engineering manager,canary step check,do for me,daily,Datadog,40,no,approval must go to a teammate",
    "2026-12-08,dana,engineering manager,broken row,do for me,daily,Jira,lots,no,",
  ].join("\n") + "\n");
  writeFileSync(join(logs, "sam.csv"), head + [
    "2026-12-07,sam,engineer,debug a flaky test,do with me,once,repo,60,no,interactive",
    "2026-12-07,sam,swe,review a pull request,do for me,per pull request,GitHub,40,yes,",
    "2026-12-07,example-em,engineering manager,sample row,do for me,daily,Slack,99,yes,",
  ].join("\n") + "\n");
  const run = (...args: string[]) => spawnSync("node", [join(ROOT_DIR, "scripts/task-study.mjs"), ...args], { encoding: "utf8" });

  const out = run(logs, "--json");
  expect(out.status, out.stderr).toBe(0);
  const { summary, problems } = JSON.parse(out.stdout);
  expect(problems, "the broken row is named, not guessed").toEqual([expect.stringMatching(/dana\.csv:6: minutes "lots"/)]);
  const em = summary.find((s: any) => s.role === "engineering manager");
  expect(em).toMatchObject({ people: 1, tasks: 4, minutes: 100, do_for_me_share: 90, chief_share_today: 35, estimate: "60–65%" });
  expect(em.by_label).toEqual({ ask: 10, "do with me": 0, "do for me": 90 });
  expect(em.gaps[0], "the largest reason first").toEqual({ reason: "approval must go to a teammate", tasks: 2, minutes: 70 });
  const swe = summary.find((s: any) => s.role === "software engineer");
  expect(swe).toMatchObject({ people: 1, tasks: 2, do_for_me_share: 40, chief_share_today: 40 });
  expect(summary.some((s: any) => s.tasks === 3), "the sample row is left out").toBe(false);

  const md = run(logs);
  expect(md.stdout).toContain("| engineering manager | 1 | 4 | 10% | 0% | **90%** | **35%** | 60–65% |");
  expect(md.stdout).toContain("- approval must go to a teammate: 2 tasks, 70 minutes");

  // The template's columns are exactly what the script reads, and its rows are samples.
  const template = readFileSync(join(ROOT_DIR, "docs/task-study-log.csv"), "utf8");
  expect(template.split("\n")[0]).toBe(head.trim());
  expect(run(join(ROOT_DIR, "docs/task-study-log.csv")).status, "only sample rows: nothing to count").toBe(1);
});

test("E18.14-1 the study's result is recorded with its date, its people and every role's numbers", () => {
  const file = join(ROOT_DIR, "docs/task-study-results.md");
  test.skip(!existsSync(file), "task 18.14 is blocked: the study needs people to log a week of their work");
  const text = readFileSync(file, "utf8");
  expect(text).toMatch(/\d{4}-\d{2}-\d{2}/);
  for (const role of ["software engineer", "engineering manager", "product owner"]) expect(text, role).toContain(role);
  expect(text).toContain("| Role | People | Tasks | Ask | Do with me | Do for me | Chief today | Estimate |");
});

test("E18.15-1 the command line's JSON is complete when it is read through a pipe, beyond 64 KiB", ({ chief }) => {
  const big = "x".repeat(200_000);
  expect(chief.importWorkflow(`name: big\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'big ${fake({ output: { text: big } })}' }\n`).code).toBe(0);
  expect(chief.run(["run", "big"]).code).toBe(0);
  // `chief.run` reads the CLI through pipes, as `chief … | jq` does.
  const r = chief.run(["runs", "show", "1", "--json"]);
  expect(r.code).toBe(0);
  expect(r.stdout.length, "more than a pipe holds at once").toBeGreaterThan(65_536);
  const d = r.json();
  expect(d.node_runs[0].output.text).toHaveLength(200_000);
});

test("E18.16-1 review-board starts one review per ticket, even when the agent writes the pull request link differently", ({ chief }) => {
  // What the real run found: the same ticket's link came back as different text, and the review started again.
  const rules = chief.file("rules.json", JSON.stringify([{ match: "list the tickets whose status", turns: [{ by_start: [
    { output: { tickets: [{ key: "P-1", pr: "https://github.com/o/r/pull/1", branch: "p-1", deploy: false }] } },
    { output: { tickets: [{ key: "P-1", pr: "https://github.com/o/r/pull/1/", branch: "p-1", deploy: false }] } },
  ] }] }]));
  expect(chief.importWorkflow("name: review-pr\ninputs: { ticket: '', pr: '', branch: '', deploy: false }\nnodes:\n  - { id: started, type: gate, kind: approve, value: '{{inputs.ticket}}' }\n").code).toBe(0);
  expect(chief.run(["workflow", "import", join(EXAMPLES, "review-board.yaml")]).code).toBe(0);
  const run = () => chief.run(["run", "review-board", "--input", "project=P", "--input", "repository=o/r", "--json"], { env: { FAKE_CLAUDE_RULES: rules } });
  const started = (r: ReturnType<typeof run>) => r.json().node_runs.filter((n: any) => n.node_id === "start-item").map((n: any) => n.output.started);
  expect(started(run()), "the first run starts the review").toEqual([true]);
  expect(started(run()), "the second does not start it again").toEqual([false]);
  const example = readFileSync(join(EXAMPLES, "review-board.yaml"), "utf8");
  expect(example).toContain('key: "review-{{item.key}}"');
  expect(example).toContain("gh pr view");
  expect(example).toContain("{{inputs.repository}}");
});
