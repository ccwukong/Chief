import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, fake, test, type Chief, type Server } from "../helpers";

/** 26.13, 26.14: a result reaches the next step whole, and a step inside a loop can be corrected. */
const tid = (page: Page, id: string) => page.getByTestId(id);
const start = async (srv: Server, workflow: string): Promise<number> => (await srv.api("POST", "/api/runs", { workflow })).body.run.id;
const ends = async (chief: Chief, srv: Server, id: number, status: string) => {
  await chief.until(async () => ["completed", "failed", "waiting_gate", "paused"].includes((await srv.api("GET", `/api/runs/${id}`)).body.run.status));
  const d = (await srv.api("GET", `/api/runs/${id}`)).body;
  expect(d.run.status, JSON.stringify(d.node_runs.map((n: any) => n.error))).toBe(status);
  return d;
};
const sent = (chief: Chief, word: string) => chief.calls().filter((c) => c.prompt?.startsWith(word));

test("E26.13-1 a long result reaches every kind of step whole, as a file only where the step can read it", async ({ chief }) => {
  const body = Array.from({ length: 400 }, (_, i) => `Line ${i} of the article, "quoted": yes.`).join("\n");
  const nodes = [
    { id: "draft", type: "agent", mcp: [], prompt: `DRAFT ${fake({ output: { title: "T", body } })}` },
    { id: "edit", type: "agent", mcp: [], prompt: "EDIT this: {{nodes.draft.output}} END" },
    { id: "plain", type: "agent", mcp: [], tools: "none", prompt: "PLAIN this: {{nodes.draft.output.body}} END" },
    { id: "count", type: "check", command: "cat", input: { text: "Article: {{nodes.draft.output.body}}" } },
    { id: "ok", type: "gate", kind: "approve", value: "Article: {{nodes.draft.output.body}}" },
  ];
  const srv = await chief.serve();
  try {
    const saved = await srv.api("PUT", "/api/workflows/long", { base_dir: chief.dir, definition: { name: "long", nodes, edges: [{ from: "draft", to: "edit" }, { from: "edit", to: "plain" }, { from: "plain", to: "count" }, { from: "count", to: "ok" }] } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await srv.api("PUT", "/api/settings", { "output-size-limit": 3000 });
    const d = await ends(chief, srv, await start(srv, "long"), "waiting_gate");

    const edit = sent(chief, "EDIT")[0].prompt;
    const file = edit.match(/is in the file (\S+) /)![1];
    const kept = readFileSync(file, "utf8").split("\n").map((l) => l.trim());
    for (const line of body.split("\n")) expect(kept).toContain(line);
    expect(edit).not.toContain("Line 399 ");
    expect(edit).toContain(" END");
    expect(sent(chief, "PLAIN")[0].prompt).toContain(`this: ${body} END`);
    expect(d.node_runs.find((n: any) => n.node_id === "count").output.value.text).toBe(`Article: ${body}`);
    expect(d.gates[0].payload.value).toBe(`Article: ${body}`);

    await srv.api("PUT", "/api/settings", { "agent-permissions": "agent" });
    await ends(chief, srv, await start(srv, "long"), "waiting_gate");
    expect(sent(chief, "EDIT")[1].prompt, "its CLI might refuse the file").toContain("Line 399 ");
  } finally { await srv.stop(); }
});

const looped = (name: string, compile: string) => ({ name, nodes: [
  { id: "draft", type: "agent", mcp: [], prompt: `DRAFT ${fake({ output: { text: "hello" } })}` },
  { id: "review", type: "loop", "max-rounds": 2, until: "{{round.compile.output.done}}", nodes: [{ id: "compile", type: "agent", mcp: [], prompt: compile }] },
  { id: "save", type: "agent", mcp: [], prompt: `SAVE ${fake({ error: "no room" })}` },
], edges: [{ from: "draft", to: "review" }, { from: "review", to: "save" }] });
const OLD = `OLD ${fake({ output: { status: "blocked", reason: "the draft is cut" } })}`;
const good = (word: string) => `${word} ${fake({ output: { done: true } })}`;

test("E26.14-1 a failed step inside a loop is changed on the run page, and Resume goes on from it", async ({ chief, page }) => {
  const srv = await chief.serve();
  const put = (name: string, compile: string) => srv.api("PUT", `/api/workflows/${name}`, { base_dir: chief.dir, definition: looped(name, compile) });
  try {
    expect((await put("content", OLD)).status).toBe(200);
    const id = await start(srv, "content");
    const d = await ends(chief, srv, id, "failed");
    const compile = d.node_runs.find((n: any) => n.node_id === "compile");
    await page.goto(`${srv.url}/#/runs/${id}`);
    await tid(page, `node-run-${compile.id}`).click();
    await tid(page, "step-prompt").fill(good("NEW"));
    await expect.poll(async () => JSON.stringify((await srv.api("GET", `/api/runs/${id}`)).body.run.definition)).toContain("NEW ");
    await srv.api("POST", `/api/runs/${id}/resume`);
    await chief.until(async () => sent(chief, "SAVE").length > 0);
    await ends(chief, srv, id, "failed"); // at `save`, after the loop
    expect(sent(chief, "NEW")).toHaveLength(1);
    expect(sent(chief, "DRAFT"), "not run again").toHaveLength(1);
    expect((await srv.api("POST", `/api/runs/${id}/steps/compile`, { prompt: "late" })).status, "the loop is done").toBe(409);

    const second = await start(srv, "content");
    await ends(chief, srv, second, "failed");
    const set = chief.run(["runs", "set-prompt", String(second), "compile", good("CLI")]);
    expect(set.code, set.stderr).toBe(0);

    const third = await start(srv, "content");
    await ends(chief, srv, third, "failed");
    expect((await put("content", good("DESIGNER"))).status).toBe(200);
    await page.goto(`${srv.url}/#/runs/${third}`);
    await expect(tid(page, "run-outdated")).toContainText("compile");
    await page.getByRole("button", { name: /^Resume/ }).first().click();
    await chief.until(async () => sent(chief, "DESIGNER").length === 1);
  } finally { await srv.stop(); }
});

test("E26.14-2 a question asked inside a loop can be replaced by a new prompt, and Chief bot can correct such a step", async ({ chief }) => {
  const srv = await chief.serve();
  const put = (name: string, compile: string) => srv.api("PUT", `/api/workflows/${name}`, { base_dir: chief.dir, definition: looped(name, compile) });
  try {
    await put("asks", `ASKS ${fake({ needs_input: { question: "Paste the draft?", proposed: null } })}`);
    const id = await start(srv, "asks");
    await ends(chief, srv, id, "waiting_gate");
    const r = await srv.api("POST", `/api/runs/${id}/steps/compile`, { prompt: good("NEW") });
    expect(r.body).toMatchObject({ changed: true, restarted: 1, run: { status: "paused" } });
    await srv.api("POST", `/api/runs/${id}/resume`);
    await chief.until(async () => sent(chief, "SAVE").length > 0);
    expect(sent(chief, "NEW")).toHaveLength(1);

    await put("bot", OLD);
    const second = await start(srv, "bot");
    await ends(chief, srv, second, "failed");
    const answer = `Corrected.\n\n\`\`\`chief-fix\n${JSON.stringify({ step: "compile", prompt: "BOT finish the review" })}\n\`\`\``;
    const asked = await srv.api("POST", "/api/assistant", { place: `run:${second}`, run_id: second, question: `fix it ${fake({ text: answer })}` });
    expect(asked.body.fix_error ?? null, JSON.stringify(asked.body).slice(0, 500)).toBeNull();
    expect(asked.body.fix).toMatchObject({ run_id: second, step: "compile" });
    await srv.api("POST", `/api/runs/${second}/resume`);
    await chief.until(async () => sent(chief, "BOT").length > 0);
  } finally { await srv.stop(); }
});
