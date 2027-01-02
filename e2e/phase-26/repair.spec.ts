import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, fake, test, type Chief, type Server } from "../helpers";

/** 26.15, 26.16, 26.18: the app stays in its window, a corrected run goes on, and a run's files stay in its folder. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const run = async (srv: Server, id: number) => (await srv.api("GET", `/api/runs/${id}`)).body;
const ends = async (chief: Chief, srv: Server, id: number, status: string) => {
  await chief.until(async () => ["completed", "failed", "waiting_gate", "paused"].includes((await run(srv, id)).run.status));
  const d = await run(srv, id);
  expect(d.run.status, JSON.stringify(d.node_runs.map((n: any) => n.error))).toBe(status);
  return d;
};
const sent = (chief: Chief, word: string) => chief.calls().filter((c) => c.prompt?.startsWith(word));
const ok = (word: string) => `${word} ${fake({ output: { text: word } })}`;
const fails = (word: string) => `${word} ${fake({ error: "too long" })}`;
const wf = (name: string, prompts: Record<string, string>, more: Record<string, any> = {}) => {
  const ids = Object.keys(prompts);
  return { name, nodes: ids.map((id) => ({ id, type: "agent", mcp: [], prompt: prompts[id], ...more[id] })), edges: ids.slice(1).map((id, i) => ({ from: ids[i], to: id })) };
};
/** A `fake` directive inside the bot's own: escaped, so the outer one is not cut short by it. */
const json = (v: unknown) => JSON.stringify(v).replaceAll("<", "\\u003c");
const block = (def: unknown) => "Keep the texts in files.\n\n```chief-workflow\n" + json(def) + "\n```";
const ask = async (srv: Server, id: number, def: unknown, place = `run:${id}`) => {
  const r = await srv.api("POST", "/api/assistant", { place, run_id: id, question: `fix it ${fake({ text: block(def) })}` });
  expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(200);
  return r.body.conversation.at(-1);
};
const put = (srv: Server, def: any) => srv.api("PUT", `/api/workflows/${def.name}`, { definition: def });

test("E26.15-1 no page can scroll the app out of its window", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await put(srv, wf("long", { draft: `DRAFT ${fake({ output: { text: Array.from({ length: 200 }, (_, i) => `- line ${i}`).join("\n") } })}`, last: ok("LAST") }));
    const id = (await srv.api("POST", "/api/runs", { workflow: "long" })).body.run.id;
    await ends(chief, srv, id, "completed");
    await page.setViewportSize({ width: 1280, height: 600 });
    for (const at of ["workflows", "workflows/long", "runs", `runs/${id}`, `runs/${id}/full`, "designer/long", "schedules", "settings"]) {
      await page.goto(`${srv.url}/#/${at}`);
      await expect(tid(page, "brand-logo")).toBeVisible();
      await expect(page.locator("main")).not.toBeEmpty();
      if (at.endsWith("/full")) {
        await expect(tid(page, "run-status")).toHaveAttribute("data-status", "completed");
        await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
      }
      // A label laid out far down the page must lengthen `main`, never the document.
      const top = await page.evaluate(() => {
        const label = document.createElement("span");
        label.className = "sr-only";
        label.textContent = "x";
        label.style.top = "4000px";
        document.querySelector("main")!.append(label);
        const d = document.scrollingElement!;
        d.scrollTop = 9999;
        document.body.scrollTop = 9999;
        const r = { tall: d.scrollHeight - innerHeight, moved: d.scrollTop + document.body.scrollTop, logo: document.querySelector('[data-testid="brand-logo"]')!.getBoundingClientRect().top };
        label.remove();
        return r;
      });
      expect(top.tall, at).toBeLessThanOrEqual(0);
      expect(top.moved, at).toBe(0);
      expect(top.logo, at).toBeGreaterThan(0);
    }
    await page.goto(`${srv.url}/#/workflows/long`);
    await tid(page, "page-workflows").evaluate((m) => { m.scrollTop = 200; });
    expect(await tid(page, "page-workflows").evaluate((m) => m.scrollTop), "the page itself still scrolls").toBeGreaterThan(0);
    // In the desktop window the logo is clear of the macOS buttons (12 px down, 14 px high).
    await page.evaluate(() => { document.documentElement.dataset.platform = "desktop-mac"; });
    expect(await tid(page, "brand-logo").evaluate((e) => e.getBoundingClientRect().top)).toBeGreaterThan(30);
  } finally { await srv.stop(); }
});

test("E26.16-1 a workflow the bot corrects for a stopped run is applied to it, and one button resumes it", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    const old = wf("content", { draft: ok("DRAFT"), compile: fails("OLD"), save: ok("SAVE") }, { compile: { model: "haiku" } });
    expect((await put(srv, old)).status).toBe(200);
    const id = (await srv.api("POST", "/api/runs", { workflow: "content" })).body.run.id;
    await ends(chief, srv, id, "failed");
    // Renamed by the bot, without the person's model, and with a step that has not started changed in more than its prompt.
    const fixed = wf("content-v2", { draft: ok("DRAFT"), compile: ok("NEW"), save: ok("STORE") }, { save: { timeout: "5m" } });
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    const turn = await ask(srv, id, fixed);
    expect(turn.meta.repair).toMatchObject({ run_id: id, workflow: "content", mode: "resume", from: null });
    expect(turn.meta.proposal).toBeNull();
    expect(chief.calls().at(-1)!.prompt, "the bot is given the whole workflow").toContain("This run's workflow, complete");
    expect((await srv.api("GET", "/api/workflows/content")).body.version, "nothing is written before the press").toBe(1);

    await page.reload();
    await expect(tid(page, "assistant-repair")).toContainText("Changed: compile, save");
    await expect(tid(page, "assistant-proposal")).toHaveCount(0);
    await expect(tid(page, "assistant-repair-go")).toHaveText(`Resume run #${id}`);
    await tid(page, "assistant-repair-go").click();
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "completed");
    await expect(tid(page, "assistant-repaired")).toContainText(`run #${id} went on`);
    await expect(tid(page, "run-outdated")).toHaveCount(0);

    expect(sent(chief, "DRAFT"), "not run again").toHaveLength(1);
    expect(sent(chief, "NEW")).toHaveLength(1);
    expect(sent(chief, "STORE")).toHaveLength(1);
    const names = (await srv.api("GET", "/api/workflows")).body.map((w: any) => w.name);
    expect(names, "no second workflow").toEqual(["content"]);
    const now = (await srv.api("GET", "/api/workflows/content")).body;
    expect(now.version).toBe(2);
    expect(now.definition.nodes[1]).toMatchObject({ id: "compile", model: "haiku" });
    expect(now.definition.nodes[2].timeout).toBe("5m");
    const again = await srv.api("POST", `/api/assistant/turns/${turn.id}/start`, {});
    expect(again.body.run.id, "one press").toBe(id);
    expect((await srv.api("GET", "/api/runs")).body).toHaveLength(1);
  } finally { await srv.stop(); }
});

test("E26.16-2 when a finished step has to change, the correction runs again from there with the earlier results", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    // Run once, so the workflow is on no list; it must stay off it.
    const old = wf("posts", { read: ok("READ"), draft: ok("DRAFT"), compile: fails("OLD") });
    const id = (await srv.api("POST", "/api/runs/once", { definition: old })).body.run.id;
    await ends(chief, srv, id, "failed");
    await ask(srv, id, wf("posts", { read: ok("READ"), draft: ok("FILED"), compile: ok("NEW") }));
    await page.goto(`${srv.url}/#/runs/${id}/full`);
    await expect(tid(page, "assistant-repair-what")).toContainText("draft has to run again");
    await expect(tid(page, "assistant-repair-go")).toHaveText("Run again from draft");
    await tid(page, "assistant-repair-go").click();
    await expect(page).toHaveURL(new RegExp(`#/runs/${id + 1}/full$`));
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "completed");
    expect(sent(chief, "READ"), "its result is kept").toHaveLength(1);
    expect(sent(chief, "FILED")).toHaveLength(1);
    expect((await run(srv, id)).run.status, "the old run stays as it was").toBe("failed");
    expect((await srv.api("GET", "/api/workflows")).body).toEqual([]);
  } finally { await srv.stop(); }
});

test("E26.16-3 a correction never overwrites newer work, and another workflow is still a proposal", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    const old = wf("notes", { a: ok("AAA"), b: fails("OLD") });
    await put(srv, old);
    const id = (await srv.api("POST", "/api/runs", { workflow: "notes" })).body.run.id;
    await ends(chief, srv, id, "failed");
    const turn = await ask(srv, id, wf("notes", { a: ok("AAA"), b: ok("NEW") }));
    await put(srv, wf("notes", { a: ok("MINE"), b: fails("OLD") }));
    const late = await srv.api("POST", `/api/assistant/turns/${turn.id}/start`, {});
    expect(late.status, JSON.stringify(late.body)).toBe(409);
    expect(late.body.error).toContain("changed after this answer");
    expect((await run(srv, id)).run.status).toBe("failed");

    // Written for the newer workflow's run: this run alone is corrected.
    const now = await ask(srv, id, wf("notes", { a: ok("AAA"), b: ok("NEW") }), "chief");
    expect(now.meta.repair).toMatchObject({ mode: "resume", saves: false });
    const other = await ask(srv, id, wf("weather", { look: ok("LOOK") }), "today");
    expect(other.meta.repair).toBeNull();
    expect(other.meta.proposal.name).toBe("weather");
    expect((await srv.api("POST", `/api/assistant/turns/${now.id}/start`, {})).status).toBe(201);
    await ends(chief, srv, id, "completed");
    expect(JSON.stringify((await srv.api("GET", "/api/workflows/notes")).body.definition)).toContain("MINE");

    // A corrected prompt (chief-fix) has Resume on its own card.
    const second = (await srv.api("POST", "/api/runs", { workflow: "notes" })).body.run.id;
    await ends(chief, srv, second, "failed");
    const text = "Corrected.\n\n```chief-fix\n" + json({ step: "b", prompt: ok("FIXED") }) + "\n```";
    await srv.api("POST", "/api/assistant", { place: `run:${second}`, run_id: second, question: `fix ${fake({ text })}` });
    await page.goto(`${srv.url}/#/runs/${second}/full`);
    await tid(page, "assistant-fix-resume").click();
    await expect(tid(page, "run-status")).toHaveAttribute("data-status", "completed");
    await expect(tid(page, "assistant-fix-resume")).toHaveCount(0);
    expect(sent(chief, "FIXED")).toHaveLength(1);
  } finally { await srv.stop(); }
});

test("E26.18-1 every step is told to keep its files in the workflow's own folder, and the bot writes prompts that do", async ({ chief }) => {
  const srv = await chief.serve();
  try {
    const def = wf("drafts", { write: `WRITE to ~/Documents/project/content-drafts/post.md ${fake({ output: { text: "x" } })}`, talk: ok("TALK"), own: ok("OWN") }, { talk: { tools: "none" }, own: { cwd: "sub" } });
    const saved = await put(srv, def);
    const folder = saved.body.base_dir;
    expect(folder).toBe(join(chief.home, "..", "workspace", "drafts"));
    mkdirSync(join(folder, "sub"));
    const id = (await srv.api("POST", "/api/runs", { workflow: "drafts" })).body.run.id;
    const d = await ends(chief, srv, id, "completed");
    const write = sent(chief, "WRITE")[0];
    expect(write.prompt).toContain(`every file and folder you create goes inside your working folder, ${folder}.`);
    expect(write.prompt).toContain("create them here instead");
    expect(d.node_runs.find((n: any) => n.node_id === "write").state.cwd).toBe(folder);
    expect(sent(chief, "TALK")[0].prompt, "it cannot write files").not.toContain("working folder");
    expect(sent(chief, "OWN")[0].prompt, "the folder the person gave the step").toContain(`working folder, ${join(folder, "sub")}.`);

    await srv.api("POST", "/api/assistant", { place: "today", question: `make one ${fake({ text: "What for?" })}` });
    expect(chief.calls().at(-1)!.prompt).toContain("## Where a workflow's files go");
    await srv.api("POST", "/api/assistant", { place: "workflow:drafts", question: `change it ${fake({ text: "How?" })}`, workflow: { definition: def } });
    expect(chief.calls().at(-1)!.prompt).toContain("## Where a workflow's files go");
  } finally { await srv.stop(); }
});
