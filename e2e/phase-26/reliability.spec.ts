import type { Page } from "@playwright/test";
import { expect, fake, FAKE_ANTIGRAVITY, FAKE_CODEX, test, type Chief, type Server, pickModel } from "../helpers";

/** Phase 26: no run fails over something Chief could have checked first. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const LIMIT = "You have reached your usage limit for this model.";
const HAIKU = { agent: "claude-code", model: "haiku" };
const start = async (srv: Server, workflow: string, inputs?: unknown): Promise<number> => (await srv.api("POST", "/api/runs", { workflow, inputs })).body.run.id;
const ends = async (chief: Chief, srv: Server, id: number, status: string) => {
  await chief.until(async () => ["completed", "failed", "waiting_gate"].includes((await srv.api("GET", `/api/runs/${id}`)).body.run.status));
  const d = (await srv.api("GET", `/api/runs/${id}`)).body;
  expect(d.run.status, JSON.stringify(d.node_runs.map((n: any) => n.error))).toBe(status);
  return d;
};
/** The models the CLI was started with, in order. */
const models = (chief: Chief) => chief.calls().map((c) => { const i = c.argv.indexOf("--model"); return `${c.cli ?? "claude"}:${i >= 0 ? c.argv[i + 1] : "default"}`; });
const one = (name: string, prompt: string, extra = "") => `name: ${name}\nnodes:\n  - { id: only, type: agent, mcp: [], ${extra}prompt: '${prompt}' }\n`;

test("E26.1-1 a refused model hands its step to the backup, later steps start there, and an ask gate does the same", async ({ chief }) => {
  chief.importWorkflow(`name: two
nodes:
  - { id: first, type: agent, mcp: [], model: opus, prompt: 'Find the notes. ${fake({ output: { notes: 4 } })}' }
  - { id: second, type: agent, mcp: [], model: opus, prompt: 'Write them up. ${fake({ output: { done: true } })}' }
edges: ["first -> second"]
`);
  chief.importWorkflow(one("other-cli", `Find the notes. ${fake({ output: { notes: 4 } })}`, "model: opus, "));
  chief.importWorkflow(`name: asks
nodes:
  - { id: form, type: gate, kind: ask, model: opus, prompt: 'Ask which one. ${fake({ text: '```json\n{"title":"Which?","fields":[{"id":"a","type":"text","label":"Which one"}]}\n```' })}' }
`);
  const srv = await chief.serve({ env: { FAKE_CLAUDE_REFUSES: "opus", CHIEF_CODEX_BIN: FAKE_CODEX } });
  try {
    const without = await ends(chief, srv, await start(srv, "two"), "failed");
    expect(without.node_runs[0].error).toContain("usage limit");
    expect(models(chief)).toEqual(["claude:opus", "claude:opus"]);

    await srv.api("PUT", "/api/settings", { "backup-model": HAIKU });
    const before = chief.calls().length;
    const id = await start(srv, "two");
    const d = await ends(chief, srv, id, "completed");
    expect(models(chief).slice(before), "refused once in the run, not once per step").toEqual(["claude:opus", "claude:haiku", "claude:haiku"]);
    expect(chief.calls()[before + 1].prompt, "the whole prompt again").toContain("Find the notes.");
    expect(d.node_runs.map((n: any) => [n.attempt, n.state.switched.from.model, n.state.switched.to.model, n.input.model])).toEqual([[1, "opus", "haiku", "haiku"], [1, "opus", "haiku", "haiku"]]);
    const notes = (await srv.api("GET", `/api/runs/${id}/transcript`)).body.filter((m: any) => m.kind === "model_switched");
    expect(notes.map((m: any) => m.node_id)).toEqual(["first", "second"]);
    expect(notes[0].content).toContain("Claude Code with haiku");

    await srv.api("PUT", "/api/settings", { "backup-model": { agent: "codex", model: null } });
    await ends(chief, srv, await start(srv, "other-cli"), "completed");
    expect(models(chief).at(-1), "another CLI").toMatch(/^codex:/);

    await srv.api("PUT", "/api/settings", { "backup-model": HAIKU });
    const gate = await ends(chief, srv, await start(srv, "asks"), "waiting_gate");
    expect(gate.gates[0].payload.message).toBe("Which?");
    expect(models(chief).slice(-2)).toEqual(["claude:opus", "claude:haiku"]);
  } finally { await srv.stop(); }
});

test("E26.1-2 a step that may have changed something is not run again on any model", async ({ chief }) => {
  const then = (tool: string) => fake({ by_start: [{ tools: [{ name: tool, result: "ok" }], error: LIMIT }, { output: { ok: true } }] });
  chief.importWorkflow(one("reads", `Look. ${then("mcp__claude_ai_Slack__slack_search_public")}`));
  chief.importWorkflow(one("writes", `Post. ${then("mcp__claude_ai_Slack__slack_send_message")}`));
  const agy = (tool: string) => fake({ server_tool: tool, error: true, error_text: LIMIT });
  chief.importWorkflow(one("agy-reads", `Look. ${agy("pull_request_read")}`, "agent: antigravity, "));
  chief.importWorkflow(one("agy-writes", `Post. ${agy("create_issue")}`, "agent: antigravity, "));
  const srv = await chief.serve({ env: { CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY } });
  try {
    await srv.api("PUT", "/api/settings", { "backup-model": HAIKU });
    await ends(chief, srv, await start(srv, "reads"), "completed");
    expect(models(chief)).toEqual(["claude:default", "claude:haiku"]);
    const d = await ends(chief, srv, await start(srv, "writes"), "failed");
    expect(models(chief), "one call, and no second").toHaveLength(3);
    expect(d.node_runs[0].error).toContain("slack_send_message");
    expect(d.node_runs[0].error).toContain("not run again on the backup model");
    // Antigravity calls every server through one tool: what counts is the server's own tool.
    const onHaiku = await start(srv, "agy-reads");
    await chief.until(async () => models(chief).at(-1) === "claude:haiku" && (await srv.api("GET", `/api/runs/${onHaiku}`)).body.run.status !== "running");
    expect((await ends(chief, srv, await start(srv, "agy-writes"), "failed")).node_runs[0].error).toContain("create_issue");
  } finally { await srv.stop(); }
});

test("E26.1-3 the backup is chosen in Settings, and a run that used it says so", async ({ chief, page }) => {
  chief.importWorkflow(one("two", `Find. ${fake({ output: { ok: true } })}`, "model: opus, "));
  const srv = await chief.serve({ env: { FAKE_CLAUDE_REFUSES: "opus" } });
  const stored = async () => (await srv.api("GET", "/api/settings")).body["backup-model"];
  try {
    expect((await srv.api("PUT", "/api/settings", { "backup-model": { agent: "nope" } })).status).toBe(400);
    await page.goto(`${srv.url}/#/settings`);
    await pickModel(page, "setting-backup-model", "claude-code", "haiku");
    await expect.poll(stored).toEqual(HAIKU);
    await page.reload();
    await expect(tid(page, "setting-backup-model")).toHaveAttribute("data-model", "haiku");

    const id = await start(srv, "two");
    await ends(chief, srv, id, "completed");
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    await expect(tid(page, "run-on-backup")).toHaveText("Claude Code with opus was refused, so step only ran on your backup: Claude Code with haiku.");

    await page.goto(`${srv.url}/#/settings`);
    await pickModel(page, "setting-backup-model", null);
    await expect.poll(stored).toBeNull();
  } finally { await srv.stop(); }
});

test("E26.2-1 a workflow says Ready or the one thing to fix, and Start refuses what would fail", async ({ chief, page }) => {
  chief.importWorkflow(one("fine", `Find. ${fake({ output: { ok: true } })}`, "model: sonnet, "));
  chief.importWorkflow(one("refused", `Find. ${fake({ output: { ok: true } })}`, "model: opus, "));
  chief.importWorkflow(`name: named\nnodes:\n  - { id: look, type: agent, model: sonnet, prompt: 'Read the Notion page about the launch.' }\n`);
  const srv = await chief.serve({ env: { CHIEF_READY_CHECK: "on", FAKE_CLAUDE_REFUSES: "opus" } });
  try {
    for (let i = 0; i < 2; i++) {
      await page.goto(`${srv.url}/#/workflows/fine`);
      await expect(tid(page, "ready")).toHaveAttribute("data-state", "ready");
      await page.goto(`${srv.url}/#/workflows`);
    }
    expect(models(chief), "asked once, then known").toEqual(["claude:sonnet"]);

    await page.goto(`${srv.url}/#/workflows/refused`);
    await expect(tid(page, "ready")).toHaveAttribute("data-state", "blocked");
    await expect(tid(page, "ready")).toContainText("Claude Code with opus was refused");
    await expect(tid(page, "ready-fix")).toHaveText("Choose a backup model");
    const no = await srv.api("POST", "/api/runs", { workflow: "refused" });
    expect([no.status, no.body.error.includes("Claude Code with opus was refused")]).toEqual([400, true]);
    expect((await srv.api("GET", "/api/runs")).body).toHaveLength(0);

    await srv.api("PUT", "/api/settings", { "backup-model": HAIKU });
    await tid(page, "ready-again").click();
    await expect(tid(page, "ready")).toHaveAttribute("data-state", "ready");
    await expect(tid(page, "ready")).toContainText("it will run on your backup");
    await ends(chief, srv, await start(srv, "refused"), "completed");

    await page.goto(`${srv.url}/#/workflows/named`);
    await expect(tid(page, "ready")).toHaveAttribute("data-state", "attention");
    await expect(tid(page, "ready")).toContainText("mentions Notion");
    await expect(tid(page, "ready-fix")).toHaveAttribute("href", "#/settings/mcp");
    await page.setViewportSize({ width: 375, height: 800 });
    expect(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { await srv.stop(); }
});

test("E26.3-1 a failed run opens with what to do and one button", async ({ chief, page }) => {
  const lost = (error: string) => fake({ output: { status: "mcp_unavailable", server: "GitHub Custom", error } });
  const step = (name: string, prompt: string) => chief.importWorkflow(`name: ${name}
input-fields:
  - { path: link, label: Link, type: text, required: true }
nodes:
  - { id: open, type: agent, mcp: [github-custom], prompt: 'Open {{inputs.link}}. ${prompt}' }
`);
  step("gone", lost("failed to get the page: 404 Not Found"));
  step("down", lost("MCP error -32000: Connection closed"));
  step("limit", fake({ error: LIMIT }));
  step("login", fake({ error: "Personal Access Tokens are not supported for this endpoint" }));
  const srv = await chief.serve();
  const open = async (name: string) => {
    const id = await start(srv, name, { link: "https://example.com/7" });
    const d = await ends(chief, srv, id, "failed");
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    return d.node_runs.at(-1).error as string;
  };
  try {
    expect(await open("gone")).not.toContain("is not available");
    await expect(tid(page, "run-fix")).toContainText("your login may not see it");
    await tid(page, "run-fix-go").click();
    await expect(tid(page, "start-run-inputs-link-input")).toHaveValue("https://example.com/7");

    expect(await open("down")).toContain('MCP server "GitHub Custom" is not available');
    await expect(tid(page, "run-fix-go")).toHaveAttribute("href", "#/settings/mcp");
    await open("limit");
    await expect(tid(page, "run-fix-go")).toHaveText("Choose a backup model");
    // What its sentence promises: a backup, then Resume.
    const limited = (await srv.api("GET", "/api/runs")).body.find((r: any) => r.workflow_name === "limit").id;
    await srv.api("PUT", "/api/settings", { "backup-model": HAIKU });
    await srv.api("POST", `/api/runs/${limited}/resume`);
    await chief.until(async () => models(chief).at(-1) === "claude:haiku");
    await srv.api("PUT", "/api/settings", { "backup-model": null });
    await open("login");
    await expect(tid(page, "run-fix-command")).toHaveText("claude /login");
    await expect(tid(page, "run-fix-go")).toHaveText("Try again");
  } finally { await srv.stop(); }
});

test("E26.4-1 Chief bot is given its model only on the CLI the model belongs to", async ({ chief }) => {
  const srv = await chief.serve({ env: { CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY } });
  const canvas = (agent: string) => ({ definition: { name: "draft", agent, nodes: [{ id: "a", type: "agent", prompt: "Look." }], edges: [] } });
  try {
    await srv.api("PUT", "/api/settings", { "default-adapter": "claude-code", "assistant-adapter": "auto", "assistant-model": "haiku" });
    await srv.api("POST", "/api/assistant", { question: "What does this do?", workflow: canvas("antigravity") });
    expect(models(chief).at(-1), "26.6: the workflow's CLI does not change who answers").toBe("claude:haiku");
    await srv.api("PUT", "/api/settings", { "default-adapter": "antigravity" });
    await srv.api("POST", "/api/assistant", { question: "What does this do?" });
    expect(models(chief).at(-1)).toBe("antigravity:default");
    await srv.api("PUT", "/api/settings", { "default-adapter": "claude-code", "assistant-model": "haiku" });
    await srv.api("POST", "/api/assistant", { question: "What does this do?", workflow: canvas("claude-code") });
    expect(models(chief).at(-1)).toBe("claude:haiku");
    expect((await srv.api("GET", "/api/assistant")).body).toMatchObject({ adapter: "claude-code", model: "haiku" });
    await srv.api("PUT", "/api/settings", { "assistant-adapter": "antigravity", "assistant-model": "" });
    expect((await srv.api("GET", "/api/assistant")).body).toMatchObject({ adapter: "antigravity", model: "" });
  } finally { await srv.stop(); }
});
