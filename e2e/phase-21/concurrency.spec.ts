import { expect, fake, roomyLayout, test, type Server } from "../helpers";

/** 21.2: a workflow can allow only so many runs at once; a run waiting at a gate keeps its slot. */
const WF = (extra = "max-concurrent: 1\n") => `name: shared
${extra}nodes:
  - { id: ok, type: gate, kind: approve, value: go }
  - { id: a, type: agent, mcp: [], prompt: 'deploy ${fake({ output: { ok: true } })}' }
edges: [ok -> a]
`;
const run = async (srv: Server, id: number) => (await srv.api("GET", `/api/runs/${id}`)).body;
const gateOf = async (srv: Server, id: number) => (await run(srv, id)).gates.find((g: any) => g.status === "waiting")?.id as number | undefined;

test("E21.2-1 past max-concurrent a new run is queued, a run waiting at its gate keeps the slot, and the next starts when it ends", async ({ chief }) => {
  expect(chief.importWorkflow(WF()).code).toBe(0);
  const srv = await chief.serve();
  try {
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) ids.push((await srv.api("POST", "/api/runs", { workflow: "shared" })).body.run.id);
    await chief.until(async () => (await run(srv, ids[0])).run.status === "waiting_gate");
    for (const id of ids.slice(1)) {
      const d = await run(srv, id);
      expect(d.run).toMatchObject({ status: "pending", queued: 1 });
      expect(d.queued_for).toEqual({ kind: "max-concurrent", limit: 1, open: [ids[0]] });
    }
    const events = (await srv.api("GET", `/api/runs/${ids[1]}/events?format=json`)).body;
    expect(events.find((e: any) => e.type === "run_queued").payload).toEqual({ "max-concurrent": 1, open: [ids[0]] });

    // Still waiting at its gate after a while: the slot is still held.
    await new Promise((r) => setTimeout(r, 1500));
    expect((await run(srv, ids[1])).run.status).toBe("pending");

    await srv.api("POST", `/api/gates/${await gateOf(srv, ids[0])}/answer`, { answer: { approved: true } });
    await chief.until(async () => (await run(srv, ids[0])).run.status === "completed");
    await chief.until(async () => (await run(srv, ids[1])).run.status === "waiting_gate");
    expect((await run(srv, ids[2])).run.status, "the third waits for the second").toBe("pending");
    await srv.api("POST", `/api/gates/${await gateOf(srv, ids[1])}/answer`, { answer: { approved: true } });
    await chief.until(async () => (await run(srv, ids[2])).run.status === "waiting_gate");
    expect((await run(srv, ids[1])).run.status).toBe("completed");
  } finally { await srv.stop(); }

  for (const bad of ["max-concurrent: 0\n", "max-concurrent: two\n"]) {
    const v = chief.run(["workflow", "validate", chief.file("bad.yaml", WF(bad)), "--json"]);
    expect(v.code, bad).toBe(1);
    expect(v.json().errors.join("\n"), bad).toContain("max-concurrent");
  }
});

test("E21.2-2 chief run waits in the terminal for a slot, names the open run, and starts when it ends", async ({ chief }) => {
  expect(chief.importWorkflow(WF()).code).toBe(0);
  expect(chief.run(["run", "shared", "--json"]).json().run.status).toBe("waiting_gate");
  const { proc } = chief.start(["run", "shared"], { env: { CHIEF_SLOT_POLL_MS: "100" } });
  let out = "";
  proc.stdout!.on("data", (d) => (out += d));
  proc.stderr!.on("data", (d) => (out += d));
  const exited = new Promise<number | null>((r) => proc.once("close", (code) => r(code)));
  await chief.until(() => out.includes("waiting for a slot"), 15_000);
  expect(out).toContain("waiting for a slot: shared allows 1 run at a time, and run #1 is still open");
  expect(out).not.toContain("started run");

  const gate = chief.run(["runs", "show", "1", "--json"]).json().gates.find((g: any) => g.status === "waiting").id;
  expect(chief.run(["gate", "answer", String(gate), '{"approved": true}']).code).toBe(0);
  await exited;
  expect(out).toContain("started run 2");
  expect(chief.run(["runs", "show", "1", "--json"]).json().run.status).toBe("completed");
  expect(chief.run(["runs", "show", "2", "--json"]).json().run.status).toBe("waiting_gate");
});

test("E21.2-3 the designer's Workflow tab sets max-concurrent, and a queued run says it waits for a slot of its workflow", async ({ chief, page }) => {
  expect(chief.importWorkflow(WF("")).code).toBe(0);
  const srv = await chief.serve();
  await roomyLayout(srv);
  const tid = (id: string) => page.getByTestId(id);
  const limit = async () => (await srv.api("GET", "/api/workflows/shared")).body.definition["max-concurrent"];
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${srv.url}/#/designer/shared`);
    await tid("tab-workflow").click();
    await tid("wf-max-concurrent").fill("1");
    await expect.poll(limit).toBe(1);

    const first = (await srv.api("POST", "/api/runs", { workflow: "shared" })).body.run.id;
    await chief.until(async () => (await run(srv, first)).run.status === "waiting_gate");
    const second = (await srv.api("POST", "/api/runs", { workflow: "shared" })).body.run.id;
    await page.goto(`${srv.url}/#/runs/${second}`);
    await expect(tid("run-queued")).toHaveAttribute("data-for", "max-concurrent");
    await expect(tid("run-queued")).toContainText(`waits for a slot of this workflow (#${first} open)`);

    await page.goto(`${srv.url}/#/designer/shared`);
    await tid("tab-workflow").click();
    await expect(tid("wf-max-concurrent")).toHaveValue("1");
    await tid("wf-max-concurrent").fill("");
    await expect.poll(limit).toBeUndefined();
  } finally { await srv.stop(); }
});
