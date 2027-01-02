import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, fake, test, type Chief } from "../helpers";

/** 21.3: notifications through a command of the person's own, in the check sandbox. */
const GATED = `name: gated\nnodes:\n  - { id: ok, type: gate, kind: approve, value: go, message: "Ship the release?" }\n`;
const FAILS = `name: fails\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x ${fake({ error: "the build broke" })}' }\n`;

/** A notifier that appends each event to events.jsonl in the folder it runs in. */
function notifier(chief: Chief) {
  const ws = join(chief.dir, "ws");
  chief.run(["settings", "set", "workspace-dir", JSON.stringify(ws)]);
  const script = chief.file("notify.sh", "cat >> events.jsonl\necho >> events.jsonl\n");
  chief.run(["settings", "set", "notify-command", JSON.stringify(`sh ${script}`)]);
  const file = join(ws, ".chief-notify", "events.jsonl");
  const events = () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { script, events };
}
const notifyEvents = (chief: Chief, runId: number) => chief.run(["runs", "tail", String(runId), "--json"]).stdout.trim().split("\n").map((l) => JSON.parse(l)).filter((e: any) => e.type === "notify_command");

test("E21.3-1 gate and failure events reach the command as JSON, summary only when asked, widened only once approved, and a failing command never holds a run", async ({ chief }) => {
  const { script, events } = notifier(chief);
  expect(chief.importWorkflow(GATED).code).toBe(0);
  expect(chief.importWorkflow(FAILS).code).toBe(0);

  // A gate: the event, without the question.
  expect(chief.run(["run", "gated", "--json"]).json().run.status).toBe("waiting_gate");
  const first = events();
  expect(first).toHaveLength(1);
  expect(first[0]).toEqual({ event: "gate_waiting", workflow: "gated", run_id: 1, gate_id: expect.any(Number), gate_kind: "approve", node_id: "ok", title: "gated run 1: approve gate (ok)", url: null });
  expect(notifyEvents(chief, 1)).toEqual([expect.objectContaining({ payload: { event: "gate_waiting", ok: true } })]);

  // With notify-summary on: the gate's question too.
  chief.run(["settings", "set", "notify-summary", "true"]);
  chief.run(["run", "gated"]);
  expect(events()[1]).toMatchObject({ run_id: 2, summary: "Ship the release?" });

  // A failed run under chief serve: the error is the summary, and the link is the run's page.
  const srv = await chief.serve();
  try {
    const id = (await srv.api("POST", "/api/runs", { workflow: "fails" })).body.run.id;
    await expect.poll(() => events().find((e) => e.event === "run_failed")).toMatchObject({ workflow: "fails", run_id: id, title: `fails run ${id} failed`, url: `${srv.url}/#/runs/${id}`, summary: expect.stringContaining("the build broke") });
  } finally { await srv.stop(); }

  // Widened: not run until approved, and again not once the script it runs has changed.
  chief.run(["settings", "set", "notify-network", "true"]);
  const before = events().length;
  const held = chief.run(["run", "gated", "--json"]);
  expect(held.json().run.status, "the run goes on").toBe("waiting_gate");
  expect(events()).toHaveLength(before);
  expect(held.stderr).toContain("widens the sandbox and is not approved");
  expect(notifyEvents(chief, held.json().run.id)[0].payload).toMatchObject({ ok: false, error: expect.stringContaining("not approved") });
  const refused = chief.run(["settings", "set", "notify-command-approved", '"x"']);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain("set only by approving");
  expect(chief.run(["notify", "approve"]).code).toBe(0);
  expect(chief.run(["notify", "status"]).stdout).toContain("approved");
  chief.run(["run", "gated"]);
  expect(events()).toHaveLength(before + 1);
  writeFileSync(script, "cat >> events.jsonl\necho >> events.jsonl\n# changed\n");
  chief.run(["run", "gated"]);
  expect(events(), "the script changed: not approved any more").toHaveLength(before + 1);
  expect(chief.run(["notify", "status"]).stdout).toContain("not approved");
  chief.run(["settings", "set", "notify-network", "false"]);

  // A command that fails, and one that hangs: logged, and the run is not held.
  chief.run(["settings", "set", "notify-command", JSON.stringify("sh -c 'echo nope >&2; exit 1'")]);
  const test = chief.run(["notify", "test"]);
  expect(test.code).toBe(1);
  expect(test.stdout).toContain("not delivered: exited with code 1: nope");
  chief.run(["settings", "set", "notify-command", JSON.stringify("sleep 30")]);
  const t0 = Date.now();
  const slow = chief.run(["run", "gated", "--json"], { env: { CHIEF_NOTIFY_TIMEOUT_MS: "800" } });
  expect(slow.json().run.status).toBe("waiting_gate");
  expect(Date.now() - t0, "waited for the command only as long as its time-out").toBeLessThan(15_000);
  expect(notifyEvents(chief, slow.json().run.id)[0].payload).toMatchObject({ ok: false, error: expect.stringContaining("did not finish") });

  // PUT /api/settings cannot approve either.
  const srv2 = await chief.serve();
  try {
    const r = await srv2.api("PUT", "/api/settings", { "notify-command-approved": "x" });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("set only by approving");
  } finally { await srv2.stop(); }
});

test("E21.3-2 Settings › Advanced: the command, network, Approve and Test notification", async ({ chief, page }) => {
  const ws = join(chief.dir, "ws");
  chief.run(["settings", "set", "workspace-dir", JSON.stringify(ws)]);
  const script = chief.file("notify.sh", "cat >> events.jsonl\necho delivered\n");
  const srv = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  const setting = async (k: string) => (await srv.api("GET", "/api/settings")).body[k];
  try {
    await page.goto(`${srv.url}/#/settings/advanced`);
    await tid("setting-notify-command").fill(`sh ${script}`);
    await expect.poll(() => setting("notify-command")).toBe(`sh ${script}`);
    await expect(tid("notify-approve")).toHaveCount(0);
    await tid("notify-test").click();
    await expect(tid("notify-test-result")).toContainText("Delivered");
    await expect(tid("notify-test-result")).toContainText("delivered");
    expect(JSON.parse(readFileSync(join(ws, ".chief-notify", "events.jsonl"), "utf8"))).toMatchObject({ event: "test", url: `${srv.url}/#/settings` });

    await tid("setting-notify-network").click();
    await expect.poll(() => setting("notify-network")).toBe(true);
    await expect(tid("notify-approve")).toBeVisible();
    await tid("notify-test").click();
    await expect(tid("notify-test-result")).toContainText("not approved");
    await tid("notify-approve").click();
    await expect(tid("notify-approve")).toHaveCount(0);
    await expect(tid("notify-approved")).toBeVisible();
    await tid("notify-test").click();
    await expect(tid("notify-test-result")).toContainText("Delivered");
    await expect(page.getByRole("button", { name: /^save$/i })).toHaveCount(0);
  } finally { await srv.stop(); }
});
