import type { Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, fake, roomyLayout, test } from "../helpers";

const tid = (page: Page, id: string) => page.getByTestId(id);

test("E19.3-2 the designer has a Check block: a command, its timeout and input, and the sandbox", async ({ chief, page }) => {
  expect(chief.importWorkflow("name: checked\nnodes:\n  - { id: tests, type: check, command: 'npm test' }\n").code).toBe(0);
  const srv = await chief.serve();
  await roomyLayout(srv);
  const node = async () => (await srv.api("GET", "/api/workflows/checked")).body.definition.nodes[0];
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${srv.url}/#/designer/checked`);
    await expect(tid(page, "palette-check")).toBeVisible();
    await expect(tid(page, "flow-node-tests")).toContainText("npm test");
    await tid(page, "flow-node-tests").click();
    await expect(tid(page, "node-command")).toHaveValue("npm test");
    await tid(page, "node-command").fill("npm run lint");
    await expect.poll(async () => (await node()).command).toBe("npm run lint");
    await tid(page, "node-sandbox-network").check();
    await expect.poll(async () => (await node()).sandbox?.network).toBe(true);
  } finally {
    await srv.stop();
  }
});

test("E19.4-2 the run page shows a gate's repository changes beside what is proposed", async ({ chief, page }) => {
  const repo = join(chief.dir, "svc");
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args]);
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-qm", "init");
  expect(chief.importWorkflow(`
name: changer
repo: { path: "${repo}" }
nodes:
  - { id: edit, type: agent, mcp: [], prompt: 'edit ${fake({ write_file: { path: "a.txt", content: "b\\n" }, output: { ok: true } })}' }
  - { id: ship, type: gate, kind: approve, value: ship it }
edges: [edit -> ship]
`).code).toBe(0);
  chief.run(["run", "changer"]);
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/runs/1`);
    await expect(tid(page, "gate-changes")).toContainText("1 file since");
    await expect(tid(page, "gate-changes-diff")).toContainText("-a");
    await expect(tid(page, "gate-changes-diff")).toContainText("+b");
  } finally {
    await srv.stop();
  }
});

test("E19.7-2 the designer and the run panel say what a run usually takes, from past runs only", async ({ chief, page }) => {
  expect(chief.importWorkflow(`name: priced\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'a ${fake({ tokens: { in: 1000, out: 200 }, output: { ok: 1 } })}' }\n`).code).toBe(0);
  expect(chief.importWorkflow("name: fresh\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n").code).toBe(0);
  chief.run(["run", "priced"]);
  const srv = await chief.serve();
  await roomyLayout(srv);
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${srv.url}/#/designer/priced`);
    await tid(page, "tab-workflow").click();
    await expect(tid(page, "wf-estimate")).toContainText("about 1,200 tokens");
    await expect(tid(page, "wf-estimate")).toContainText("last 1 completed run");
    await expect(tid(page, "wf-estimate"), "cost stays hidden (15.24)").not.toContainText("$");
    await page.goto(`${srv.url}/#/designer/fresh`);
    await tid(page, "tab-workflow").click();
    await expect(tid(page, "wf-estimate")).toContainText("No completed run yet");
  } finally {
    await srv.stop();
  }
});

test("E20.1-3 the designer's Workflow tab sets a trigger: its command, how often, and network access", async ({ chief, page }) => {
  expect(chief.importWorkflow("name: plain\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: x }\n").code).toBe(0);
  const srv = await chief.serve();
  await roomyLayout(srv);
  const def = async () => (await srv.api("GET", "/api/workflows/plain")).body.definition;
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    // The workflow arrives late: nothing can be typed that it would then replace.
    let arrive = () => {};
    const held = new Promise<void>((ok) => { arrive = ok; });
    await page.route("**/api/workflows/plain", async (route) => { await held; await route.continue(); });
    await page.goto(`${srv.url}/#/designer/plain`);
    await tid(page, "tab-workflow").click();
    await expect(tid(page, "wf-trigger-command")).toBeDisabled();
    arrive();
    await tid(page, "wf-trigger-command").fill("cat items.json");
    await tid(page, "wf-trigger-every").fill("10m");
    await tid(page, "wf-trigger-network").check();
    await expect.poll(async () => (await def()).trigger).toMatchObject({ command: "cat items.json", every: "10m", sandbox: { network: true } });
    await tid(page, "wf-trigger-command").fill("");
    await expect.poll(async () => (await def()).trigger, "an empty command removes the trigger").toBeUndefined();
  } finally {
    await srv.stop();
  }
});

test("E20.3-2 a step's window is set in its panel, beside whether it can be undone", async ({ chief, page }) => {
  expect(chief.importWorkflow("name: timed\nnodes:\n  - { id: ship, type: agent, mcp: [], prompt: x }\n").code).toBe(0);
  const srv = await chief.serve();
  await roomyLayout(srv);
  const node = async () => (await srv.api("GET", "/api/workflows/timed")).body.definition.nodes[0];
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${srv.url}/#/designer/timed`);
    await tid(page, "flow-node-ship").click();
    await tid(page, "node-window-days").fill("mon-fri");
    await tid(page, "node-window-hours").fill("09:00-17:00");
    await expect.poll(async () => (await node()).window).toEqual({ days: "mon-fri", hours: "09:00-17:00" });
    await tid(page, "node-window-days").fill("");
    await tid(page, "node-window-hours").fill("");
    await expect.poll(async () => (await node()).window, "emptied, it is gone").toBeUndefined();
  } finally {
    await srv.stop();
  }
});
