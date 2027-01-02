import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, fake, FAKE_ANTIGRAVITY, test, type Chief } from "../helpers";

/** Task 26.5: Start checks that the links open. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const ASKED = "check whether each link below opens";
const WF = (name: string, mcp = "mcp: [github-custom], ") => `name: ${name}
input-fields:
  - { path: link, label: Pull request, type: text, required: true }
  - { path: note, label: Note, type: text }
nodes:
  - { id: read, type: agent, ${mcp}prompt: 'Read {{inputs.link}}. {{inputs.note}} ${fake({ output: { ok: true } })}' }
`;
const answer = (v: object, more: object = {}) => ({ ...more, text: "```json\n" + JSON.stringify({ links: [{ n: 1, ...v }] }) + "\n```" });
const rules = (chief: Chief, ...r: [match: string, turn: object][]) =>
  chief.file("links.json", JSON.stringify(r.map(([match, turn]) => ({ match, over_directive: true, turns: [turn] }))));
const checks = (chief: Chief) => chief.calls().filter((c) => c.prompt.includes(ASKED));

test("E26.5-1 a link the login cannot open is named at its field before the run starts", async ({ chief, page }) => {
  chief.importWorkflow(WF("review"));
  const srv = await chief.serve({ env: { CHIEF_READY_CHECK: "on", FAKE_CLAUDE_RULES: rules(chief,
    ["https://example.test/pr/404", answer({ result: "refused", server: "GitHub Custom", answer: "404 Not Found" })],
    ["https://example.test/pr/7", answer({ result: "open", server: "GitHub Custom" })],
    ["https://example.test/pr/slow", answer({ result: "open", server: "GitHub Custom" }, { sleep_ms: 20_000 })]) } });
  const runs = async () => (await srv.api("GET", "/api/runs")).body.length;
  const link = tid(page, "start-run-inputs-link-input"), go = tid(page, "start-run-start"), wrong = tid(page, "start-run-inputs-problem-link");
  const open = async () => { await page.goto(`${srv.url}/#/workflows/review`); await page.getByRole("button", { name: "Run review", exact: true }).click(); };
  try {
    await open();
    await link.fill("https://example.test/pr/404");
    await go.click();
    await expect(wrong).toContainText("could not open this link with GitHub Custom: 404 Not Found");
    await expect(go).toHaveText("Start anyway");
    expect(await runs(), "nothing started").toBe(0);

    await link.fill("https://example.test/pr/7");
    await expect(wrong).toHaveCount(0);
    await expect(go).toHaveText("Start");
    await go.click();
    await expect(page).toHaveURL(/#\/runs\/1/);
    const asked = checks(chief).length;
    expect(asked).toBe(2);

    // The same link again is not asked about; one still being opened can be skipped; a refused one can be started anyway.
    await open();
    await link.fill("https://example.test/pr/7");
    await go.click();
    await expect(page).toHaveURL(/#\/runs\/2/);
    expect(checks(chief)).toHaveLength(asked);
    await open();
    await link.fill("https://example.test/pr/slow");
    await go.click();
    await expect(tid(page, "start-run-hint")).toContainText("Checking that it can open");
    await tid(page, "start-run-skip").click();
    await expect(page).toHaveURL(/#\/runs\/3/);
    await page.setViewportSize({ width: 375, height: 760 });
    await open();
    await link.fill("https://example.test/pr/404");
    await go.click();
    await expect(wrong).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await go.click();
    await expect(page).toHaveURL(/#\/runs\/4/);
  } finally { await srv.stop(); }
});

test("E26.5-2 only a server's own refusal counts, nothing else holds a run up or costs a call, and the check may only read", async ({ chief }) => {
  chief.importWorkflow(WF("review"));
  chief.importWorkflow(WF("no-servers", "mcp: [], "));
  chief.importWorkflow(WF("other-cli", "agent: antigravity, "));
  const agy = join(chief.dir, "agy-home");
  mkdirSync(join(agy, "mcp", "github"), { recursive: true });
  for (const t of ["pull_request_read", "create_issue"]) writeFileSync(join(agy, "mcp", "github", `${t}.json`), "{}");
  writeFileSync(chief.env.FAKE_AGY_MCP, JSON.stringify({ mcpServers: { github: { url: "https://mcp.example.test/github" } } }));
  const srv = await chief.serve({ env: { CHIEF_READY_CHECK: "on", CHIEF_ANTIGRAVITY_BIN: FAKE_ANTIGRAVITY, CHIEF_ANTIGRAVITY_HOME: agy, FAKE_CLAUDE_RULES: rules(chief,
    ["https://example.test/web", answer({ result: "refused", server: "the web", answer: "404" })],
    ["https://example.test/unsure", answer({ result: "unsure" })],
    ["https://example.test/broken", { error: "You have reached your usage limit for this model." }],
    ["https://example.test/writes", answer({ result: "refused", server: "GitHub Custom" }, { tools: [{ name: "mcp__github-custom__create_issue", result: "ok" }] })]) } });
  const check = async (workflow: string, inputs: object) => (await srv.api("POST", "/api/workflows/links", { workflow, inputs })).body.links;
  try {
    for (const p of ["web", "unsure", "broken", "writes"]) expect(await check("review", { link: `https://example.test/${p}` }), p).toEqual([{ path: "link", url: `https://example.test/${p}`, state: "unknown" }]);
    const argv = checks(chief)[0].argv.join(" ");
    expect(argv).not.toContain("--dangerously-skip-permissions");
    expect(argv).toMatch(/--disallowedTools.*\bBash\b/);

    const before = chief.calls().length;
    expect(await check("review", { link: "PR 7, see https://example.test/web" }), "words, not a link").toEqual([]);
    expect(await check("no-servers", { link: "https://example.test/web" }), "nothing could open it").toMatchObject([{ state: "unknown" }]);
    expect(chief.calls()).toHaveLength(before);

    await check("other-cli", { link: "https://example.test/agy" });
    const other = checks(chief).at(-1)!.argv;
    expect(other).toContain("plan");
    const allow = JSON.parse(other[other.indexOf("--settings") + 1]).permissions.allow as string[];
    expect(allow).toContain("mcp(github/pull_request_read)");
    expect(allow.join(" ")).not.toContain("create_issue");
  } finally { await srv.stop(); }
});
