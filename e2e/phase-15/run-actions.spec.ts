import type { Page } from "@playwright/test";
import { expect, fake, test } from "../helpers";

/** Tasks 15.90, 15.117: the run page's actions — only those that apply — and rerun from a step. */
const tid = (page: Page, id: string) => page.getByTestId(id);

/** Action buttons that are drawn, not merely enabled. */
async function actions(page: Page): Promise<string[]> {
  return page.locator('[data-testid="run-actions"] button').evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-testid") ?? "?"));
}

test("E15.90-1 a stopped run offers only what applies, and a cancelled run cannot be resumed", async ({ chief, page }) => {
  chief.importWorkflow("name: gated\nnodes:\n  - { id: ask, type: gate, kind: approve, value: ship it }\n");
  chief.importWorkflow(`name: quick\nnodes:\n  - { id: a, type: agent, prompt: 'hello ${fake({ output: { ok: 1 } })}' }\n`);
  chief.importWorkflow(`name: broken\nnodes:\n  - { id: a, type: agent, prompt: 'go ${fake({ error: "connection refused" })}' }\n`);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 950 });

    const gated = await srv.api("POST", "/api/runs", { workflow: "gated" });
    const gatedId = gated.body.run.id;
    await page.goto(`${srv.url}/#/runs/${gatedId}`);
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "waiting_gate");
    expect(await actions(page)).toEqual(["btn-pause", "btn-cancel"]);

    await tid(page, "btn-cancel").click();
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "cancelled");
    expect(await actions(page)).toEqual(["btn-rerun", "btn-delete-run"]);
    const refused = await srv.api("POST", `/api/runs/${gatedId}/resume`);
    expect(refused.status, "resume on a cancelled run is refused").toBeGreaterThanOrEqual(400);
    expect(refused.body.error).toContain("cancelled");
    expect(refused.body.error).toContain("only paused, interrupted or failed");

// Move the pointer off: a ghost button takes a hover tint, and Cancel was just clicked.
    await page.mouse.move(700, 700);
// Let the hover tint's transition fade out before reading the background.
    await page.waitForTimeout(400);
    const bin = await tid(page, "btn-delete-run").evaluate((el) => {
      const cs = getComputedStyle(el);
      return { border: cs.borderWidth, bg: cs.backgroundColor, glyph: !!el.querySelector("svg"), text: (el.textContent ?? "").trim(), label: el.getAttribute("aria-label") };
    });
    expect(bin.border).toBe("0px");
    expect(bin.bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(bin.glyph, "a drawn bin, not the word Delete").toBe(true);
    expect(bin.text).toBe("");
    expect(bin.label, "and it still says what it does to a screen reader").toBe("Delete this run");
    await tid(page, "btn-delete-run").click();
    await expect(tid(page, "confirm-delete")).toContainText(`Delete run #${gatedId}?`);
    await expect(tid(page, "confirm-delete")).toContainText("cannot be undone");
    await tid(page, "confirm-delete-keep").click();

    await tid(page, "btn-rerun").click();
    await expect(page).toHaveURL(/#\/runs\/\d+$/);
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${gatedId}`)).body.run.status).toBe("cancelled");

    const done = await srv.api("POST", "/api/runs", { workflow: "quick", inputs: {} });
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${done.body.run.id}`)).body.run.status, { timeout: 20_000 }).toBe("completed");
    await page.goto(`${srv.url}/#/runs/${done.body.run.id}`);
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "completed");
    expect(await actions(page)).toEqual(["btn-rerun", "btn-delete-run"]);

    const failed = await srv.api("POST", "/api/runs", { workflow: "broken", inputs: {} });
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${failed.body.run.id}`)).body.run.status, { timeout: 20_000 }).toBe("failed");
    await page.goto(`${srv.url}/#/runs/${failed.body.run.id}`);
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "failed");
    expect(await actions(page)).toEqual(["btn-resume", "btn-rerun", "btn-delete-run"]);
    const resumed = await srv.api("POST", `/api/runs/${failed.body.run.id}/resume`);
    expect(resumed.status).toBe(200);
    expect(resumed.body.run.id).toBe(failed.body.run.id);
  } finally {
    await srv.stop();
  }
});

test("E15.90-2 a run in flight has no Resume, and a finished one has no Pause or Cancel", async ({ chief, page }) => {
  chief.importWorkflow("name: gated\nnodes:\n  - { id: ask, type: gate, kind: approve, value: ship it }\n");
  const srv = await chief.serve();
  try {
    const run = await srv.api("POST", "/api/runs", { workflow: "gated" });
    await page.setViewportSize({ width: 1400, height: 950 });
    await page.goto(`${srv.url}/#/runs/${run.body.run.id}`);
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "waiting_gate");
    for (const gone of ["btn-resume", "btn-rerun", "btn-delete-run"]) {
      await expect(tid(page, gone), `${gone} is not drawn while the run is going`).toHaveCount(0);
    }
    await expect(tid(page, "run-actions")).toHaveAttribute("data-state", "waiting_gate");

    await tid(page, "btn-cancel").click();
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "cancelled");
    for (const gone of ["btn-pause", "btn-cancel", "btn-resume"]) {
      await expect(tid(page, gone), `${gone} is not drawn on a cancelled run`).toHaveCount(0);
    }
    await expect(tid(page, "run-actions")).toHaveAttribute("data-state", "cancelled");
  } finally {
    await srv.stop();
  }
});

test("E15.117-1 a run can be run again from a step onwards, keeping the earlier steps' results", async ({ chief, page }) => {
  chief.importWorkflow(`name: chain
nodes:
  - { id: one, type: agent, mcp: [], prompt: 'ONE ${fake({ output: { value: "from-one" } })}' }
  - { id: two, type: agent, mcp: [], prompt: 'TWO reads {{nodes.one.output.value}} ${fake({ output: { value: "from-two" } })}' }
  - { id: three, type: agent, mcp: [], prompt: 'THREE reads {{nodes.two.output.value}} ${fake({ output: { ok: 1 } })}' }
edges: [one -> two, two -> three]
`);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1400, height: 950 });
    const first = await srv.api("POST", "/api/runs", { workflow: "chain", inputs: {} });
    const id = first.body.run.id as number;
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status, { timeout: 30_000 }).toBe("completed");
    const callsBefore = chief.calls().length;

    await page.goto(`${srv.url}/#/runs/${id}`);
    await expect(tid(page, "btn-rerun")).toHaveText("Run again — new run");
    await tid(page, "btn-rerun-menu").click();
    const menu = tid(page, "rerun-menu");
    await expect(menu).toContainText("keep the results they returned in this run");
    await expect(tid(page, "rerun-from-two")).toContainText("two");
    await expect(tid(page, "rerun-from-one"), "the first step is the button itself").toHaveCount(0);

// Wait for the address to change: the old `/runs/<id>` also matches the pattern below.
    await tid(page, "rerun-from-two").click();
    await expect(page).not.toHaveURL(new RegExp(`/runs/${id}$`));
    await expect(page).toHaveURL(/\/runs\/\d+$/);
    const id2 = Number(page.url().split("/").pop());
    expect(id2).not.toBe(id);
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id2}`)).body.run.status, { timeout: 30_000 }).toBe("completed");

    const ran = chief.calls().slice(callsBefore);
    expect(ran.length, "two steps ran, not three").toBe(2);
    const detail = (await srv.api("GET", `/api/runs/${id2}`)).body;
    expect(detail.run.start_from).toBe("two");
    expect(detail.run.parent_run_id).toBe(id);
    expect(detail.node_runs.map((n: any) => n.node_id)).toEqual(["two", "three"]);
    expect(JSON.stringify(detail.node_runs[0].io.input)).toContain("from-one");
    const transcript = (await srv.api("GET", `/api/runs/${id2}/transcript`)).body as any[];
    const note = transcript.find((m) => m.kind === "resumed_from");
    expect(note?.node_id).toBe("two");
    expect(note?.content).toContain(`run #${id}'s`);

    chief.importWorkflow(`name: solo\nnodes:\n  - { id: only, type: agent, prompt: 'S ${fake({ output: { ok: 1 } })}' }\n`);
    const solo = await srv.api("POST", "/api/runs", { workflow: "solo", inputs: {} });
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${solo.body.run.id}`)).body.run.status, { timeout: 30_000 }).toBe("completed");
    await page.goto(`${srv.url}/#/runs/${solo.body.run.id}`);
    await expect(tid(page, "btn-rerun")).toBeVisible();
    await expect(tid(page, "btn-rerun-menu"), "one step: nothing to choose").toHaveCount(0);

    const bad = await srv.api("POST", `/api/runs/${id}/rerun`, { from: "nope" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("is not a step");
  } finally {
    await srv.stop();
  }
});
