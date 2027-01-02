import type { Page } from "@playwright/test";
import { expect, fake, test, type Chief, type Server, openBot } from "../helpers";

/** Phase 25: less to do before something happens. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const SUMMARY = "## Week in short\n\nThree guides were finished and one is late.";
const REPORT = `
name: team-report
description: Writes a one-page report for a team.
inputs: { report: { length: short } }
input-fields:
  - { path: report.team, label: Team, type: text, required: true }
  - { path: report.length, label: Length, type: text }
  - { path: report.focus, label: Focus, type: text }
nodes:
  - { id: find, type: agent, mcp: [], prompt: 'Find the notes about {{inputs.report.team}}. ${fake({ output: { notes: 4 } })}' }
  - { id: write, type: agent, mcp: [], prompt: 'Write a {{inputs.report.length}} report from {{nodes.find.output}} on {{inputs.report.focus}}. ${fake({ output: { report: SUMMARY } })}' }
edges: ["find -> write"]
`;
const TIDY = `
name: tidy-files
description: Proposes what to file and asks before moving it.
nodes:
  - { id: look, type: agent, mcp: [], prompt: 'List what is there. ${fake({ output: { files: 12 } })}' }
  - { id: agree, type: gate, kind: approve, message: "Move these files?", value: "{{nodes.look.output}}" }
  - { id: move, type: agent, mcp: [], prompt: 'Move what was agreed. ${fake({ output: { moved: 7 } })}' }
edges: ["look -> agree", "agree -> move"]
`;
/** Fails with its one retry, and works the next time it is run. */
const LINKS = `
name: check-links
description: Lists the broken links.
nodes:
  - { id: scan, type: agent, mcp: [], prompt: 'Scan the pages. ${fake({ by_start: [{ error: "The site did not answer." }, { error: "The site did not answer." }, { output: { broken: 0 } }] })}' }
`;
const start = async (srv: Server, workflow: string, inputs?: unknown): Promise<number> => (await srv.api("POST", "/api/runs", { workflow, inputs })).body.run.id;
const reaches = (chief: Chief, srv: Server, id: number, status: string) => chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === status);
/** The person's view of a finished or waiting run: Playwright otherwise starts with "How it ran" open. */
const asPerson = (page: Page) => page.addInitScript(() => sessionStorage.setItem("chief-run-fold", "closed"));
const block = (value: unknown) => "```chief-run\n" + JSON.stringify(value) + "\n```";

test("E25.1-1 Chief opens on Today: what needs you, what is ready, what comes next, and a box that finds the workflow", async ({ chief, page }) => {
  for (const y of [REPORT, TIDY, LINKS]) expect(chief.importWorkflow(y).code).toBe(0);
  const srv = await chief.serve();
  try {
    const asked = await start(srv, "tidy-files"), failed = await start(srv, "check-links"), done = await start(srv, "team-report", { report: { team: "north", focus: "" } });
    await reaches(chief, srv, asked, "waiting_gate");
    await reaches(chief, srv, failed, "failed");
    await reaches(chief, srv, done, "completed");
    const sched = (await srv.api("POST", "/api/schedules", { workflow: "team-report", cron: "0 10 * * *", inputs: { report: { team: "north", focus: "" } } })).body.id;

    const t = (await srv.api("GET", "/api/today")).body;
    expect(t.needs.map((n: any) => [n.kind, n.workflow])).toEqual([["question", "tidy-files"], ["failed", "check-links"]]);
    expect(t.ready.map((r: any) => r.run_id)).toEqual([done]);
    expect(t.coming.map((s: any) => s.schedule_id)).toEqual([sched]);

    await page.goto(srv.url);
    await expect(tid(page, "nav-today")).toHaveAttribute("aria-current", "page");
    await expect(tid(page, `today-question-${asked}`)).toContainText("Move these files?");
    await expect(tid(page, `today-failed-${failed}`)).toContainText("The site did not answer.");
    await expect(tid(page, `today-failed-${failed}`), "in plain words").not.toContainText("error_during_execution");
    await expect(tid(page, `today-ready-${done}`)).toContainText("Three guides were finished");
    await expect(tid(page, `today-coming-${sched}`)).toContainText("team-report");

    await tid(page, "today-ask").fill("write the team report");
    await expect(tid(page, "today-match-team-report")).toBeVisible();
    await expect(tid(page, "today-match-tidy-files")).toHaveCount(0);
    expect(chief.calls().some((c) => c.prompt.includes("write the team report")), "no agent was asked while typing").toBe(false);
    await tid(page, "today-ask").fill("");

    await page.setViewportSize({ width: 375, height: 800 });
    expect(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 900 });

    await reaches(chief, srv, await start(srv, "check-links"), "completed");
    await expect(tid(page, `today-failed-${failed}`), "a later success settles it").toHaveCount(0);
    await tid(page, `today-question-${asked}`).click();
    await expect(tid(page, "gate-approve")).toBeVisible();
  } finally { await srv.stop(); }
});

test("E25.2-1 Run starts at once when nothing is asked, and otherwise from one form with the defaults filled in", async ({ chief, page }) => {
  for (const y of [REPORT, TIDY]) expect(chief.importWorkflow(y).code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/workflows/tidy-files`);
    await tid(page, "workflow-run").click();
    await expect(page).toHaveURL(/#\/runs\/1\/full$/);

    await page.goto(`${srv.url}/#/workflows/team-report`);
    await tid(page, "workflow-run").click();
    const panel = tid(page, "start-run-panel");
    await expect(panel).toBeVisible();
    await expect(tid(page, "start-run-inputs-report.length-input")).toHaveValue("short");
    await expect(panel, "no placeholder names").not.toContainText("{{inputs");
    await expect(tid(page, "start-run-start")).toBeDisabled();
    await expect(tid(page, "start-run-hint")).toHaveText("Still needed: Team");
    await tid(page, "start-run-inputs-report.team-input").fill("north");
    await tid(page, "start-run-keep").click();
    await tid(page, "start-run-keep-name").fill("North");
    await tid(page, "start-run-start").click();
    await expect(page).toHaveURL(/#\/runs\/2\/full$/);
    await reaches(chief, srv, 2, "completed");
    expect((await srv.api("GET", "/api/runs/2")).body.run.inputs).toEqual({ report: { team: "north", length: "short", focus: "" } });
    expect((await srv.api("GET", "/api/input-sets?workflow=team-report")).body.map((s: any) => s.name)).toEqual(["North"]);

    await page.goto(`${srv.url}/#/workflows/team-report`);
    await tid(page, "workflow-run").click();
    await expect(tid(page, "start-run-inputs-report.team-input"), "a new run starts from the defaults").toHaveValue("");
    await tid(page, "start-run-same").click();
    await expect(tid(page, "start-run-inputs-report.team-input")).toHaveValue("north");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  } finally { await srv.stop(); }
});

test("E25.3-1 Chief bot offers a run with the values it was given, and only the person starts it, once", async ({ chief, page }) => {
  expect(chief.importWorkflow(REPORT).code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/today`);
    const wrong = block({ workflow: "team-report", inputs: { team: "south" } });
    const right = `I can write it for south.\n\n${block({ workflow: "team-report", inputs: { report: { team: "south" } } })}`;
    await tid(page, "today-ask").fill(`write it for south ${fake({ text: wrong }, { text: right })}`);
    await page.keyboard.press("Enter");
    await expect(tid(page, "assistant-run")).toContainText("Team: south", { timeout: 20_000 });
    expect(chief.calls().at(-1)!.prompt, "the wrong name was sent back").toContain('"team-report" does not ask for team');
    expect((await srv.api("GET", "/api/runs")).body, "offered, not started").toEqual([]);

    const turn = (await srv.api("GET", "/api/assistant")).body.conversation.at(-1).id;
    await tid(page, "assistant-run-start").click();
    await expect(page).toHaveURL(/#\/runs\/1\/full$/);
    expect((await srv.api("POST", `/api/assistant/turns/${turn}/start`)).body.run.id, "the same run").toBe(1);
    expect((await srv.api("GET", "/api/runs")).body).toHaveLength(1);
    await page.goto(`${srv.url}/#/today`);
    await expect(tid(page, "assistant-started")).toBeVisible();

    await tid(page, "today-ask").fill(`a long one ${fake({ text: `Which team?\n\n${block({ workflow: "team-report", inputs: { report: { length: "long" } } })}` })}`);
    await tid(page, "today-ask-send").click();
    await expect(tid(page, "assistant-run-missing")).toHaveText("Still needed: Team", { timeout: 20_000 });
    await tid(page, "assistant-run-form").last().click();
    await expect(tid(page, "start-run-inputs-report.length-input")).toHaveValue("long");
    await tid(page, "start-run-inputs-report.team-input").fill("east");
    await tid(page, "start-run-start").click();
    await expect.poll(async () => (await srv.api("GET", "/api/runs/2")).body.run?.inputs?.report).toEqual({ length: "long", focus: "", team: "east" });
  } finally { await srv.stop(); }
});

test("E25.4-1 A proposed workflow is run once, and is on the list only when it is kept", async ({ chief, page }) => {
  expect(chief.importWorkflow(TIDY).code).toBe(0);
  const srv = await chief.serve();
  const names = async () => (await srv.api("GET", "/api/workflows")).body.map((w: any) => w.name).sort();
  try {
    const wf = { name: "capital-list", description: "Lists capitals.", nodes: [{ id: "list", type: "agent", mcp: [], prompt: "List the Nordic capitals." }] };
    await srv.api("POST", "/api/assistant", { place: "today", question: `list the Nordic capitals ${fake({ text: "I would do this:\n\n```chief-workflow\n" + JSON.stringify(wf) + "\n```" })}` });
    await page.goto(`${srv.url}/#/today`);
    await openBot(page);
    await expect(tid(page, "assistant-proposal-steps")).toContainText("List the Nordic capitals.");
    await expect(tid(page, "assistant-proposal-once")).toHaveText("Run it now");
    await expect(tid(page, "assistant-proposal-create")).toHaveText("Save to my workflows");
    await tid(page, "assistant-proposal-once").click();
    await expect(tid(page, "run-result")).toBeVisible();
    expect(await names()).toEqual(["tidy-files"]);
    await tid(page, "run-keep").click();
    await expect(tid(page, "schedule-this-add")).toBeVisible();
    expect(await names()).toEqual(["capital-list", "tidy-files"]);

    const again = await srv.api("POST", "/api/runs/once", { definition: { ...wf, name: "tidy-files" } });
    expect(again.body.run.workflow_name).toBe("tidy-files-2");
    expect((await srv.api("GET", "/api/workflows/tidy-files")).body.version, "the one with that name is untouched").toBe(1);
  } finally { await srv.stop(); }
});

test("E25.5-1 A run opens on its result or its question, and the steps are under How it ran", async ({ chief, page }) => {
  for (const y of [REPORT, TIDY, LINKS]) expect(chief.importWorkflow(y).code).toBe(0);
  const srv = await chief.serve();
  try {
    const done = await start(srv, "team-report", { report: { team: "north", focus: "" } }), asked = await start(srv, "tidy-files"), failed = await start(srv, "check-links");
    await reaches(chief, srv, done, "completed");
    await reaches(chief, srv, asked, "waiting_gate");
    await reaches(chief, srv, failed, "failed");
    await asPerson(page);
    await page.goto(`${srv.url}/#/runs/${done}/full`);
    await expect(tid(page, "run-result")).toContainText("Three guides were finished");
    await expect(tid(page, "node-tabs")).toHaveCount(0);
    const y = async (id: string) => (await tid(page, id).boundingBox())!.y;
    expect(await y("run-result")).toBeLessThan(await y("run-how"));
    await tid(page, "run-how-toggle").click();
    await expect(tid(page, "node-tabs")).toBeVisible();

    await page.goto(`${srv.url}/#/runs/${asked}/full`);
    await expect(tid(page, "gate-approve")).toBeVisible();
    await expect(tid(page, "node-tabs")).toHaveCount(0);
    await tid(page, "gate-approve").click();
    await expect(tid(page, "run-result")).toBeVisible();

    await page.goto(`${srv.url}/#/runs/${failed}/full`);
    await expect(tid(page, "node-tab-scan")).toBeVisible();
    // A run that ends on a question: its result is the work before it, not the answer.
    chief.importWorkflow(`name: ends-asking\nnodes:\n  - { id: make, type: agent, mcp: [], prompt: 'Make it. ${fake({ output: { made: "a plan for spring" } })}' }\n  - { id: ok, type: gate, kind: input, message: "Anything to change?" }\nedges: ["make -> ok"]\n`);
    const ends = await start(srv, "ends-asking");
    await reaches(chief, srv, ends, "waiting_gate");
    const gate = (await srv.api("GET", `/api/runs/${ends}`)).body.gates[0].id;
    await srv.api("POST", `/api/gates/${gate}/answer`, { answer: { text: "no, thanks" } });
    await reaches(chief, srv, ends, "completed");
    await page.goto(`${srv.url}/#/runs/${ends}/full`);
    await expect(tid(page, "run-result")).toContainText("a plan for spring");
    await expect(tid(page, "run-result")).not.toContainText("no, thanks");
    expect(JSON.stringify((await srv.api("GET", "/api/today")).body.ready.find((r: any) => r.run_id === ends).output)).toContain("a plan for spring");
    await page.goto(`${srv.url}/#/runs/${done}/full?step=find`);
    await expect(tid(page, "node-details")).toHaveAttribute("data-for", "find");
  } finally { await srv.stop(); }
});

test("E25.6-1 A good run is put on a schedule with its own inputs, in days and a time", async ({ chief, page }) => {
  expect(chief.importWorkflow(REPORT).code).toBe(0);
  const srv = await chief.serve();
  try {
    const inputs = { report: { team: "north", focus: "" } };
    const run = await start(srv, "team-report", inputs);
    await reaches(chief, srv, run, "completed");
    await page.goto(`${srv.url}/#/runs/${run}/full`);
    await tid(page, "schedule-this-when-days").selectOption("1-5");
    await tid(page, "schedule-this-when-time").fill("10:00");
    await tid(page, "schedule-this-add").click();
    await expect(tid(page, "schedule-this")).toContainText("every weekday at 10:00");
    const [s, ...more] = (await srv.api("GET", "/api/schedules")).body;
    expect(more).toEqual([]);
    expect([s.cron, s.inputs]).toEqual(["0 10 * * 1-5", inputs]);

    await page.goto(`${srv.url}/#/schedules`);
    await tid(page, "schedule-when-days").selectOption("5");
    await expect(tid(page, "schedule-cron")).toHaveValue("0 9 * * 5");
    await tid(page, "schedule-cron").fill("*/20 * * * *");
    await expect(tid(page, "schedule-when-days")).toHaveValue("custom");
  } finally { await srv.stop(); }
});

test("E25.7-1 A workflow is described in words, and the canvas is the Advanced tab", async ({ chief, page }) => {
  expect(chief.importWorkflow(REPORT).code).toBe(0);
  expect(chief.importWorkflow(`
name: publish-page
description: Checks a page and waits until it is online.
nodes:
  - { id: online, type: wait, every: 30m, deadline: 2d, until: "{{check.output.ok}}", check: { type: agent, prompt: "See whether the page is online." } }
  - { id: agree, type: gate, kind: approve, message: "Publish it?" }
  - { id: read, type: agent, prompt: "Read the page {{inputs.page}}: {{inputs.notes}}" }
edges: ["read -> agree", "agree -> online"]
`).code).toBe(0);
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/workflows`);
    await expect(tid(page, "workflow-row-publish-page")).toContainText("waits until it is online");
    await tid(page, "workflow-row-publish-page").getByRole("link", { name: "publish-page" }).click();
    await expect(tid(page, "workflow-description")).toHaveText("Checks a page and waits until it is online.");
    const steps = tid(page, "workflow-steps").locator("[data-who]");
    await expect(steps).toHaveCount(4);
    await expect(steps.nth(0)).toHaveText("AgentRead the page.");
    await expect(steps.nth(1)).toHaveText("YouAsks you to approve: Publish it?");
    await expect(steps.nth(2)).toContainText("looking again every 30 minutes, for up to 2 days");
    await expect(tid(page, "workflow-asks")).toContainText("page");
    await tid(page, "workflows-tab-designer").click();
    await expect(page).toHaveURL(/#\/designer\/publish-page$/);
    await expect(tid(page, "btn-run")).toBeVisible();
    await page.goto(`${srv.url}/#/workflows/team-report`);
    await expect(tid(page, "workflow-asks-report.team")).toHaveText("Team");
    await expect(tid(page, "workflow-asks-report.length")).toContainText("already filled in");
  } finally { await srv.stop(); }
});
