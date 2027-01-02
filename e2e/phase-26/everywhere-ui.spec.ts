import type { Page } from "@playwright/test";
import { expect, fake, openBot, test, type Chief, type Server } from "../helpers";

/** 26.7: the bot has no place of its own, and answers wherever it is asked. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const REVIEW = { name: "review", nodes: [{ id: "collect", type: "agent", mcp: [], prompt: "Collect." }, { id: "write", type: "agent", mcp: [], prompt: "Write it." }], edges: [{ from: "collect", to: "write" }] };
const GATED = { ...REVIEW, nodes: [...REVIEW.nodes, { id: "agree", type: "gate", kind: "ask", prompt: "Ask whether to send it." }], edges: [...REVIEW.edges, { from: "write", to: "agree" }] };
const block = (v: unknown) => "```chief-workflow\n" + JSON.stringify(v) + "\n```";
const failed = async (chief: Chief, srv: Server, workflow: string) => {
  const id = (await srv.api("POST", "/api/runs", { workflow })).body.run.id as number;
  await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "failed");
  return id;
};
const conversation = async (srv: Server, place: string) => (await srv.api("GET", `/api/assistant?place=${encodeURIComponent(place)}`)).body.conversation as any[];

test("E26.7-1 the bot answers where it is asked and has no place of its own", async ({ chief, page }) => {
  const srv = await chief.serve();
  const steps = async () => (await srv.api("GET", "/api/workflows/review")).body.definition.nodes.map((n: any) => n.id);
  try {
    await srv.api("PUT", "/api/workflows/review", { definition: REVIEW });
    await page.goto(`${srv.url}/#/today`);
    await expect(tid(page, "nav-assistant")).toHaveCount(0);
    await tid(page, "today-ask").fill(`anything new? ${fake({ text: "Nothing new." }, { text: "The slow answer.", sleep_ms: 1500 })}`);
    await tid(page, "today-ask").press("Enter");
    await expect(tid(page, "assistant-turn-assistant")).toContainText("Nothing new.");
    await expect(page, "no other page, no panel").toHaveURL(/#\/today$/);

    await page.goto(`${srv.url}/#/workflows/review`);
    await expect(tid(page, "assistant-question")).toBeVisible();
    await expect(tid(page, "assistant-turn-assistant"), "each place has its own conversation").toHaveCount(0);
    await tid(page, "assistant-question").fill(`let me approve it ${fake({ text: `Added a question.\n\n${block(GATED)}` })}`);
    await tid(page, "assistant-send").click();
    await expect(tid(page, "step-words-agree"), "the steps on the page change").toBeVisible();
    await expect.poll(steps).toEqual(["collect", "write", "agree"]);
    await tid(page, "assistant-undo").click();
    await expect.poll(steps).toEqual(["collect", "write"]);
    await expect(tid(page, "step-words-agree")).toHaveCount(0);

    await page.goto(`${srv.url}/#/designer/review`);
    await expect(tid(page, "assistant-unfold"), "the canvas opens without the old talk").toBeVisible();
    await tid(page, "assistant-unfold").click();
    await expect(tid(page, "assistant-change")).toBeVisible();

    // Left while it was being answered: the answer is there on coming back.
    await page.goto(`${srv.url}/#/today`);
    await tid(page, "today-ask").fill("a slow one");
    await tid(page, "today-ask").press("Enter");
    await expect(tid(page, "assistant-thinking")).toBeVisible();
    await page.goto(`${srv.url}/#/schedules`);
    await page.goto(`${srv.url}/#/today`);
    await expect(tid(page, "assistant-turn-assistant").last()).toContainText("The slow answer.", { timeout: 15_000 });

    // ⌘K where a page has no box; a past conversation opens on the page it is about.
    await page.goto(`${srv.url}/#/schedules`);
    await page.keyboard.press("Meta+k");
    await expect(tid(page, "assistant-question")).toBeFocused();
    await tid(page, "assistant-history").click();
    await page.locator('[data-testid^="assistant-thread-open-"]').filter({ hasText: "let me approve it" }).click();
    await expect(page).toHaveURL(/#\/workflows\/review$/);
    await expect(tid(page, "assistant-dialog")).toHaveCount(0);

    for (const path of ["today", "workflows/review", "designer/review"]) {
      await page.setViewportSize({ width: 375, height: 760 });
      await page.goto(`${srv.url}/#/${path}`);
      await openBot(page);
      expect(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= window.innerWidth), path).toBe(true);
    }
  } finally { await srv.stop(); }
});

test("E26.7-2 a failed run Chief cannot explain itself is explained once, and that changes nothing", async ({ chief, page }) => {
  const fix = "It was told to stop.\n\n```chief-fix\n{\"step\":\"a\",\"prompt\":\"changed\"}\n```";
  chief.file("rules.json", JSON.stringify([{ match: "Say what went wrong", over_directive: true, text: fix }]));
  chief.importWorkflow(`name: unclear\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'go ${fake({ error: "boom" })}' }\n`);
  chief.importWorkflow(`name: known\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'go ${fake({ error: "You have reached your usage limit." })}' }\n`);
  const srv = await chief.serve({ env: { CHIEF_EXPLAIN: "on", FAKE_CLAUDE_RULES: `${chief.dir}/rules.json` } });
  try {
    await srv.api("PUT", "/api/settings", { "assistant-tools": "default", "assistant-mcp": "all" });
    const id = await failed(chief, srv, "unclear");
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    await expect(tid(page, "assistant-turn-assistant")).toContainText("It was told to stop.");
    await expect(tid(page, "assistant-turn-user"), "a question nobody typed is not shown as theirs").toHaveCount(0);
    await expect(tid(page, "assistant-fix")).toHaveCount(0);
    expect((await srv.api("GET", `/api/runs/${id}`)).body.run.definition.nodes[0].prompt).not.toBe("changed");
    const argv = chief.calls().at(-1)!.argv;
    const allowed = argv.slice(argv.indexOf("--allowedTools") + 1, argv.indexOf("--disallowedTools")).join(" ");
    expect(allowed, "it reads").toContain("Read(");
    expect(allowed, "and nothing more, whatever the settings allow").not.toMatch(/\b(Edit|Write)\b|mcp__/);
    const asked = chief.calls().length;
    await page.reload();
    await expect(tid(page, "assistant-turn-assistant")).toContainText("It was told to stop.");
    expect(chief.calls().length, "once").toBe(asked);

    const known = await failed(chief, srv, "known");
    await page.goto(`${srv.url}/#/runs/${known}/full`);
    await expect(tid(page, "run-fix")).toBeVisible();
    expect(await conversation(srv, `run:${known}`), "Chief knows this one").toEqual([]);

    await page.goto(`${srv.url}/#/settings/bot`);
    await tid(page, "setting-explain-failures").click();
    await expect.poll(async () => (await srv.api("GET", "/api/settings")).body["explain-failures"]).toBe(false);
    const quiet = await failed(chief, srv, "unclear");
    await page.goto(`${srv.url}/#/runs/${quiet}/full`);
    await expect(tid(page, "run-explain")).toBeVisible();
    expect(await conversation(srv, `run:${quiet}`)).toEqual([]);
  } finally { await srv.stop(); }
});
