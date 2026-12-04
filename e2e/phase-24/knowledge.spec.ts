import { expect, fake, test, type Chief, type Server } from "../helpers";

/** 24.2: gists are saved only when the person picks them. */
const WF = (name: string) => `
name: ${name}
nodes:
  - { id: collect, type: agent, mcp: [], prompt: 'Collect ${fake({ output: { ok: true } })}' }
`;
const reply = (idea: string) => ({
  outcome: "Done.",
  points: [{ text: "A point", step: "collect" }],
  decisions: [], remember: [], open: [], lessons: [], new_since_last: [],
  learn: [{ idea, why: "Because it showed up.", here: "Here.", next: "Next time, check it.", step: "collect" }],
});
const rules = (chief: Chief) => chief.file("gist-rules.json", JSON.stringify([
  { match: "writing the takeaway", over_directive: true, turns: [{ text: "```json\n" + JSON.stringify(reply("Keep the count at the top.")) + "\n```" }] },
]));
const ready = async (chief: Chief, srv: Server, runId: number) => {
  await chief.until(async () => (await srv.api("GET", `/api/runs/${runId}/takeaway`)).body.takeaway?.status === "ready");
};
const finished = (chief: Chief, srv: Server, runId: number) => chief.until(async () => (await srv.api("GET", `/api/runs/${runId}`)).body.run.status === "completed");

test("E24.1-1 a finished run does not file a gist on its own", async ({ chief }) => {
  expect(chief.importWorkflow(WF("weekly")).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const run = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, run);
    await ready(chief, srv, run);
    expect((await srv.api("GET", "/api/gists")).body).toEqual([]);
  } finally { await srv.stop(); }
});

test("E24.2-1 suggestions wait to be picked, and Gists lists what was saved for each workflow", async ({ chief, page }) => {
  expect(chief.importWorkflow(WF("weekly")).code).toBe(0);
  expect(chief.importWorkflow(WF("other")).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const run = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, run);
    await ready(chief, srv, run);
    expect((await srv.api("GET", "/api/gists")).body).toEqual([]);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${srv.url}/#/runs/${run}/full`);
    await expect(page.getByTestId("gist-suggest")).toContainText("Keep the count at the top.");
    await page.getByTestId("gist-pick-0").click();
    await page.getByTestId("gist-own").fill("Look at item b first.");
    await page.getByTestId("gist-save").click();
    await expect.poll(async () => (await srv.api("GET", `/api/gists?run=${run}`)).body).toHaveLength(2);

    const other = (await srv.api("POST", "/api/runs", { workflow: "other" })).body.run.id;
    await finished(chief, srv, other);
    await ready(chief, srv, other);
    expect((await srv.api("POST", `/api/runs/${other}/gists`, { picked: [0], note: "" })).status).toBe(201);

    await page.goto(`${srv.url}/#/gists`);
    await expect(page.getByTestId("gist-group-weekly")).toContainText("Keep the count at the top.");
    await expect(page.getByTestId("gist-group-weekly")).toContainText("Look at item b first.");
    await expect(page.getByTestId("gist-group-other")).toContainText("Keep the count at the top.");
    await page.getByTestId("gist-workflow").selectOption("weekly");
    await expect(page.getByTestId("gist-group-other")).toHaveCount(0);
    await expect(page.getByText("Look at item b first.")).toBeVisible();
  } finally { await srv.stop(); }
});
