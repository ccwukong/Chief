import { expect, fake, test } from "../helpers";

/** Phase 20.9: Settings shows each agent CLI's tools, as the CLI reports them. */
const WF = (name: string, extra = "") => `
name: ${name}
nodes:
  - { id: a, type: agent, mcp: [], ${extra}prompt: 'go ${name} ${fake({ output: { ok: true } })}' }
`;
const TOOLS = { FAKE_CLAUDE_TOOLS: "Bash,Edit,Read,mcp__jira__getIssue" };

test("E20.9-1 the tools and permission mode Claude Code reports when a step starts are kept for it, from steps Chief added no rule to", ({ chief }) => {
  const seen = () => chief.run(["settings", "get", "tools.claude-code", "--json"]).json();
  expect(seen()).toBeNull();
  expect(chief.importWorkflow(WF("one")).code).toBe(0);
  expect(chief.run(["run", "one"], { env: TOOLS }).code).toBe(0);
  expect(seen()).toMatchObject({ tools: ["Bash", "Edit", "Read"], permission_mode: "bypassPermissions", autonomy: "full", run_id: 1, at: expect.any(String) });

  // Agent permissions set to the CLI's own rules: the mode it reports is its own.
  chief.run(["settings", "set", "agent-permissions", "agent"]);
  expect(chief.run(["run", "one"], { env: TOOLS }).code).toBe(0);
  expect(seen()).toMatchObject({ permission_mode: "default", autonomy: "agent", run_id: 2 });

  // A step with its tools off reports Chief's limit, not the CLI's tools: nothing is kept from it.
  expect(chief.importWorkflow(WF("off", "tools: none, ")).code).toBe(0);
  expect(chief.run(["run", "off"], { env: { FAKE_CLAUDE_TOOLS: "Read" } }).code).toBe(0);
  expect(seen()).toMatchObject({ tools: ["Bash", "Edit", "Read"], run_id: 2 });
});

test("E20.9-2 Settings › Agent CLIs shows Claude Code's tools read-only, with where to change them", async ({ chief, page }) => {
  const srv0 = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  try {
    await page.goto(`${srv0.url}/#/settings/agents`);
    await tid("provider-claude-code").click();
    await expect(tid("reported-tools-none")).toContainText("Not seen yet");
  } finally {
    await srv0.stop();
  }
  expect(chief.importWorkflow(WF("one")).code).toBe(0);
  expect(chief.run(["run", "one"], { env: TOOLS }).code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/settings/agents`);
    await tid("provider-claude-code").click();
    const card = tid("reported-tools-claude-code");
    await expect(card.getByTestId("reported-tools-list")).toHaveText(/Bash\s*Edit\s*Read/);
    await expect(card).not.toContainText("mcp__jira");
    await expect(tid("reported-tools-when")).toContainText("run #1");
    await expect(tid("reported-tools-when")).toContainText("bypassPermissions");
    await expect(card).toContainText("Chief does not manage them: change them in Claude Code itself");
    await expect(card.locator("input, select, textarea, [role=checkbox], [role=switch]"), "read-only: nothing to change here").toHaveCount(0);
  } finally {
    await srv.stop();
  }
});
