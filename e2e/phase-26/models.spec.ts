import type { Page } from "@playwright/test";
import { expect, fake, FAKE_ANTIGRAVITY, FAKE_GROK, pickModel, showSettings, test, type Chief, type Server } from "../helpers";

/** Task 26.6: one list of models, one default, and "Runs with" beside Run. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const CLIS = { CHIEF_GROK_BIN: FAKE_GROK, CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY };
const OK = fake({ output: { ok: true } });
const finish = async (chief: Chief, srv: Server, workflow: string) => {
  const id = (await srv.api("POST", "/api/runs", { workflow })).body.run.id;
  await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");
};
/** The CLI and model of each call since `from`. */
const used = (chief: Chief, from = 0) => chief.calls().slice(from).map((c) => {
  const at = c.argv.indexOf("--model");
  return `${c.cli ?? "claude"}:${at < 0 ? "default" : c.argv[at + 1]}`;
});

test("E26.6-1 a model is chosen without choosing its CLI first", async ({ chief, page }) => {
  chief.importWorkflow(`name: one\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A ${OK}' }\n`);
  const srv = await chief.serve({ env: CLIS });
  const settings = async () => (await srv.api("GET", "/api/settings")).body;
  try {
    await page.goto(`${srv.url}/#/settings`);
    await expect(tid(page, "setting-model")).toHaveAttribute("data-loaded", "true", { timeout: 20_000 });
    await tid(page, "setting-model").click();
    await tid(page, "setting-model-search").fill("neon");
    await expect(tid(page, "setting-model-list").getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(tid(page, "setting-model")).toHaveText("Gemini 4 Neon (High) · Antigravity");
    await expect.poll(async () => (await settings())["default-model"]).toEqual({ agent: "antigravity", model: "gemini-4-neon-high" });
    expect((await settings())["default-adapter"]).toBe("antigravity");
    expect((await srv.api("PUT", "/api/settings", { "default-model": { agent: "nope" } })).status).toBe(400);

    // Another setting saved from the same page leaves it alone.
    await tid(page, "setting-notify").uncheck();
    await expect.poll(async () => (await settings()).notify).toBe(false);
    expect((await settings())["default-model"]).toEqual({ agent: "antigravity", model: "gemini-4-neon-high" });

    await finish(chief, srv, "one");
    expect(used(chief)).toEqual(["antigravity:gemini-4-neon-high"]);
    await srv.api("POST", "/api/assistant", { question: `hello ${fake({ text: "hi" })}` });
    expect(used(chief, 1), "what is asked of Chief runs on it too").toEqual(["antigravity:gemini-4-neon-high"]);

    // The CLI it is on cannot be switched off under it.
    await showSettings(page, "advanced");
    await expect(tid(page, "setting-bot-model")).toContainText("Gemini 4 Neon (High) · Antigravity");
  } finally { await srv.stop(); }
});

test("E26.6-2 Runs with changes a workflow's model, its steps keep theirs, and one model can be used for every step", async ({ chief, page }) => {
  chief.importWorkflow(`name: two\nagent: claude-code\nnodes:\n  - { id: plain, type: agent, mcp: [], prompt: 'A ${OK}' }\n  - { id: own, type: agent, model: opus, mcp: [], prompt: 'B ${OK}' }\nedges: [plain -> own]\n`);
  const srv = await chief.serve({ env: CLIS });
  const def = async () => (await srv.api("GET", "/api/workflows/two")).body.definition;
  try {
    await page.goto(`${srv.url}/#/workflows/two`);
    await pickModel(page, "workflow-model", "grok-build", "grok-build-fast");
    await expect.poll(def).toMatchObject({ agent: "grok-build", model: "grok-build-fast", nodes: [{ id: "plain" }, { id: "own", agent: "claude-code", model: "opus" }] });
    await expect(tid(page, "workflow-own-models")).toContainText("own (Opus 5.5 · Claude Code)");
    await finish(chief, srv, "two");
    expect(used(chief)).toEqual(["grok-build:grok-build-fast", "claude:opus"]);

    await tid(page, "workflow-one-model").click();
    await expect(tid(page, "workflow-own-models")).toHaveCount(0);
    expect((await def()).nodes[1].model).toBeUndefined();
    await finish(chief, srv, "two");
    expect(used(chief, 2)).toEqual(["grok-build:grok-build-fast", "grok-build:grok-build-fast"]);

    await pickModel(page, "workflow-model", null);
    await expect.poll(async () => { const d = await def(); return [d.agent, d.model]; }).toEqual([undefined, undefined]);
    await expect(tid(page, "workflow-model")).toHaveText("Claude Code's default (default)");
  } finally { await srv.stop(); }
});

test("E26.6-3 a step that names only a model runs on the CLI that has it, and a workflow's model needs its CLI", async ({ chief }) => {
  chief.importWorkflow(`name: moved\nnodes:\n  - { id: a, type: agent, model: sonnet, mcp: [], prompt: 'A ${OK}' }\n`);
  const srv = await chief.serve({ env: CLIS });
  try {
    await srv.api("PUT", "/api/settings", { "default-model": { agent: "antigravity", model: null } });
    await srv.api("GET", "/api/models/all");
    await finish(chief, srv, "moved");
    expect(used(chief)).toEqual(["claude:sonnet"]);
    const r = chief.importWorkflow(`name: half\nmodel: opus\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A' }\n`);
    expect(r.code).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("`model` needs `agent` beside it");
  } finally { await srv.stop(); }
});

test("E26.6-4 on a phone the picker fits the screen, and Escape closes only the list", async ({ chief, page }) => {
  chief.importWorkflow(`name: small\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'A' }\n`);
  const srv = await chief.serve({ env: CLIS });
  try {
    await page.setViewportSize({ width: 375, height: 700 });
    await page.goto(`${srv.url}/#/workflows/small`);
    await expect(tid(page, "workflow-model")).toHaveAttribute("data-loaded", "true", { timeout: 20_000 });
    await tid(page, "workflow-model").click();
    const list = (await tid(page, "workflow-model-list").boundingBox())!;
    expect(list.x).toBeGreaterThanOrEqual(0);
    expect(list.x + list.width).toBeLessThanOrEqual(375);
    expect(list.y + list.height).toBeLessThanOrEqual(700);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.keyboard.press("ArrowDown");
    await expect(tid(page, "workflow-model-none")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tid(page, "workflow-model-list")).toHaveCount(0);
    await expect(tid(page, "workflow-model")).toBeFocused();
  } finally { await srv.stop(); }
});
