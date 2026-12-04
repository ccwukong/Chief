import { expect, fake, test, type Chief, type Server } from "../helpers";

/** 24.1: the same idea from a later run joins the one already kept. */
const WF = `
name: weekly
nodes:
  - { id: collect, type: agent, mcp: [], prompt: 'Collect ${fake({ output: { items: ["a", "b"] } })}' }
  - { id: brief, type: agent, mcp: [], prompt: 'Brief ${fake({ output: { text: "two items" } })}' }
edges: [collect -> brief]
`;
const REPLY = {
  outcome: "Two items were collected and briefed.",
  points: [{ text: "Item b was found", step: "collect" }],
  decisions: [],
  remember: [],
  learn: [{ idea: "Item b is the one that slips.", why: "It was found and then briefed.", here: "The brief named it.", next: "When you brief, look for item b first.", step: "collect" }],
  open: [],
  lessons: [],
  new_since_last: [],
};
const rules = (chief: Chief) => chief.file("takeaway-rules.json", JSON.stringify([{ match: "writing the takeaway", over_directive: true, turns: [{ text: "```json\n" + JSON.stringify(REPLY) + "\n```" }] }]));
const ready = async (chief: Chief, srv: Server, runId: number) => {
  await chief.until(async () => (await srv.api("GET", `/api/runs/${runId}/takeaway`)).body.takeaway?.status === "ready");
};
const finished = (chief: Chief, srv: Server, runId: number) => chief.until(async () => (await srv.api("GET", `/api/runs/${runId}`)).body.run.status === "completed");

test("E24.1-1 the same idea from a later run joins the one already on the list", async ({ chief, page }) => {
  expect(chief.importWorkflow(WF).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const first = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, first);
    await ready(chief, srv, first);
    const second = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await finished(chief, srv, second);
    await ready(chief, srv, second);

    const ideas = (await srv.api("GET", "/api/knowledge?workflow=weekly")).body as { statement: string; status: string; sources: { run_id: number }[] }[];
    const slipped = ideas.filter((k) => k.statement === "Item b is the one that slips.");
    expect(slipped).toHaveLength(1);
    expect(slipped[0].sources.map((s) => s.run_id).sort()).toEqual([first, second]);
    expect(slipped[0].status).toBe("standing");

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${srv.url}/#/library`);
    const row = page.getByTestId(/^knowledge-\d+$/).filter({ hasText: "Item b is the one that slips." });
    await expect(row).toContainText("seen in 2 runs");
    await expect(row.locator("a")).toHaveCount(2);
  } finally { await srv.stop(); }
});
