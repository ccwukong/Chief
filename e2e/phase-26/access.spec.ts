import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, fake, FAKE_ANTIGRAVITY, test, type Chief, type Server } from "../helpers";

/** Task 26.10: a step that would be refused a tool is said before the run, and one press allows it. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const DENIED = "Permission for this tool use was denied. It requires approval, and this session has no approval surface.";
const one = (name: string, agent: string, prompt: string) => `name: ${name}\nnodes:\n  - { id: scan, type: agent, agent: ${agent}, mcp: [], prompt: '${prompt}' }\n`;
const env = (chief: Chief) => {
  const dirs = { CLAUDE_CONFIG_DIR: join(chief.dir, "claude-home"), CHIEF_ANTIGRAVITY_HOME: join(chief.dir, "agy-home") };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  return { CHIEF_READY_CHECK: "on", CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY, ...dirs };
};
const ends = async (chief: Chief, srv: Server, id: number) => {
  await chief.until(async () => ["completed", "failed", "cancelled"].includes((await srv.api("GET", `/api/runs/${id}`)).body.run.status));
  return (await srv.api("GET", `/api/runs/${id}`)).body;
};
const steps = (chief: Chief) => chief.calls().filter((c) => !c.prompt.startsWith("Reply with the single word"));
const access = async (srv: Server, name: string) => (await srv.api("GET", `/api/workflows/${name}/access`)).body;

test("E26.10-1 a step that needs the web says so before the run, and one press allows it for that workflow only", async ({ chief, page }) => {
  chief.importWorkflow(one("reddit", "claude-code", `Use web search to find threads. ${fake({ output: { ok: true } })}`));
  chief.importWorkflow(one("other", "claude-code", `Use web search to find papers. ${fake({ output: { ok: true } })}`));
  const srv = await chief.serve({ env: env(chief) });
  try {
    expect((await access(srv, "reddit")).items, "everything is approved by default").toEqual([]);
    await srv.api("PUT", "/api/settings", { "agent-permissions": "agent" });
    await page.goto(`${srv.url}/#/workflows/reddit`);
    await expect(tid(page, "ready")).toHaveAttribute("data-state", "attention");
    await expect(tid(page, "ready")).toContainText("Step “scan” needs to search the web, and Claude Code would refuse it.");

    // Run asks first, although the workflow has no form of its own.
    await tid(page, "workflow-run").click();
    await expect(tid(page, "start-run-access")).toContainText("would refuse it");
    await expect(tid(page, "start-run-start")).toHaveText("Start anyway");
    expect((await srv.api("GET", "/api/runs")).body).toHaveLength(0);
    await tid(page, "start-run-allow").click();
    await expect(page).toHaveURL(/#\/runs\/1/);
    expect((await ends(chief, srv, 1)).run.status).toBe("completed");
    const argv = steps(chief).at(-1)!.argv;
    expect(argv.slice(argv.indexOf("--allowedTools"))).toEqual(expect.arrayContaining(["WebSearch", "WebFetch"]));
    expect(argv).not.toContain("--dangerously-skip-permissions");
    expect(argv, "the web and nothing else").not.toContain("Bash");
    expect((await access(srv, "other")).items, "that workflow only").toHaveLength(1);

    await page.goto(`${srv.url}/#/workflows/reddit`);
    await expect(tid(page, "ready")).toHaveAttribute("data-state", "ready");
    await expect(tid(page, "ready-allowed")).toContainText("web search");
    await tid(page, "ready-take-back-web").click();
    await expect(tid(page, "ready")).toHaveAttribute("data-state", "attention");
    await tid(page, "ready-allow").click();
    await expect(tid(page, "ready")).toHaveAttribute("data-state", "ready");
    await page.setViewportSize({ width: 375, height: 760 });
    await page.goto(`${srv.url}/#/workflows/other`);
    await expect(tid(page, "ready-allow")).toBeVisible();
    expect(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { await srv.stop(); }
});

test("E26.10-2 a refused search stops the run at once, and the run's one button allows it and goes on from that step", async ({ chief, page }) => {
  chief.importWorkflow(`name: reddit
agent: antigravity
nodes:
  - { id: before, type: agent, mcp: [], prompt: 'List the groups. ${fake({ output: { n: 1 } })}' }
  - { id: scan, type: agent, mcp: [], prompt: 'Use web search to find threads. ${fake({ refused: "search_web", then_ms: 20_000, output: { ok: true } })}' }
edges: [before -> scan]
`);
  const srv = await chief.serve({ env: env(chief) });
  try {
    await srv.api("PUT", "/api/settings", { "agent-permissions": "agent" });
    const t0 = Date.now();
    const id = (await srv.api("POST", "/api/runs", { workflow: "reddit" })).body.run.id;
    const d = await ends(chief, srv, id);
    expect(d.run.status).toBe("failed");
    expect(Date.now() - t0, "not after the agent had tried everything else").toBeLessThan(12_000);
    expect(d.node_runs.at(-1).error).toBe("Antigravity was not allowed to use search_web: nobody is there to approve it during a run, and its own settings do not allow it.");
    expect(steps(chief), "and it is not asked again for its answer").toHaveLength(2);

    await page.goto(`${srv.url}/#/runs/${id}/full`);
    await expect(tid(page, "run-fix")).toContainText("cannot be allowed only that");
    await expect(tid(page, "run-fix-go")).toHaveText("Allow everything for this workflow and continue");
    await tid(page, "run-fix-go").click();
    await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");
    expect(steps(chief), "the step before it is kept").toHaveLength(3);
    expect(steps(chief).at(-1)!.argv).toContain("--dangerously-skip-permissions");
    expect(await access(srv, "reddit")).toEqual({ allowed: ["everything"], items: [] });
    expect((await srv.api("GET", "/api/settings")).body["agent-permissions"], "the setting for every workflow is as it was").toBe("agent");
  } finally { await srv.stop(); }
});

test("E26.10-3 no warning without a reason, a file cannot allow itself anything, and one refused command does not stop a step", async ({ chief }) => {
  const home = env(chief);
  chief.importWorkflow(one("never", "claude-code", "Do not use web search. Never run a command. Summarise the text."));
  chief.importWorkflow(one("web", "claude-code", "Use web search to find threads."));
  chief.importWorkflow(one("cmd", "claude-code", `Run the tests. ${fake({ tools: [{ name: "Bash", result: DENIED, is_error: true }], output: { ok: true } })}`));
  chief.importWorkflow(one("searched", "opencode", "Use web search to find threads."));
  chief.importWorkflow(one("self", "claude-code", "Use web search to find threads.") + "allow: [everything]\n");
  const srv = await chief.serve({ env: home });
  const needs = async (name: string) => (await access(srv, name)).items.map((i: any) => `${i.need}>${i.allow}`);
  try {
    await srv.api("PUT", "/api/settings", { "agent-permissions": "agent" });
    expect(await needs("never")).toEqual([]);
    expect(await needs("searched"), "never seen to refuse").toEqual([]);
    expect(await needs("web")).toEqual(["web>web"]);
    if ((await srv.api("GET", "/api/workflows/self")).status === 200) expect((await access(srv, "self")).allowed).toEqual([]);
    expect((await srv.api("POST", "/api/workflows/web/access", { allow: "root" })).status).toBe(400);

    const id = (await srv.api("POST", "/api/runs", { workflow: "cmd" })).body.run.id;
    expect((await ends(chief, srv, id)).run.status, "it found another way").toBe("completed");

    // The CLI's own settings are believed.
    writeFileSync(join(home.CLAUDE_CONFIG_DIR, "settings.json"), JSON.stringify({ permissions: { allow: ["WebSearch"] } }));
    expect(await needs("web")).toEqual([]);

    // Kept under a new name, and gone with the workflow.
    await srv.api("POST", "/api/workflows/web/access", { allow: "web" });
    const def = (await srv.api("GET", "/api/workflows/web")).body.definition;
    await srv.api("PUT", "/api/workflows/renamed", { definition: { ...def, name: "renamed" }, rename_from: "web" });
    expect((await access(srv, "renamed")).allowed).toEqual(["web"]);
  } finally { await srv.stop(); }
});

test("E26.10-4 running again, resuming and starting from saved values ask first too, and a refusal told only on stderr stops the step", async ({ chief, page }) => {
  chief.importWorkflow(`name: reddit\nagent: antigravity\nnodes:\n  - { id: scan, type: agent, mcp: [], prompt: 'Use web search to find threads. ${fake({ refused_quietly: "search_web", output: { ok: true } })}' }\n`);
  const srv = await chief.serve({ env: env(chief) });
  const runs = async () => (await srv.api("GET", "/api/runs")).body.length;
  try {
    await srv.api("PUT", "/api/settings", { "agent-permissions": "agent" });
    const d = await ends(chief, srv, (await srv.api("POST", "/api/runs", { workflow: "reddit" })).body.run.id);
    expect(d.node_runs.at(-1).error).toContain("Antigravity was not allowed to use search_web");
    expect(steps(chief), "not asked a second time").toHaveLength(1);
    expect(d.fix.text, "there are no steps before it").not.toContain("are kept");

    const asks = async () => {
      await expect(tid(page, "start-run-access")).toContainText("Step “scan” needs to search the web");
      await tid(page, "start-run-close").click();
      await expect(tid(page, "start-run-panel")).toHaveCount(0);
      expect(await runs(), "nothing starts unasked").toBe(1);
    };
    await page.goto(`${srv.url}/#/runs/1/full`);
    await tid(page, "btn-rerun").click();
    await asks();
    await tid(page, "btn-resume").click();
    await asks();
    expect(steps(chief)).toHaveLength(1);

    const set = (await srv.api("POST", "/api/input-sets", { workflow: "reddit", name: "mine", values: {} })).body;
    await page.goto(`${srv.url}/#/runs?tab=input-data`);
    await tid(page, `input-set-start-${set.id}`).click();
    await asks();

    await page.goto(`${srv.url}/#/runs/1/full`);
    await tid(page, "btn-rerun").click();
    await tid(page, "start-run-allow").click();
    await expect(page).toHaveURL(/#\/runs\/2/);
    await expect(tid(page, "start-run-panel")).toHaveCount(0);
    expect((await ends(chief, srv, 2)).run.status).toBe("completed");

    // Allowed now, so it is not asked again.
    await page.goto(`${srv.url}/#/runs/2/full`);
    await tid(page, "btn-rerun").click();
    await expect(page).toHaveURL(/#\/runs\/3/);
  } finally { await srv.stop(); }
});

test("E26.12-1 a run refused on a CLI that can only be allowed everything goes on, in one press, on one that is allowed just what is left", async ({ chief, page }) => {
  chief.importWorkflow(`name: reddit
agent: antigravity
nodes:
  - { id: before, type: agent, mcp: [], prompt: 'List the groups. ${fake({ output: { n: 1 } })}' }
  - { id: scan, type: agent, model: gemini-x, mcp: [], prompt: 'Use web search to find threads. ${fake({ refused_quietly: "search_web", output: { ok: true } })}' }
  - { id: keep, type: agent, mcp: [], prompt: 'Save the threads to notes.md. ${fake({ output: { ok: true } })}' }
edges: [before -> scan, scan -> keep]
`);
  chief.importWorkflow(one("lone", "antigravity", `Use web search to find threads. ${fake({ refused_quietly: "search_web" })}`).replace("mcp: []", "mcp: [only-here]"));
  const mcp = join(chief.dir, "agy-mcp.json");
  writeFileSync(mcp, JSON.stringify({ mcpServers: { "only-here": { command: "x" } } }));
  const srv = await chief.serve({ env: { ...env(chief), FAKE_AGY_MCP: mcp } });
  try {
    await srv.api("PUT", "/api/settings", { "agent-permissions": "agent" });
    const id = (await srv.api("POST", "/api/runs", { workflow: "reddit" })).body.run.id;
    expect((await ends(chief, srv, id)).run.status).toBe("failed");
    await page.setViewportSize({ width: 375, height: 760 });
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    // The step after it would have been the next to stop, so it is in the same question.
    await expect(tid(page, "run-fix-switch")).toHaveText("Use Claude Code instead, allowing only web search and changing files, and continue");
    await expect(tid(page, "run-fix-go")).toHaveText("Allow everything for this workflow and continue");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await tid(page, "run-fix-switch").click();
    await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");

    const went = steps(chief).slice(-2);
    expect(steps(chief), "the step before it is kept").toHaveLength(4);
    for (const c of went) {
      expect(c.argv.slice(c.argv.indexOf("--allowedTools"))).toEqual(expect.arrayContaining(["WebSearch", "Write"]));
      expect(c.argv).not.toContain("--dangerously-skip-permissions");
      expect(c.argv, "a model of the other CLI is not taken along").not.toContain("gemini-x");
    }
    const wf = (await srv.api("GET", "/api/workflows/reddit")).body;
    expect(wf.definition.agent, "its next run starts there").toBe("claude-code");
    expect(await access(srv, "reddit")).toEqual({ allowed: ["web", "files"], items: [] });
    expect((await srv.api("POST", `/api/runs/${id}/switch`)).status, "nothing to take over now").toBe(409);

    // Claude Code does not have this step's server, so it is not offered.
    const lone = (await srv.api("POST", "/api/runs", { workflow: "lone" })).body.run.id;
    const d = await ends(chief, srv, lone);
    expect(d.fix.allow).toBe("everything");
    expect(d.fix.other).toBeUndefined();
  } finally { await srv.stop(); }
});
