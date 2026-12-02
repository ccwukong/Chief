import { writeFileSync } from "node:fs";
import { expect, fake, FAKE_ANTIGRAVITY, test } from "../helpers";

/** Task 15.11: per-step agent CLIs in one workflow. */
test("E15.11-1 a personal agent CLI for one step and a work one for the next, in one workflow", async ({ chief }) => {
  // The personal CLI's own servers, read from its config: only the calendar one here.
  writeFileSync(chief.env.FAKE_AGY_MCP, JSON.stringify({ mcpServers: { "google-calendar": { url: "https://mcp.example.test/gcal" } } }));
  chief.importWorkflow(`name: find-slot
agent: claude-code
nodes:
  - id: slots
    type: agent
    agent: antigravity
    mcp: [google-calendar]
    model: gemini-3.8-flash-low
    prompt: 'Find a free 30-minute slot tomorrow. ${fake({ output: { start: "2026-11-21T09:30", end: "2026-11-21T10:00" } })}'
  - id: pick
    type: gate
    kind: input
    options: [09:30, 10:15]
    prompt: Which slot should I start with?
  - id: start
    type: agent
    mcp: []
    prompt: 'Start the task at {{nodes.pick.output.option}}. ${fake({ output: { done: true } })}'
edges:
  - { from: slots, to: pick }
  - { from: pick, to: start }
`);
  const env = { CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY };
  const started = chief.run(["run", "find-slot", "--json"], { env });
  expect(started.code, started.stdout + started.stderr).toBe(0);
  const runId = started.json().run.id;
  await chief.until(() => chief.run(["runs", "show", String(runId), "--json"]).json().run.status === "waiting_gate");

  const [personal] = chief.calls();
  expect(personal.cli).toBe("antigravity");
  expect(personal.prompt).toContain("You may use only these MCP servers: google-calendar.");
  expect(personal.argv).toContain("gemini-3.8-flash-low");

  const gates = chief.run(["gate", "list", "--json"]).json();
  const gate = (Array.isArray(gates) ? gates : gates.gates)[0];
  expect(chief.run(["gate", "answer", String(gate.id), '{"text": "", "option": "09:30"}', "--json"]).code).toBe(0);
  await chief.until(() => chief.run(["runs", "show", String(runId), "--json"]).json().run.status === "completed");
  const calls = chief.calls();
  expect(calls.length).toBe(2);
  const commands = chief.run(["runs", "replay", String(runId), "--json"]).json().filter((m: any) => m.kind === "command");
  expect(commands.map((m: any) => m.meta.adapter)).toEqual(["antigravity", "claude-code"]);
// An empty `--strict-mcp-config` list hides every other server from the CLI.
  expect(calls[1].prompt).toContain("09:30");
  expect(calls[1].prompt).not.toContain("MCP");
  const at = calls[1].argv.indexOf("--mcp-config");
  expect(calls[1].argv).toContain("--strict-mcp-config");
  expect(JSON.parse(calls[1].argv[at + 1])).toEqual({ mcpServers: {} });
});
