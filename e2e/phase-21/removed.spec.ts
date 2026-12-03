import { expect, test } from "../helpers";

/** 21.5: Hermes is no longer supported; a workflow that still names it is told so. */
test("E21.5-1 Chief lists five agent CLIs, and a workflow that names Hermes is refused with the reason", ({ chief }) => {
  const doc = chief.run(["doctor", "--json"]).json();
  expect(doc.adapters.map((a: any) => a.name)).toEqual(["claude-code", "codex", "grok-build", "antigravity", "opencode"]);
  expect(chief.run(["--help"]).stdout).not.toMatch(/hermes/i);
  expect(chief.run(["models", "--adapter", "hermes"]).stderr).toContain("Chief no longer supports Hermes");

  expect(chief.importWorkflow("name: old\nagent: hermes\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: x }\n").code).toBe(0);
  const v = chief.run(["workflow", "validate", "old", "--json"]).json();
  expect(v.environment.join("\n")).toContain("Chief no longer supports Hermes (removed in 0.7.0): set `agent:` to another agent CLI (available: claude-code, codex, grok-build, antigravity, opencode)");
  const r = chief.run(["run", "old"]);
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("Chief no longer supports Hermes");
});
