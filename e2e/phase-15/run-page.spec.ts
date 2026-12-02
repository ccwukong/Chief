import { expect, test } from "../helpers";
import type { Page } from "@playwright/test";

/** Task 15.23: run-page actions follow the request, not the reload, and a driven run is polled when the stream is silent. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const RULES = JSON.stringify([{ match: "slow-step", turns: [{ sleep_ms: 120_000, output: { ok: true } }] }]);

test("E15.23-1 Cancel releases its button at once, even when the record takes seconds to come back", async ({ chief, page }) => {
  const srv = await chief.serve({ env: { FAKE_CLAUDE_RULES: chief.file("rules.json", RULES) } });
  try {
    chief.importWorkflow("name: slow\nnodes:\n  - { id: a, type: agent, prompt: 'slow-step' }\n");
    const started = await srv.api("POST", "/api/runs", { workflow: "slow" });
    const id = started.body.run.id as number;
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status).toBe("running");

    await page.goto(`${srv.url}/#/runs/${id}`);
    await expect(tid(page, "btn-cancel")).toBeEnabled();

// Every record refetch takes 5 s; installed after the first load so the page itself is not held up.
    await page.route("**/api/runs/*", async (route) => {
      if (route.request().method() === "GET" && /\/api\/runs\/\d+$/.test(route.request().url())) await new Promise((r) => setTimeout(r, 5000));
      await route.fallback();
    });

    const t0 = Date.now();
    await tid(page, "btn-cancel").click();
    await expect.poll(async () => tid(page, "btn-cancel").evaluate((el) => el.getAttribute("aria-busy") === "true"), { timeout: 4000 }).toBe(false);
    expect(Date.now() - t0, "the button was released without the 5 s refetch").toBeLessThan(5000);

// Either shape counts: a live driver records `requested_action: "cancel"`, otherwise `status` becomes
// "cancelled" at once and `requested_action` is reset to null.
    const accepted = async () => (await srv.api("GET", `/api/runs/${id}`)).body.run;
    await expect.poll(async () => { const r = await accepted(); return r.status === "cancelled" || r.requested_action === "cancel"; }, { timeout: 20_000 }).toBe(true);

// The slow refetch lands, or the safety-net poll asks.
    await expect(tid(page, "run-status")).toHaveText("cancelled", { timeout: 30_000 });
  } finally {
    await srv.stop();
  }
});

test("E15.23-2 with the event stream gone, the page still finds a run that was cancelled elsewhere", async ({ chief, page }) => {
  const srv = await chief.serve({ env: { FAKE_CLAUDE_RULES: chief.file("rules.json", RULES) } });
  try {
    chief.importWorkflow("name: slow\nnodes:\n  - { id: a, type: agent, prompt: 'slow-step' }\n");
    const started = await srv.api("POST", "/api/runs", { workflow: "slow" });
    const id = started.body.run.id as number;
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status).toBe("running");

    await page.route("**/api/runs/*/events*", (route) => route.abort());
    await page.goto(`${srv.url}/#/runs/${id}`);
    await expect(tid(page, "run-status")).toHaveText("running");

    await srv.api("POST", `/api/runs/${id}/cancel`);
// The safety-net poll runs every 10 s while the run is not stopped.
    await expect(tid(page, "run-status")).toHaveText("cancelled", { timeout: 25_000 });
  } finally {
    await srv.stop();
  }
});

test("E15.23-3 the Cancel button says Cancelling… and cannot be pressed again while the request is in flight", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    chief.importWorkflow("name: gated\nnodes:\n  - { id: g, type: gate, kind: approve, value: ship it }\n");
    const started = await srv.api("POST", "/api/runs", { workflow: "gated" });
    const id = started.body.run.id as number;
    await expect.poll(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status).toBe("waiting_gate");

// Fake an in-flight cancel in the response; the real window is milliseconds.
    await page.route("**/api/runs/*", async (route) => {
      if (route.request().method() !== "GET" || !/\/api\/runs\/\d+$/.test(route.request().url())) return route.fallback();
      const res = await route.fetch();
      const body = await res.json();
      body.run.status = "running";
      body.run.requested_action = "cancel";
      await route.fulfill({ response: res, json: body });
    });

    await page.goto(`${srv.url}/#/runs/${id}`);
    await expect(tid(page, "btn-cancel")).toHaveText("Cancelling…");
    await expect(tid(page, "btn-cancel")).toBeDisabled();
  } finally {
    // The page keeps polling: let go of its requests before the server stops, or one in flight fails the case (18.6).
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await srv.stop();
  }
});
