import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { expect, fake, test } from "../helpers";

/** Phase 22: hand a run's errors to Chief bot, and let the bot read Chief's directory. */

const BROKEN = `name: broken
nodes:
  - { id: a, type: agent, mcp: [], prompt: 'go ${fake({ error: "the build broke" })}' }
`;

test("E22.1-1 a failed step can be sent to Chief bot, which explains it and can correct the prompt", async ({ chief, page }) => {
  chief.importWorkflow(BROKEN);
  const rules = join(chief.dir, "bot-rules.json");
  writeFileSync(rules, JSON.stringify([
    { match: "Explain it in plain language", over_directive: true, text: "The step was told to fail, so it did.\n\n```chief-fix\n{\"step\":\"a\",\"prompt\":\"say hello and finish\"}\n```" },
    { match: "These errors came up", over_directive: true, text: "The run failed because that step was told to." },
  ]));
  const srv = await chief.serve({ env: { FAKE_CLAUDE_RULES: rules } });
  try {
    const started = await srv.api("POST", "/api/runs", { workflow: "broken", inputs: {} });
    expect(started.status).toBe(201);
    const id = started.body.run.id as number;
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status, { timeout: 20_000 }).toBe("failed");
    const before = (await srv.api("GET", `/api/runs/${id}`)).body.run.definition.nodes[0].prompt as string;
    expect(before).toContain("the build broke");

    // A correction of a step that is not in the run is refused, and the prompt stays.
    const bad = await srv.api("POST", "/api/assistant", {
      question: `no such step ${fake({ text: "Trying.\n\n```chief-fix\n{\"step\":\"missing\",\"prompt\":\"x\"}\n```" })}`,
      run_id: id,
    });
    expect(bad.status, JSON.stringify(bad.body)).toBe(200);
    expect(bad.body.fix_error).toContain('step "missing" not found');
    expect(bad.body.fix).toBeNull();
    expect((await srv.api("GET", `/api/runs/${id}`)).body.run.definition.nodes[0].prompt).toBe(before);

    await srv.api("POST", "/api/assistant/threads");
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${srv.url}/#/runs/${id}`);
    await expect(page.getByTestId("run-status")).toHaveAttribute("data-status", "failed");
    await expect(page.getByTestId("run-explain")).toBeVisible();
    await expect(page.getByTestId("fix-step-1")).toBeVisible();

    await page.getByTestId("fix-step-1").click();
    await expect(page.getByTestId("assistant-panel")).toBeVisible();
    await expect(page.getByTestId("assistant-turn-user")).toContainText("plain language");
    await expect(page.getByTestId("assistant-turn-user")).toContainText("the build broke");
    await expect(page.getByTestId("assistant-fix")).toContainText("step a");
    await expect(page.getByTestId("assistant-fix")).toContainText("Resume");
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.definition.nodes[0].prompt).toBe("say hello and finish");
    // The workflow itself is not rewritten.
    expect((await srv.api("GET", "/api/workflows/broken")).body.definition.nodes[0].prompt).toContain("the build broke");

    await page.getByTestId("assistant-fix-undo").click();
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.definition.nodes[0].prompt).toBe(before);
    await expect(page.getByTestId("assistant-fix")).toContainText("Put back");
    await expect(page.getByTestId("assistant-fix-resume")).toHaveCount(0);

    await page.getByTestId("run-explain").click();
    await expect(page.getByTestId("assistant-turn-user").last()).toContainText("These errors came up");
    await expect(page.getByTestId("assistant-turn-user").last()).toContainText("the build broke");
    await expect(page.getByTestId("assistant-turn-assistant").last()).toContainText("told to");
  } finally {
    await srv.stop();
  }
});

test("E22.2-1 Chief bot may read Chief's directory and query its databases, and nothing outside them", async ({ chief }) => {
  const srv = await chief.serve();
  try {
    const asked = await srv.api("POST", "/api/assistant", { question: `where ${fake({ text: "In the directory." })}` });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const call = chief.calls().at(-1)!;
    const allowed = flagValues(call.argv, "--allowedTools") ?? [];
    const denied = flagValues(call.argv, "--disallowedTools") ?? [];
    const root = realpathSync(join(chief.home, ".."));
    for (const t of ["Read", "Grep", "Glob"]) {
      expect(allowed, t).toContain(`${t}(/${root}/**)`);
      expect(allowed, `${t} is not bare`).not.toContain(t);
      expect(denied).not.toContain(`${t}(/${realpathSync(chief.home)}/**)`);
    }
    const query = allowed.filter((t) => t.startsWith("Bash("));
    expect(query).toHaveLength(1);
    expect(query[0]).toMatch(/ db:\*\)$/);
    expect(allowed).not.toContain("Bash");
    expect(denied).not.toContain("Bash");
    for (const t of ["Edit", "Write"]) expect(denied).toContain(t);
    expect(call.prompt).toContain(root);
    expect(call.prompt).toContain(" db ");

    // A folder that contains credentials still denies them, and still allows Chief's directory.
    const home = realpathSync(homedir());
    const wide = await srv.api("POST", "/api/assistant", { question: `again ${fake({ text: "Still here." })}`, workflow: { definition: { name: "draft", nodes: [{ id: "a", type: "agent", prompt: "x" }] }, base_dir: home } });
    expect(wide.status).toBe(200);
    const wideDenied = flagValues(chief.calls().at(-1)!.argv, "--disallowedTools") ?? [];
    expect(wideDenied.join("\n")).toContain(`/.ssh`);
    expect(wideDenied.join("\n")).not.toContain(realpathSync(chief.home));

    const linked = await srv.api("POST", "/api/assistant", { question: `the database ${fake({ text: "Read it." })}`, files: [join(chief.home, "chief.db")] });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    const linkedTurn = linked.body.conversation.filter((t: { role: string }) => t.role === "user").at(-1);
    expect(linkedTurn.meta.files[0].path).toBe(realpathSync(join(chief.home, "chief.db")));
  } finally {
    await srv.stop();
  }

  const listed = chief.run(["db", "SELECT name FROM sqlite_master WHERE name = 'workflow__definitions'"]);
  expect(listed.code, listed.stderr).toBe(0);
  expect(listed.stdout).toContain("workflow__definitions");

  const removed = chief.run(["db", "DELETE FROM workflow__definitions"]);
  expect(removed.code).not.toBe(0);
  expect(removed.stderr).toContain("only a read");
  const two = chief.run(["db", "SELECT 1; SELECT 2"]);
  expect(two.code).not.toBe(0);
  expect(two.stderr).toContain("one statement");
  const outside = chief.run(["db", "SELECT 1", "/tmp/not-chief.db"]);
  expect(outside.code).not.toBe(0);
  expect(outside.stderr).toContain("outside Chief's directory");

  const notes = join(chief.home, "notes.db");
  execFileSync("/usr/bin/sqlite3", [notes, "CREATE TABLE t(x); INSERT INTO t VALUES ('hello');"]);
  const row = chief.run(["db", "SELECT x FROM t", notes]);
  expect(row.code, row.stderr).toBe(0);
  expect(row.stdout).toContain("hello");
  // A write against that database is refused, and the row is still there.
  const wiped = chief.run(["db", "DELETE FROM t", notes]);
  expect(wiped.code).not.toBe(0);
  expect(wiped.stderr).toContain("only a read");
  expect(chief.run(["db", "SELECT x FROM t", notes]).stdout).toContain("hello");
});

const flagValues = (argv: string[], flag: string) => {
  const i = argv.indexOf(flag);
  if (i < 0) return null;
  const out: string[] = [];
  for (let k = i + 1; k < argv.length && !argv[k].startsWith("--"); k++) out.push(argv[k]);
  return out;
};
