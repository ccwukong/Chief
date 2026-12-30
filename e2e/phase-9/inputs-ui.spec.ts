import type { Page } from "@playwright/test";
import { expect, fake, test as base, type Server, roomyLayout, openInputSetPanel, pressRun } from "../helpers";

const test = base.extend<{ boot: (opts?: { env?: Record<string, string>; compact?: boolean }) => Promise<Server> }>({
  boot: async ({ chief }, use) => {
    const started: Server[] = [];
    // The designer starts with everything open (see roomyLayout), unless a case asks for the compact layout.
    await use(async (opts) => { const s = await chief.serve(opts); started.push(s); if (!opts?.compact) await roomyLayout(s); return s; });
    for (const s of started) await s.stop();
  },
});
const tid = (page: Page, id: string) => page.getByTestId(id);

test("E9.48-3 the Runs page and the designer ask for the inputs a workflow uses, and the run page shows them", async ({ chief, boot, page }) => {
  chief.importWorkflow(`
name: review
inputs: { repo: my-org/app }
nodes:
  - { id: review, type: agent, mcp: [], prompt: 'Review {{inputs.prlink}} in {{inputs.repo}} ${fake({ output: { ok: true } })}' }
`);
  chief.importWorkflow(`
name: plain
inputs: { who: team }
nodes:
  - { id: a, type: agent, mcp: [], prompt: 'hello {{inputs.who}} ${fake({ output: { ok: true } })}' }
`);
  const srv = await boot();

  await page.goto(srv.url + "/#/runs");
  await openInputSetPanel(page);
  await tid(page, "input-set-workflow").selectOption("review");
  await expect(tid(page, "new-run-inputs-field-prlink")).toBeVisible();
  // A new set starts empty (15.125); the workflow's own value is named when it is typed (18.6).
  await expect(tid(page, "new-run-inputs-repo-input")).toHaveValue("");
  await tid(page, "new-run-inputs-repo-input").fill("my-org/app");
  await expect(tid(page, "new-run-inputs-from-workflow-repo")).toBeVisible();
  await tid(page, "input-set-save").click();
  await expect(tid(page, "input-set-start")).toBeDisabled();
  await expect(tid(page, "input-set-start")).toHaveAttribute("title", /prlink/);
  await tid(page, "new-run-inputs-prlink-input").fill("https://x/pull/7");
  await tid(page, "input-set-start").click();
  await expect(tid(page, "run-status")).toHaveText("completed");
  await expect(tid(page, "run-input-prlink")).toContainText("https://x/pull/7");
  await expect(tid(page, "run-input-repo")).toContainText("my-org/app");
  // Open each disclosure by its own state: the outer may already be open (a run from a collection) while the inner starts shut.
  const openIt = async (id: string, summary = true) => {
    const el = tid(page, id);
    if (!(await el.evaluate((n) => (n as HTMLDetailsElement).open))) await el.locator("summary").first().click({ force: !summary });
  };
  await openIt("run-inputs");
  await openIt("run-inputs-json-view");
  await expect(tid(page, "run-inputs-json")).toContainText('"prlink": "https://x/pull/7"');
  await expect(tid(page, "run-inputs-json")).toContainText('"repo": "my-org/app"');
  expect(chief.calls()[0].prompt).toContain("Review https://x/pull/7 in my-org/app");

  await page.goto(srv.url + "/#/designer/review");
  await expect(tid(page, "flow-node-review")).toBeVisible();
  // 25.2: Run asks for what is missing instead of failing on it.
  await tid(page, "btn-run").click();
  await expect(tid(page, "start-run-inputs-repo-input")).toHaveValue("my-org/app");
  await expect(tid(page, "start-run-start")).toBeDisabled();
  await expect(tid(page, "start-run-hint")).toContainText("Still needed");
  await page.keyboard.press("Escape");
  await expect(tid(page, "start-run-panel")).toHaveCount(0);
  await tid(page, "tab-workflow").click();
  await tid(page, "wf-inputs-adopt").click();
  await expect(tid(page, "wf-input-field-0")).toBeVisible();
  await tid(page, "wf-field-value-0-input").fill("https://x/pull/8");
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/review")).body.definition.inputs?.prlink).toBe("https://x/pull/8");
  await pressRun(page);
  await expect(page).toHaveURL(/#\/runs\/2$/);
  await expect(tid(page, "run-status")).toHaveText("completed");
  expect(chief.calls()[1].prompt).toContain("Review https://x/pull/8 in my-org/app");

  await page.goto(srv.url + "/#/designer/plain");
  await expect(tid(page, "flow-node-a")).toBeVisible();
  await expect(tid(page, "btn-run-inputs")).toHaveCount(0);
  await tid(page, "wf-inputs-adopt").click();
  await tid(page, "wf-field-value-0-input").fill("everyone");
  await expect.poll(async () => (await srv.api("GET", "/api/workflows/plain")).body.definition.inputs).toEqual({ who: "everyone" });
  await pressRun(page);
  await expect(page).toHaveURL(/#\/runs\/3$/);
  await expect(tid(page, "run-status")).toHaveText("completed");
  expect(chief.calls()[2].prompt).toContain("hello everyone");
});

test("E9.67-1 every JSON block is coloured the same way, whether it can be edited or not", async ({ chief, boot, page }) => {
  chief.importWorkflow(`name: demo\ninputs: { a: { who: everyone, n: 3, ok: true } }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'Hi {{inputs.a.who}} ${fake({ output: { items: [1, 2], name: "x" } })}' }\n`);
  const srv = await boot();
  const id = (await srv.api("POST", "/api/runs", { workflow: "demo" })).body.run.id as number;
  await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run?.status).toBe("completed");

  await page.goto(`${srv.url}/#/runs/${id}/full`);
  await page.getByText("Inputs this run ran with").click();
  await tid(page, "run-inputs-json-view").locator("summary").click();
  const block = tid(page, "run-inputs-json");
  await expect(block).toHaveText('{\n  "a": {\n    "who": "everyone",\n    "n": 3,\n    "ok": true\n  }\n}');
  for (const kind of ["key", "string", "number", "word"]) await expect(block.locator(`[data-json="${kind}"]`).first()).toBeVisible();
  await expect(page.locator("[data-json-code]").first()).not.toContainText(/^\s*1\s*$/m);
  const colour = (loc: ReturnType<Page["locator"]>) => loc.first().evaluate((el) => getComputedStyle(el).color);
  const readOnly = { key: await colour(block.locator('[data-json="key"]')), number: await colour(block.locator('[data-json="number"]')) };

  await page.goto(`${srv.url}/#/designer/demo`);
  const editor = tid(page, "wf-inputs-code");
  await expect(editor.locator('[data-json="key"]').first()).toBeVisible();
  expect(await colour(editor.locator('[data-json="key"]'))).toBe(readOnly.key);
  expect(await colour(editor.locator('[data-json="number"]'))).toBe(readOnly.number);
});
