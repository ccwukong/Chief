import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, fake, showStep, test, type Server } from "../helpers";

/**
 * Tasks 16.1–16.4: a step's output is read, not decoded.
 *
 * A result is free-form JSON, and the run page showed it as JSON: a tree of names and values, a document inside a text
 * field as its markdown source, the contract's own `status` and `side_effects` in among the answer, a finished run
 * opening on its first step with every row closed, and — at a gate — a person asked to judge JSON in a text box. These
 * cases hold the reading view (16.1), the result first and the step that matters open (16.2), gates that show what is
 * judged (16.3), and Find and Download on what is read (16.4). In all of them the JSON itself stays one click away.
 */
const tid = (page: Page, id: string) => page.getByTestId(id);

/** Start a run and wait for the status the case is about. */
async function runTo(srv: Server, workflow: string, status: string): Promise<number> {
  const run = await srv.api("POST", "/api/runs", { workflow, inputs: {} });
  expect(run.status).toBe(201);
  const id = run.body.run.id as number;
  await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run?.status, { timeout: 30_000 }).toBe(status);
  return id;
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
const flushed = (page: Page) => expect.poll(() => page.evaluate(() => (window as any).__chiefDraftWrites)).toBe(0);

test("E16.1-1 an output is shown for reading by default: prose formatted, facts labelled, a table, and the JSON one click away", async ({ chief, page }) => {
  const result = {
    status: "ok",
    itinerary_markdown: "## Day 1\n\n- Fly to **Hanoi**\n- Check in",
    city: "Hanoi",
    nights: 3,
    "pr-url": "https://example.test/pr/12",
    flights: [{ code: "VN1", from: "SGN", to: "HAN" }, { code: "VN2", from: "HAN", to: "SGN" }],
    tags: ["food", "walk"],
    hotel: { name: "Old Quarter Inn", stars: 4 },
    notes: "",
    side_effects: [{ kind: "booking", ref: "B-7", url: "https://example.test/b/7", how_to_undo: "cancel B-7" }],
  };
  chief.importWorkflow(`name: trip\nnodes:\n  - { id: plan, type: agent, prompt: 'Plan the trip ${fake({ output: result })}' }\n`);
  const srv = await chief.serve();
  try {
    const id = await runTo(srv, "trip", "completed");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 1400, height: 950 });
    await page.goto(`${srv.url}/#/runs/${id}`);
    const out = tid(page, "node-output");
    await expect(out).toBeVisible();

    // Reading is the view nobody chose: nothing is stored, and that means Reading.
    await expect(out).toHaveAttribute("data-view", "reading");
    await expect(tid(page, "node-output-reading")).toHaveAttribute("aria-pressed", "true");
    const field = (name: string) => out.locator(`[data-reading-field="${name}"]`);

    // A document in a text field is a document: under its field's name as a person writes it, formatted.
    await expect(out.getByRole("heading", { name: "Itinerary markdown" })).toBeVisible();
    await expect(field("itinerary_markdown").getByRole("heading", { name: "Day 1" })).toBeVisible();
    await expect(field("itinerary_markdown").locator("strong")).toHaveText("Hanoi");
    await expect(field("itinerary_markdown").locator("li")).toHaveCount(2);
    expect(await out.innerText(), "no markdown source on the page").not.toContain("## Day 1");

    // Short values are facts, each beside its label; a link can be clicked.
    await expect(field("city")).toContainText("City");
    await expect(field("city")).toContainText("Hanoi");
    await expect(field("nights")).toContainText("3");
    await expect(field("pr-url")).toContainText("Pr url");
    await expect(field("pr-url").getByRole("link")).toHaveAttribute("href", "https://example.test/pr/12");
    await expect(field("notes")).toContainText("(empty)");

    // Rows that are alike are a table; plain values are a list; a nested part has its own heading.
    await expect(field("flights").locator("th")).toHaveText(["Code", "From", "To"]);
    await expect(field("flights").locator("tbody tr")).toHaveCount(2);
    await expect(field("flights").locator("tbody tr").first().locator("td")).toHaveText(["VN1", "SGN", "HAN"]);
    await expect(field("tags").locator("li")).toHaveText(["food", "walk"]);
    await expect(out.getByRole("heading", { name: "Hotel" })).toBeVisible();
    await expect(field("hotel")).toContainText("Old Quarter Inn");

    // The contract's bookkeeping is not part of the answer: no status, and the side effects are "What it did".
    await expect(field("status")).toHaveCount(0);
    await expect(field("side_effects")).toHaveCount(0);
    const did = out.locator('[data-reading="effects"]');
    await expect(did).toContainText("What it did");
    await expect(did.getByRole("link", { name: "booking · B-7" })).toHaveAttribute("href", "https://example.test/b/7");

    // Copy is still the JSON as recorded, whatever the view.
    await tid(page, "node-output-copy").click();
    expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toMatchObject(result);

    // The JSON is one click away and unchanged; the tree is the third view.
    await tid(page, "node-output-json").click();
    await expect(out).toHaveAttribute("data-view", "json");
    expect(JSON.parse((await out.textContent())!)).toMatchObject(result);
    await tid(page, "node-output-parsed").click();
    await expect(out).toHaveAttribute("data-view", "parsed");
    await expect(out.locator('[data-json-field="status"] [data-json="text"]')).toHaveText("ok");

    // The choice is remembered, as it was when there were two views; choosing Reading again stores nothing.
    await flushed(page);
    await expect.poll(async () => (await srv.api("GET", "/api/drafts")).body["ui:json-view"]).toBe("parsed");
    await page.reload();
    await expect(tid(page, "node-output")).toHaveAttribute("data-view", "parsed");
    await tid(page, "node-output-reading").click();
    await expect(tid(page, "node-output")).toHaveAttribute("data-view", "reading");
    await expect.poll(async () => "ui:json-view" in (await srv.api("GET", "/api/drafts")).body, "Reading is the absence of a choice").toBe(false);

    // A phone: the table scrolls inside its own box, and the page does not scroll sideways.
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(tid(page, "node-output").locator('[data-reading-field="flights"] table')).toBeVisible();
    expect(await sideways(page), "no sideways scroll at 375 px").toBe(false);
  } finally {
    await srv.stop();
  }
});

test("E16.1-2 a map step's output reads as one part per item, with that item's status and its own result or error", async ({ chief, page }) => {
  chief.importWorkflow(`name: each\nnodes:\n  - id: handle\n    type: map\n    over: [alpha, beta]\n    node: { type: agent, prompt: 'handle {{item}} ${fake({ output: { handled: true, note: "done with care" } })}' }\n`);
  const srv = await chief.serve();
  try {
    const id = await runTo(srv, "each", "completed");
    const recorded = (await srv.api("GET", `/api/runs/${id}`)).body.node_runs.find((n: any) => n.node_id === "handle" && n.parent_node_run_id == null).output;
    expect(recorded.map((x: any) => [x.item, x.status])).toEqual([["alpha", "completed"], ["beta", "completed"]]);

    await page.setViewportSize({ width: 1400, height: 950 });
    await page.goto(`${srv.url}/#/runs/${id}`);
    const out = tid(page, "node-output");
    await expect(out).toHaveAttribute("data-view", "reading");
    const items = out.locator('[data-reading="items"] > section');
    await expect(items).toHaveCount(2);
    // Titled by the item, with how it went in the same colours a step's status has everywhere else.
    await expect(items.nth(0).getByRole("heading", { name: /alpha/ })).toBeVisible();
    await expect(items.nth(1).getByRole("heading", { name: /beta/ })).toBeVisible();
    await expect(items.nth(0).locator('[data-status="completed"]')).toBeVisible();
    // The body is that item's own result, read the same way — and without its own bookkeeping.
    await expect(items.nth(0).locator('[data-reading-field="handled"]')).toContainText("yes");
    await expect(items.nth(0).locator('[data-reading-field="note"]')).toContainText("done with care");
    await expect(out.locator('[data-reading-field="side_effects"]')).toHaveCount(0);
  } finally {
    await srv.stop();
  }
});

test("E16.2-1 a finished run shows its result first and opens on its last step, with the output above a folded input", async ({ chief, page }) => {
  chief.importWorkflow(`name: three
nodes:
  - { id: collect, type: agent, prompt: 'collect ${fake({ output: { headline: "Three sources found", sources: 3 } })}' }
  - { id: draft, type: agent, prompt: 'draft ${fake({ output: { words: 120 } })}' }
  - { id: publish, type: agent, prompt: 'publish ${fake({ output: { summary_markdown: "## Published\n\nThe piece is **live**.", url: "https://example.test/post/9" } })}' }
edges: [collect -> draft, draft -> publish]
`);
  chief.importWorkflow(`name: stops\nnodes:\n  - { id: fine, type: agent, prompt: 'fine ${fake({ output: { ok: 1 } })}' }\n  - { id: breaks, type: agent, prompt: 'breaks ${fake({ error: "the service said no" })}' }\n  - { id: never, type: agent, prompt: 'never' }\nedges: [fine -> breaks, breaks -> never]\n`);
  const srv = await chief.serve();
  try {
    const id = await runTo(srv, "three", "completed");
    await page.setViewportSize({ width: 1400, height: 950 });
    await page.goto(`${srv.url}/#/runs/${id}`);

    // The result: the output of the step nothing follows, readable, above the diagram and the steps.
    const card = tid(page, "run-result");
    await expect(card).toBeVisible();
    const result = tid(page, "run-result-publish");
    await expect(result).toHaveAttribute("data-view", "reading");
    await expect(result.getByRole("heading", { name: "Published" })).toBeVisible();
    await expect(result.locator("strong")).toHaveText("live");
    await expect(card, "only the final step's output is the result").not.toContainText("Three sources found");
    const top = async (testid: string) => (await tid(page, testid).boundingBox())!.y;
    expect(await top("run-result")).toBeLessThan(await top("run-diagram"));
    expect(await top("run-result")).toBeLessThan(await top("timeline"));
    // It has the same switch as a step's output, and the JSON is what was recorded.
    await tid(page, "run-result-publish-json").click();
    await expect(result).toContainText('"url": "https://example.test/post/9"');
    await tid(page, "run-result-publish-reading").click();

    // The step in view is the last one that finished, not the first; its details are open without a click.
    await expect(tid(page, "node-tab-publish")).toHaveAttribute("data-state", "active");
    await expect(tid(page, "node-details")).toHaveAttribute("data-for", "publish");
    await expect(page.locator('[data-testid^="node-run-"][data-node-id="publish"]')).toHaveAttribute("aria-expanded", "true");
    // Output first and visible; the prompt is folded under it, one click away, and nothing of it was dropped.
    await expect(tid(page, "node-output")).toBeVisible();
    await expect(tid(page, "node-output").getByRole("heading", { name: "Published" })).toBeVisible();
    await expect(tid(page, "node-input")).toBeHidden();
    expect(await tid(page, "node-input-fold").evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    expect(await top("node-output-section")).toBeLessThan(await top("node-input-fold"));
    await tid(page, "node-input-toggle").click();
    await expect(tid(page, "node-input")).toBeVisible();
    await expect(tid(page, "node-input")).toContainText("Output contract (required by the orchestrator running you)");

    // Another step's closed row previews its output in words, not as the start of its JSON.
    await showStep(page, "collect");
    await expect(tid(page, "node-details")).toHaveCount(0);
    const collect = (await page.locator('[data-testid^="node-run-"][data-node-id="collect"]').getAttribute("data-testid"))!.replace("node-run-", "");
    const preview = tid(page, `node-out-${collect}`);
    await expect(preview).toContainText("Headline: Three sources found");
    await expect(preview).toContainText("Sources: 3");
    await expect(preview).not.toContainText("{");
    await expect(preview).not.toContainText("side_effects");

    // A run that stopped has no result yet, and it opens on the step that failed — not on the last one that finished.
    const failed = await runTo(srv, "stops", "failed");
    await page.goto(`${srv.url}/#/runs/${failed}`);
    await expect(tid(page, "run-status")).toHaveText("failed");
    // `.last()`: a step that was tried again has a tab per attempt, and the one that matters is its latest.
    await expect(page.locator('[data-testid="node-tab-breaks"]').last()).toHaveAttribute("data-state", "active");
    await expect(tid(page, "run-result")).toHaveCount(0);
  } finally {
    await srv.stop();
  }
});

test("E16.3-1 a gate shows what is being judged for reading, with the box to edit it one click away", async ({ chief, page }) => {
  const post = { title: "Release notes", body_markdown: "## Changes\n\n- **Faster** runs\n- Fewer clicks", status: "draft" };
  chief.importWorkflow(`name: judge
nodes:
  - { id: write, type: agent, prompt: 'write ${fake({ output: { post, notes: "## Notes\n\nChecked by **two** people." } })}' }
  - { id: ok, type: gate, kind: approve, value: "{{nodes.write.output.post}}", message: "Publish **this**?" }
  - { id: how, type: gate, kind: input, summary: "{{nodes.write.output.post}}", message: "Anything to add?" }
  - { id: last, type: gate, kind: input, summary: "{{nodes.write.output.notes}}", message: "And the notes?" }
edges: [write -> ok, ok -> how, how -> last]
`);
  const srv = await chief.serve();
  try {
    const id = await runTo(srv, "judge", "waiting_gate");
    await page.setViewportSize({ width: 1400, height: 950 });
    await page.goto(`${srv.url}/#/runs/${id}`);

    // The question is markdown, and what is proposed is read, not decoded: no text box until it is asked for.
    await expect(tid(page, "gate-message").locator("strong")).toHaveText("this");
    const reading = tid(page, "gate-reading");
    await expect(reading).toBeVisible();
    await expect(reading.getByRole("heading", { name: "Changes" })).toBeVisible();
    await expect(reading.locator('[data-reading-field="title"]')).toContainText("Release notes");
    await expect(reading.locator("strong")).toHaveText("Faster");
    // Everything in the value is shown here: a `status` in it is part of what is judged, unlike a step's own.
    await expect(reading.locator('[data-reading-field="status"]')).toContainText("draft");
    await expect(tid(page, "gate-value")).toHaveCount(0);

    // Editing is one click away, on the same JSON text as before; and back again.
    await tid(page, "gate-edit").click();
    await expect(tid(page, "gate-value")).toHaveValue(/"title": "Release notes"/);
    await expect(tid(page, "gate-reading")).toHaveCount(0);
    await tid(page, "gate-edit-cancel").click();
    await expect(tid(page, "gate-reading")).toBeVisible();

    // Approved as read: the answer carries no value, exactly as an unedited approval always has.
    await tid(page, "gate-approve").click();
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.gates.find((g: any) => g.node_id === "ok")?.answer).toEqual({ decision: "approve" });

    // An input gate's summary is read the same way when it is a value …
    await expect(tid(page, "gate-message")).toHaveText("Anything to add?");
    const summary = tid(page, "gate-summary");
    await expect(summary.locator('[data-reading-field="title"]')).toContainText("Release notes");
    await expect(summary.getByRole("heading", { name: "Changes" })).toBeVisible();
    await tid(page, "gate-text").fill("no");
    await tid(page, "gate-submit").click();
    // … and as the markdown it is when it is text.
    await expect(tid(page, "gate-message")).toHaveText("And the notes?");
    await expect(tid(page, "gate-summary").getByRole("heading", { name: "Notes" })).toBeVisible();
    await expect(tid(page, "gate-summary").locator("strong")).toHaveText("two");
    await tid(page, "gate-text").fill("fine");
    await tid(page, "gate-submit").click();
    await expect(tid(page, "run-status")).toHaveText("completed", { timeout: 30_000 });
  } finally {
    await srv.stop();
  }
});

test("E16.4-1 Find counts and marks what it matches in an output, and Download saves the reading view as Markdown", async ({ chief, page }) => {
  const result = { report_markdown: "# Report\n\nAlpha beta. alpha again.\n\n- ALPHA item", owner: "alpha team", count: 2 };
  chief.importWorkflow(`name: report\nnodes:\n  - { id: only, type: agent, prompt: 'report ${fake({ output: result })}' }\n`);
  const srv = await chief.serve();
  try {
    const id = await runTo(srv, "report", "completed");
    await page.setViewportSize({ width: 1400, height: 950 });
    await page.goto(`${srv.url}/#/runs/${id}`);
    await expect(tid(page, "node-output")).toHaveAttribute("data-view", "reading");
    const marked = () => page.evaluate(() => (CSS as any).highlights?.get("chief-find")?.size ?? 0);

    // Find: any case, counted in what is on the page (the passage three times, the owner once), and painted.
    await expect(tid(page, "node-output-find-count")).toHaveCount(0);
    await tid(page, "node-output-find").fill("alpha");
    await expect(tid(page, "node-output-find-count")).toHaveText("4 matches");
    await expect.poll(marked).toBe(4);
    await tid(page, "node-output-find").fill("item");
    await expect(tid(page, "node-output-find-count")).toHaveText("1 match");
    await expect.poll(marked).toBe(1);
    await tid(page, "node-output-find").fill("zebra");
    await expect(tid(page, "node-output-find-count")).toHaveText("No matches");
    await expect.poll(marked).toBe(0);
    await tid(page, "node-output-find").fill("");
    await expect(tid(page, "node-output-find-count")).toHaveCount(0);

    // Find and Download belong to the reading view: the JSON view has neither.
    await tid(page, "node-output-json").click();
    await expect(tid(page, "node-output-find")).toHaveCount(0);
    await expect(tid(page, "node-output-download")).toHaveCount(0);
    await tid(page, "node-output-reading").click();

    // Download: the step's output as a Markdown file named for the run and the step.
    const save = async (button: string) => {
      const [file] = await Promise.all([page.waitForEvent("download"), tid(page, button).click()]);
      return { name: file.suggestedFilename(), text: readFileSync((await file.path())!, "utf8") };
    };
    const step = await save("node-output-download");
    expect(step.name).toBe(`run-${id}-only.md`);
    expect(step.text).toContain("- **Owner:** alpha team");
    expect(step.text).toContain("- **Count:** 2");
    expect(step.text).toContain("## Report markdown\n\n# Report\n\nAlpha beta. alpha again.");
    expect(step.text, "the reading view, not the JSON").not.toContain('"report_markdown"');
    expect(step.text).not.toContain("side_effects");

    // The result card has both too, and its file is the run's result.
    await tid(page, "run-result-only-find").fill("ALPHA");
    await expect(tid(page, "run-result-only-find-count")).toHaveText("4 matches");
    const whole = await save("run-result-only-download");
    expect(whole.name).toBe(`run-${id}-result.md`);
    expect(whole.text).toBe(step.text);
  } finally {
    await srv.stop();
  }
});
