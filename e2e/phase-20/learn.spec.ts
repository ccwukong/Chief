import { expect, fake, roomyLayout, test, type Chief, type Server } from "../helpers";

/** Phase 20.8: what earlier runs taught reaches the next run. */
const WF = (learn: boolean, name = "learner") => `
name: ${name}
${learn ? "learn: true\n" : ""}nodes:
  - { id: draft, type: agent, mcp: [], prompt: 'Draft ${fake({ output: { text: "a draft" } })}' }
  - { id: polish, type: agent, mcp: [], prompt: 'Polish ${fake({ output: { text: "polished" } })}' }
edges: [draft -> polish]
`;

const REPLY = {
  outcome: "A draft was written and polished.",
  points: [{ text: "The draft was short", step: "draft" }],
  decisions: [],
  remember: ["The audience is the support team"],
  learn: [{ idea: "Short drafts are polished faster", why: "less to rewrite", here: "this draft", next: "when drafting, keep it under a page", step: "draft" }],
  open: [],
  lessons: [{ text: "Start with the customer's question.", step: "draft" }, { text: "Keep the sign-off.", step: "polish" }],
  new_since_last: [],
};
const rules = (chief: Chief) => chief.file("takeaway-rules.json", JSON.stringify([{ match: "writing the takeaway", over_directive: true, turns: [{ text: "```json\n" + JSON.stringify(REPLY) + "\n```" }] }]));

/** A run to its end and its takeaway written. */
async function runWithTakeaway(chief: Chief, srv: Server, workflow: string): Promise<number> {
  const id = (await srv.api("POST", "/api/runs", { workflow })).body.run.id;
  await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");
  await chief.until(async () => (await srv.api("GET", `/api/runs/${id}/takeaway`)).body.takeaway?.status === "ready");
  return id;
}
const promptOf = (chief: Chief, step: string, nth = -1) => chief.calls().filter((c) => c.prompt.startsWith(step === "draft" ? "Draft" : "Polish")).at(nth)!.prompt;

test("E20.8-1 with learn: true, agent steps are told what the last three runs' takeaways say to carry forward", async ({ chief }) => {
  expect(chief.importWorkflow(WF(true)).code).toBe(0);
  expect(chief.importWorkflow(WF(false, "forgetful")).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on", FAKE_CLAUDE_RULES: rules(chief) } });
  try {
    const first = await runWithTakeaway(chief, srv, "learner");
    expect(promptOf(chief, "draft"), "nothing yet to learn from").not.toContain("What earlier runs of this workflow taught");

    const second = await runWithTakeaway(chief, srv, "learner");
    const draft = promptOf(chief, "draft");
    expect(draft).toContain("## What earlier runs of this workflow taught");
    expect(draft).toContain(`From the takeaways of run #${first}.`);
    expect(draft).toContain("- Short drafts are polished faster (when drafting, keep it under a page)");
    expect(draft).toContain("- The audience is the support team");
    expect(draft).toContain("- For this step: Start with the customer's question.");
    expect(draft, "another step's instruction").not.toContain("Keep the sign-off.");
    expect(promptOf(chief, "polish")).toContain("- For this step: Keep the sign-off.");
    const steps = (await srv.api("GET", `/api/runs/${second}`)).body.node_runs;
    expect(steps.find((n: any) => n.node_id === "draft").input.learned_from).toEqual([first]);

    // The last three completed runs only, newest first; the same point is said once.
    const third = await runWithTakeaway(chief, srv, "learner");
    const fourth = await runWithTakeaway(chief, srv, "learner");
    await runWithTakeaway(chief, srv, "learner");
    const latest = promptOf(chief, "draft");
    expect(latest).toContain(`From the takeaways of runs #${fourth}, #${third}, #${second}.`);
    expect(latest.split("- The audience is the support team").length - 1).toBe(1);

    // Without learn: told nothing.
    const plain = (await srv.api("POST", "/api/runs", { workflow: "forgetful" })).body.run.id;
    await chief.until(async () => (await srv.api("GET", `/api/runs/${plain}`)).body.run.status === "completed");
    expect(promptOf(chief, "draft")).not.toContain("What earlier runs of this workflow taught");
  } finally {
    await srv.stop();
  }
  const v = chief.run(["workflow", "validate", chief.file("quiet.yaml", WF(true, "quiet").replace("learn: true", "learn: true\ntakeaway: false")), "--json"]).json();
  expect(v.warnings.join("\n")).toContain("`takeaway: false` stops them being written");
});

test("E20.8-2 the designer's Workflow tab switches learning from earlier runs on and off", async ({ chief, page }) => {
  expect(chief.importWorkflow(WF(false)).code).toBe(0);
  const srv = await chief.serve();
  await roomyLayout(srv);
  const tid = (id: string) => page.getByTestId(id);
  const learn = async () => (await srv.api("GET", "/api/workflows/learner")).body.definition.learn;
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${srv.url}/#/designer/learner`);
    await tid("tab-workflow").click();
    await expect(tid("wf-learn")).not.toBeChecked();
    await tid("wf-learn").click();
    await expect.poll(learn).toBe(true);
    await page.reload();
    await tid("tab-workflow").click();
    await expect(tid("wf-learn")).toBeChecked();
    await tid("wf-learn").click();
    await expect.poll(learn).toBeUndefined();
  } finally {
    await srv.stop();
  }
});
