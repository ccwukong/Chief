import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, ROOT_DIR, test } from "../helpers";

/**
 * Phase 15, task 15.137: the Cursor adapter became the Grok Build adapter — the agent is `grok-build`, its
 * program is `grok`, and nothing chief starts is `cursor-agent` any more.
 *
 * A rename is finished when the old name is gone from every place a person would type or read it, and when
 * someone who still has it written down is told what it became rather than only that it is unknown.
 */
const read = (file: string) => readFileSync(join(ROOT_DIR, file), "utf8");

test("E15.137-1 the agent is grok-build and its program is grok; the old name is refused by pointing at the new one", ({ chief }) => {
  // The adapter list: Grok Build where Cursor was, and no Cursor.
  const names = chief.run(["doctor", "--json"]).json().adapters.map((a: any) => a.name);
  expect(names).toEqual(["claude-code", "codex", "grok-build", "antigravity", "opencode", "hermes"]);

  // A workflow that still says `agent: cursor` does not run, and the message says what to write instead.
  expect(chief.importWorkflow("name: old-name\nagent: cursor\nnodes:\n  - { id: a, type: agent, prompt: 'hi' }\n").code).toBe(0);
  const run = chief.run(["run", "old-name"]);
  expect(run.code).not.toBe(0);
  expect(run.stderr).toContain('unknown agent adapter "cursor" (it is now "grok-build"');
  expect(chief.calls()).toHaveLength(0);
  expect(chief.run(["models", "--adapter", "cursor"]).stderr).toContain('it is now "grok-build"');

  // The program chief looks for, and the variable that overrides it.
  const index = read("packages/chief/src/adapters/index.ts");
  expect(index).toContain('"grok-build": "grok"');
  expect(index).toContain('"grok-build": "CHIEF_GROK_BIN"');
  expect(index).not.toMatch(/cursor-agent|CHIEF_CURSOR_BIN/);
  expect(existsSync(join(ROOT_DIR, "packages/chief/src/adapters/cursor.ts")), "no Cursor adapter").toBe(false);
  expect(existsSync(join(ROOT_DIR, "docs/adapters/cursor.md")), "no Cursor adapter page").toBe(false);

  // What a person reads: the label in the app, the adapter table in the guide, and the README.
  expect(read("packages/web/src/api.ts")).toContain('"grok-build": "Grok Build"');
  expect(read("packages/web/src/api.ts")).not.toMatch(/cursor/i);
  expect(read("docs/workflow-guide.md")).toContain("| `grok-build` | `grok` |");
  const readme = read("README.md");
  expect(readme).toContain("**Grok Build**");
  expect(readme).not.toMatch(/\bCursor\b|cursor-agent/);

  // What chief remembered about the old adapter is dropped, and the default agent moves with the name.
  const migration = read("packages/chief/src/store/migrations/014-grok-build.sql");
  expect(migration).toContain("DELETE FROM agent__mcp_servers WHERE adapter = 'cursor'");
  expect(migration).toMatch(/UPDATE system__settings SET value_json = '"grok-build"' WHERE key = 'default-adapter'/);
});
