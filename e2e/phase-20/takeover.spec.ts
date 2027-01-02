import type { Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, fake, test, type Chief } from "../helpers";

/** Phase 20.6: a person takes over a failed step in the run's folder and hands it back. */
const show = (chief: Chief, id: number) => chief.run(["runs", "show", String(id), "--json"]).json();
const tid = (page: Page, id: string) => page.getByTestId(id);

function gitRepo(chief: Chief, name: string): string {
  const repo = join(chief.dir, name);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "svc.txt"), "svc\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return repo;
}

/** A stand-in editor (or opener) that only records what it was asked to open. */
const recorder = (chief: Chief, name: string) => {
  const log = join(chief.dir, `${name}.log`);
  return { bin: chief.file(name, `#!/bin/sh\necho "$@" >> "${log}"\n`, 0o755), opened: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
};

/** A step that fails the first time (having written a file of its own) and works when tried again. */
const FIXER = (repo: string, name = "fixer") => `
name: ${name}
repo: { path: "${repo}" }
nodes:
  - { id: build, type: agent, mcp: [], prompt: 'build it ${fake({ by_attempt: [{ write_file: { path: "agent.txt", content: "by the agent\\n" }, output: { status: "blocked", reason: `the tests fail in ${name}`, needed: "a fix" } }, { output: { ok: true } }] })}' }
`;

test("E20.6-1 a failed step's folder opens in the editor, and the step that runs again is told what the person changed", async ({ chief }) => {
  const repo = gitRepo(chief, "svc");
  expect(chief.importWorkflow(FIXER(repo)).code).toBe(0);
  const failed = chief.run(["run", "fixer", "--json"]).json();
  expect(failed.run.status).toBe("failed");
  const dir = failed.run.worktree.dir;
  expect(failed.run.worktree.at_failure, "the folder as the failure left it").toMatch(/^[0-9a-f]{40}$/);

  const editor = recorder(chief, "editor");
  chief.run(["settings", "set", "editor-command", editor.bin]);
  expect(chief.run(["runs", "open", "1", "--json"]).json()).toEqual({ dir, with: editor.bin });
  // The editor is left running on its own, so what it was given is read once it has started.
  await expect.poll(() => editor.opened().trim()).toBe(dir);

  // The person's changes: one file changed, one added. The agent's own `agent.txt` was there before the failure.
  writeFileSync(join(dir, "svc.txt"), "svc\nfixed by hand\n");
  writeFileSync(join(dir, "fix.txt"), "a fix\n");
  const resumed = chief.run(["resume", "1", "--json"]);
  expect(resumed.code, resumed.stderr).toBe(0);
  const d = show(chief, 1);
  expect(d.run.status).toBe("completed");
  const attempts = d.node_runs.filter((n: any) => n.node_id === "build");
  expect(attempts.map((n: any) => n.status)).toEqual(["failed", "completed"]);
  expect(attempts[1].state.person_changes.files).toEqual(["fix.txt", "svc.txt"]);
  expect(attempts[1].state.person_changes.diff).toContain("+fixed by hand");
  expect(attempts[1].state.person_changes.diff).not.toContain("agent.txt");
  const prompt = chief.calls().at(-1)!.prompt;
  expect(prompt).toContain("## A person changed the folder after this step last failed");
  expect(prompt).toContain("+fixed by hand");
  const events = chief.run(["runs", "tail", "1", "--json"]).stdout.trim().split("\n").map((l) => JSON.parse(l));
  expect(events.find((e: any) => e.type === "person_changes").payload).toEqual({ files: ["fix.txt", "svc.txt"] });
  expect(events.find((e: any) => e.type === "folder_opened").payload).toEqual({ dir, with: editor.bin });
  expect(d.run.worktree.at_failure, "told once").toBeUndefined();

  // Resumed with nothing changed: no note.
  expect(chief.importWorkflow(FIXER(repo, "again")).code).toBe(0);
  const run2 = chief.run(["run", "again", "--json"]).json().run.id;
  expect(show(chief, run2).run.status).toBe("failed");
  chief.run(["resume", String(run2)]);
  expect(show(chief, run2).run.status).toBe("completed");
  expect(chief.calls().at(-1)!.prompt).not.toContain("A person changed the folder");

  // No editor: the system's opener. Neither: said so. No repository: nothing to open.
  expect(chief.importWorkflow(FIXER(repo, "third")).code).toBe(0);
  const run3 = chief.run(["run", "third", "--json"]).json().run.id;
  expect(show(chief, run3).run.status).toBe("failed");
  const opener = recorder(chief, "opener");
  chief.run(["settings", "set", "editor-command", "/nonexistent/editor --wait"]);
  expect(chief.run(["runs", "open", String(run3), "--json"], { env: { CHIEF_OPEN_BIN: opener.bin } }).json().with).toBe(opener.bin);
  await expect.poll(() => opener.opened()).toContain("run-3");
  const neither = chief.run(["runs", "open", String(run3)], { env: { CHIEF_OPEN_BIN: "/nonexistent/open" } });
  expect(neither.code).toBe(1);
  expect(neither.stderr).toContain('neither "/nonexistent/editor" nor "/nonexistent/open" could be started');
  expect(chief.importWorkflow(`name: plain\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x ${fake({ error: "no" })}' }\n`).code).toBe(0);
  const run4 = chief.run(["run", "plain", "--json"]).json().run.id;
  expect(chief.run(["runs", "open", String(run4)]).stderr).toContain("has no folder of its own to open");
});

test("E20.6-2 Open the folder on a failed repository run, and the editor in Settings", async ({ chief, page }) => {
  const repo = gitRepo(chief, "svc");
  expect(chief.importWorkflow(FIXER(repo)).code).toBe(0);
  expect(chief.run(["run", "fixer", "--json"]).json().run.status).toBe("failed");
  const editor = recorder(chief, "editor");
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/settings/advanced`);
    await tid(page, "setting-editor-command").fill(editor.bin);
    await expect.poll(async () => (await srv.api("GET", "/api/settings")).body["editor-command"]).toBe(editor.bin);

    await page.goto(`${srv.url}/#/runs/1`);
    await tid(page, "btn-open-folder").click();
    await expect(tid(page, "folder-opened")).toContainText(editor.bin);
    await expect(tid(page, "folder-opened")).toContainText("press Resume");
    await expect.poll(() => editor.opened()).toContain(join(chief.home, "..", "worktrees", "run-1"));

    await tid(page, "btn-resume").click();
    await expect(tid(page, "run-status")).toContainText(/completed/i);
    await expect(tid(page, "btn-open-folder"), "only on a failed run").toHaveCount(0);
  } finally {
    await srv.stop();
  }
});
