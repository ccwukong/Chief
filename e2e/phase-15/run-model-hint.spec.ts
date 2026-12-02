import { expect, fake, test } from "../helpers";
import type { Page } from "@playwright/test";

/** Task 15.111: a model-refused step says so, and one model can be applied to every step that failed the same way. */
const tid = (page: Page, id: string) => page.getByTestId(id);

/** A recorded model/account refusal the hint must recognise. */
const REFUSED = "agent reported an error: Bad Request: checking third-party user token: bad request: Personal Access Tokens are not supported for this endpoint";

test("E15.111-1 a step refused for its model says so, and one model can be set for every step that failed the same way", async ({ chief, page }) => {
// The first failure stops the run, so `second` never starts; it has no model of its own either.
  chief.importWorkflow(`name: refused
nodes:
  - { id: first, type: agent, prompt: 'A ${fake({ error: REFUSED })}' }
  - { id: second, type: agent, prompt: 'B ${fake({ output: { ok: 2 } })}' }
edges: [first -> second]
`);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 950 });
    const started = await srv.api("POST", "/api/runs", { workflow: "refused", inputs: {} });
    expect(started.status).toBe(201);
    const runId = started.body.run.id as number;
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${runId}`)).body.run.status, { timeout: 30_000 }).toBe("failed");
    await page.goto(`${srv.url}/#/runs/${runId}`);
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "failed");

    const help = tid(page, "node-failed-help-1");
    await expect(help).toContainText("model or account was refused");
    await expect(help).toContainText("default model");
    chief.importWorkflow(`name: plain\nnodes:\n  - { id: only, type: agent, prompt: 'X ${fake({ error: "the script printed nothing" })}' }\n`);
    const other = await srv.api("POST", "/api/runs", { workflow: "plain", inputs: {} });
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${other.body.run.id}`)).body.run.status, { timeout: 30_000 }).toBe("failed");
    await page.goto(`${srv.url}/#/runs/${other.body.run.id}`);
    const plainHelp = page.locator('[data-testid^="node-failed-help-"]').first();
    await expect(plainHelp).toContainText("This step failed.");
    await expect(plainHelp).not.toContainText("model or account was refused");

    await page.goto(`${srv.url}/#/runs/${runId}`);
    await tid(page, "node-tab-first").click();
// `node-run-<attempt id>`
    const row = page.locator('[data-testid^="node-run-"][data-node-id="first"]').first();
    await expect(row).toBeVisible();
    await row.click();
    await expect(tid(page, "step-model-hint")).toContainText("refused by its model or account");
    await expect(tid(page, "step-model-hint")).toContainText("the CLI's default model");
    await expect(tid(page, "step-model-others")).toHaveCount(0);

    await tid(page, "step-model-select").selectOption("sonnet");
    await expect(tid(page, "step-model-others")).toContainText("One more step of this run has no model");
    await expect(tid(page, "step-model-others")).toContainText("second");
    await expect(tid(page, "step-model-others-apply")).toContainText("sonnet");

// Read back from the server: the definition the run will resume with.
    await tid(page, "step-model-others-apply").click();
    await expect.poll(async () => {
      const d = (await srv.api("GET", `/api/runs/${runId}`)).body;
      return d.run.definition.nodes.map((n: any) => n.model ?? null);
    }, { timeout: 15_000 }).toEqual(["sonnet", "sonnet"]);
    await expect(tid(page, "step-model-others")).toHaveCount(0);

// The first step's fake always errors, so this run cannot complete; resume is covered by E15.90-1.
    const settled = (await srv.api("GET", `/api/runs/${runId}`)).body.run.definition.nodes.filter((n: any) => n.type === "agent");
    expect(settled.map((n: any) => n.model), "every agent step names a model now").toEqual(["sonnet", "sonnet"]);

    const bad = await srv.api("POST", `/api/runs/${runId}/steps/model`, { model: "opus", nodes: ["first", "nope"] });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.body.error).toContain("nope");
    const after = (await srv.api("GET", `/api/runs/${runId}`)).body;
    expect(after.run.definition.nodes.map((n: any) => n.model), "the good step was not changed either").toEqual(["sonnet", "sonnet"]);
  } finally {
    await srv.stop();
  }
});
