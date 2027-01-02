import type { Page } from "@playwright/test";
import { expect, fake, test, type Chief, type Server } from "../helpers";

/** Task 26.8: a workflow remembers what it is told. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const WF = (name: string) => `name: ${name}\nnodes:\n  - { id: look, type: agent, mcp: [], prompt: 'Look at ${name} ${fake({ output: { ok: true } })}' }\n`;
const block = (v: object) => `\n\`\`\`chief-remember\n${JSON.stringify(v)}\n\`\`\``;
const HEAD = "## What to remember for this workflow";
const run = async (chief: Chief, srv: Server, workflow: string) => {
  const id = (await srv.api("POST", "/api/runs", { workflow })).body.run.id;
  await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");
  return id;
};
const lastStep = (chief: Chief, name: string) => chief.calls().filter((c) => c.prompt.startsWith(`Look at ${name}`)).at(-1)!.prompt;

test("E26.8-1 a workflow remembers what it is told, and there is no Gists page", async ({ chief, page }) => {
  chief.importWorkflow(WF("tickets"));
  chief.importWorkflow(WF("other"));
  const srv = await chief.serve();
  const notes = async (name = "tickets") => (await srv.api("GET", `/api/workflows/${name}/notes`)).body.map((n: any) => n.text);
  try {
    const first = await run(chief, srv, "tickets");
    expect(lastStep(chief, "tickets")).not.toContain(HEAD);

    // Said on a run; kept for its workflow, with Undo.
    await page.goto(`${srv.url}/#/runs/${first}/full`);
    await expect(tid(page, "nav-library")).toHaveCount(0);
    await expect(tid(page, "gist-suggest")).toHaveCount(0);
    const ask = async (text: string) => { await tid(page, "assistant-question").fill(text); await tid(page, "assistant-question").press("Enter"); };
    await ask(`next time, skip the closed ones ${fake({ text: `I will.${block({ note: "Leave out the closed tickets." })}` })}`);
    await expect(tid(page, "assistant-remember")).toContainText("Leave out the closed tickets.");
    await expect(tid(page, "assistant-turn-assistant").last()).not.toContainText("chief-remember");
    expect(await notes()).toEqual(["Leave out the closed tickets."]);
    await tid(page, "assistant-remember-undo").click();
    await expect(tid(page, "assistant-remember")).toContainText("Undone");
    expect(await notes()).toEqual([]);

    // Said on the workflow's page: it is listed there at once.
    await page.goto(`${srv.url}/#/workflows/tickets`);
    await expect(tid(page, "workflow-notes-empty")).toBeVisible();
    await ask(`always newest first ${fake({ text: block({ note: "Newest first." }) })}`);
    const text = page.locator('[data-testid^="workflow-note-text-"]');
    await expect(text).toHaveValue("Newest first.");

    const second = await run(chief, srv, "tickets");
    expect(lastStep(chief, "tickets")).toContain(`${HEAD}\n\nThe person asked for this in every run. Where two of these disagree, the later one holds.\n\n- Newest first.`);
    expect((await srv.api("GET", `/api/runs/${second}`)).body.node_runs[0].input.remembered).toEqual(["Newest first."]);
    await run(chief, srv, "other");
    expect(lastStep(chief, "other"), "kept for that workflow only").not.toContain(HEAD);

    // Edited in place, added by hand, then removed.
    await text.fill("Oldest first.");
    await text.press("Enter");
    await expect.poll(() => notes()).toEqual(["Oldest first."]);
    await tid(page, "workflow-note-new").fill("Only my team.");
    await tid(page, "workflow-note-new").press("Enter");
    await expect.poll(() => notes()).toEqual(["Oldest first.", "Only my team."]);
    await expect(tid(page, "workflow-note-new")).toHaveValue("");
    await run(chief, srv, "tickets");
    expect(lastStep(chief, "tickets")).toContain("- Oldest first.\n- Only my team.");
    await page.locator('[data-testid^="workflow-note-remove-"]').first().click();
    await expect.poll(() => notes()).toEqual(["Only my team."]);
    await page.locator('[data-testid^="workflow-note-remove-"]').first().click();
    await expect.poll(() => notes()).toEqual([]);
    await run(chief, srv, "tickets");
    expect(lastStep(chief, "tickets")).not.toContain(HEAD);

    await page.goto(`${srv.url}/#/gists`);
    await expect(page.getByText("Page not found.")).toBeVisible();
    await page.setViewportSize({ width: 375, height: 760 });
    await page.goto(`${srv.url}/#/workflows/tickets`);
    await expect(tid(page, "workflow-notes")).toBeVisible();
    expect(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { await srv.stop(); }
});

test("E26.8-2 the bot changes and forgets a note by its number, is corrected when it names a wrong one, and a run under way is not told", async ({ chief }) => {
  chief.importWorkflow(WF("tickets"));
  chief.importWorkflow(WF("other"));
  chief.importWorkflow(`name: held\nnodes:\n  - { id: g, type: gate, kind: approve, value: x }\n  - { id: look, type: agent, mcp: [], prompt: 'Look at held ${fake({ output: { ok: true } })}' }\nedges: [g -> look]\n`);
  const srv = await chief.serve();
  const ask = async (question: string, place = "chief") => (await srv.api("POST", "/api/assistant", { question, place })).body;
  const notes = async (name: string) => (await srv.api("GET", `/api/workflows/${name}/notes`)).body;
  try {
    const note = (await srv.api("POST", "/api/workflows/tickets/notes", { text: "  Newest\n first. " })).body;
    expect(note).toMatchObject({ workflow: "tickets", text: "Newest first." });
    expect((await srv.api("POST", "/api/workflows/tickets/notes", { text: "Newest first." })).body.id, "the same text is kept once").toBe(note.id);
    expect((await srv.api("POST", "/api/workflows/nope/notes", { text: "x" })).status).toBe(404);
    expect((await srv.api("PATCH", `/api/notes/${note.id}`, { text: " " })).status).toBe(400);

    const changed = await ask(`no, oldest ${fake({ text: block({ id: note.id, note: "Oldest first." }) })}`);
    expect(changed.remember).toEqual({ action: "changed", id: note.id, workflow: "tickets", text: "Oldest first.", before: "Newest first." });
    expect(changed.answer).toBe("I will remember that.");
    expect(chief.calls().at(-1)!.prompt).toContain(`remembers (note ${note.id}): Newest first.`);

    // Without a workflow in view it must be named; the correction round puts it right.
    const named = await ask(`remember blue ${fake({ text: block({ note: "Blue." }) }, { text: block({ workflow: "other", note: "Blue." }) })}`);
    expect(named.remember).toMatchObject({ action: "added", workflow: "other", text: "Blue." });
    const wrong = await ask(`forget it ${fake({ text: block({ workflow: "other", id: note.id, forget: true }) }, { text: "I cannot." })}`);
    expect(wrong.remember).toBeNull();
    expect(wrong.remember_error).toContain(`note ${note.id} is not one of the notes of "other"`);
    // A conversation of its own: the one above goes on in its session, where the scripted agent has said all it has.
    const gone = await ask(`forget the order ${fake({ text: block({ id: note.id, forget: true }) })}`, "today");
    expect(gone.remember).toMatchObject({ action: "forgot", text: "Oldest first.", before: "Oldest first." });
    expect(await notes("tickets")).toEqual([]);

    // Kept under the workflow's new name.
    const def = (await srv.api("GET", "/api/workflows/other")).body.definition;
    await srv.api("PUT", "/api/workflows/renamed", { definition: { ...def, name: "renamed" }, rename_from: "other" });
    expect((await notes("renamed")).map((n: any) => n.text)).toEqual(["Blue."]);

    const id = (await srv.api("POST", "/api/runs", { workflow: "held" })).body.run.id;
    const gate = await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.gates?.find((g: any) => g.status === "waiting")) as any;
    await srv.api("POST", "/api/workflows/held/notes", { text: "From the next run." });
    await srv.api("POST", `/api/gates/${gate.id}/answer`, { answer: { approved: true } });
    await chief.until(async () => (await srv.api("GET", `/api/runs/${id}`)).body.run.status === "completed");
    expect(lastStep(chief, "held"), "said for the next time").not.toContain(HEAD);
  } finally { await srv.stop(); }
});
