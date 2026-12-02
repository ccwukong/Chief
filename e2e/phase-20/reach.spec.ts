import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, fake, test, type Chief } from "../helpers";

/** Phase 20: reach. */
const show = (chief: Chief, id: number) => chief.run(["runs", "show", String(id), "--json"]).json();

const TRIGGERED = (command: string, extra = "") => `
name: on-new
trigger: { every: 200ms, command: ${JSON.stringify(command)}${extra} }
nodes:
  - { id: handle, type: agent, mcp: [], prompt: 'handle {{inputs.trigger.title}} ${fake({ output: { ok: true } })}' }
`;

test("E20.1-1 a trigger starts one run per new item, never twice, and says what is wrong with its command", ({ chief }) => {
  writeFileSync(join(chief.dir, "items.json"), JSON.stringify([{ key: 1, title: "first" }, { key: "two", title: "second" }]));
  expect(chief.importWorkflow(TRIGGERED("cat items.json")).code).toBe(0);
  const first = chief.run(["trigger", "on-new", "--json"]).json();
  expect(first).toMatchObject({ items: 2, already: 0 });
  expect(first.started).toHaveLength(2);
  expect(chief.calls().map((c) => c.prompt.split(" ").slice(0, 2).join(" "))).toEqual(["handle first", "handle second"]);
  expect(show(chief, first.started[0]).run.status).toBe("completed");
  const again = chief.run(["trigger", "on-new", "--json"]).json();
  expect(again, "a key is started once").toMatchObject({ items: 2, started: [], already: 2 });

  writeFileSync(join(chief.dir, "items.json"), JSON.stringify([{ key: 1 }, { key: 3, title: "third" }]));
  expect(chief.run(["trigger", "on-new", "--json"]).json()).toMatchObject({ items: 2, already: 1, started: [expect.any(Number)] });

  expect(chief.importWorkflow(TRIGGERED("echo not json").replace("on-new", "bad")).code).toBe(0);
  const bad = chief.run(["trigger", "bad", "--json"]);
  expect(bad.code).toBe(1);
  expect(bad.json().error).toContain("must print a JSON list");

  const net = chief.importWorkflow(TRIGGERED("echo []", ", sandbox: { network: true }").replace("on-new", "online"));
  expect(net.stdout + net.stderr, "listed for review at import").toContain("trigger");
  expect(chief.run(["trigger", "online", "--json"]).json().error).toContain("not approved");
  expect(chief.run(["workflow", "approve", "online"]).code).toBe(0);
  expect(chief.run(["trigger", "online", "--json"]).json()).toMatchObject({ items: 0, started: [] });

  const fixed = chief.run(["workflow", "validate", chief.file("p.yaml", "name: p\ntrigger: { command: 'echo {{inputs.x}}' }\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: x }\n"), "--json"]);
  expect(fixed.json().errors.join("\n")).toContain("the trigger's `command` is fixed text");
});

test("E20.1-2 chief serve checks a trigger on its interval and runs what is new", async ({ chief }) => {
  writeFileSync(join(chief.dir, "items.json"), JSON.stringify([{ key: "a", title: "alpha" }]));
  expect(chief.importWorkflow(TRIGGERED("cat items.json")).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TRIGGER_TICK_MS: "100" } });
  try {
    await chief.until(async () => ((await srv.api("GET", "/api/runs")).body as any[]).some((r: any) => r.status === "completed"), 20_000);
    writeFileSync(join(chief.dir, "items.json"), JSON.stringify([{ key: "a", title: "alpha" }, { key: "b", title: "beta" }]));
    await chief.until(async () => ((await srv.api("GET", "/api/runs")).body as any[]).filter((r: any) => r.status === "completed").length === 2, 20_000);
    await new Promise((r) => setTimeout(r, 600));
    expect(((await srv.api("GET", "/api/runs")).body as any[]).length, "nothing started twice").toBe(2);
    expect(chief.calls().map((c) => c.prompt.split(" ")[1])).toEqual(["alpha", "beta"]);
  } finally {
    await srv.stop();
  }
});

/** A stand-in `gh`: `pr edit` is recorded, `api …/reviews` prints the reviews file. */
function fakeGh(chief: Chief): { env: Record<string, string>; reviews: (list: object[]) => void; log: () => string } {
  const bin = join(chief.dir, "gh.sh"), reviews = join(chief.dir, "reviews.json"), log = join(chief.dir, "gh.log");
  writeFileSync(reviews, "[]");
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> ${log}\nif [ "$1" = "api" ]; then cat ${reviews}; fi\n`, { mode: 0o755 });
  return { env: { CHIEF_GH_BIN: bin }, reviews: (list) => writeFileSync(reviews, JSON.stringify(list)), log: () => readFileSync(log, "utf8") };
}

const ROUTED = (gate: string) => `
name: release
nodes:
  - { id: build, type: agent, mcp: [], prompt: 'build ${fake({ output: { ok: true } })}' }
  - { id: ship, type: gate, kind: approve, value: "v1.2", ${gate} }
  - { id: deploy, type: agent, mcp: [], prompt: 'deploy ${fake({ output: { done: true } })}' }
edges: [build -> ship, ship -> deploy]
`;

test("E20.2-1 a gate waits for its approvers' GitHub reviews, counts only them, and rejects on changes requested", ({ chief }) => {
  const gh = fakeGh(chief);
  expect(chief.importWorkflow(ROUTED('approver: [alice, bob], via: github-review, pr: "https://github.com/o/r/pull/7"')).code).toBe(0);
  const r = chief.run(["run", "release", "--json"], { env: gh.env }).json();
  expect(r.run.status).toBe("waiting_gate");
  const gate = r.gates.find((g: any) => g.status === "waiting");
  expect(gate.payload.routed).toMatchObject({ via: "github-review", approvers: ["alice", "bob"], requested: "review requested" });
  expect(gh.log(), "the reviews were requested").toContain("pr edit https://github.com/o/r/pull/7 --add-reviewer alice,bob");

  const at = () => new Date(Date.now() + 1000).toISOString();
  gh.reviews([{ user: { login: "mallory" }, state: "APPROVED", submitted_at: at() }, { user: { login: "alice" }, state: "APPROVED", submitted_at: at() }]);
  const one = chief.run(["gate", "check", String(gate.id), "--json"], { env: gh.env }).json();
  expect(one, "alice alone is not enough, mallory does not count").toMatchObject({ answered: false, approved: ["alice"] });
  gh.reviews([{ user: { login: "alice" }, state: "APPROVED", submitted_at: at() }, { user: { login: "Bob" }, state: "APPROVED", submitted_at: at() }]);
  const both = chief.run(["gate", "check", String(gate.id), "--json"], { env: gh.env }).json();
  expect(both.answered).toBe(true);
  const done = show(chief, 1);
  expect(done.run.status).toBe("completed");
  expect(done.gates.find((g: any) => g.id === gate.id).answer).toMatchObject({ decision: "approve", via: "github-review", by: "alice, bob" });

  // Changes requested by an approver rejects, with their words.
  chief.run(["run", "release"], { env: gh.env });
  const second = chief.run(["gate", "list", "--json"]).json()[0];
  gh.reviews([{ user: { login: "bob" }, state: "CHANGES_REQUESTED", body: "not on a Friday", submitted_at: at() }]);
  chief.run(["gate", "check", String(second.id)], { env: gh.env });
  const rejected = show(chief, 2);
  expect(rejected.run.status).toBe("cancelled");
  expect(rejected.gates.find((g: any) => g.id === second.id).answer).toMatchObject({ decision: "reject", by: "bob", text: "not on a Friday" });
});

test("E20.2-2 a command says who decided, only a listed approver counts, and chief serve checks on its own", async ({ chief }) => {
  writeFileSync(join(chief.dir, "decision.json"), JSON.stringify({ decision: "approve", by: "dave" }));
  expect(chief.importWorkflow(ROUTED("approver: carol, via: command, command: 'cat decision.json', every: 200ms")).code).toBe(0);
  chief.run(["run", "release"]);
  const gate = chief.run(["gate", "list", "--json"]).json()[0];
  expect(chief.run(["gate", "check", String(gate.id), "--json"]).json(), "dave is not the approver").toMatchObject({ answered: false });
  const srv = await chief.serve({ env: { CHIEF_WAKER_TICK_MS: "100" } });
  try {
    writeFileSync(join(chief.dir, "decision.json"), JSON.stringify({ decision: "approve", by: "carol", text: "go" }));
    await chief.until(async () => (await srv.api("GET", "/api/runs/1")).body.run.status === "completed", 20_000);
    const g = (await srv.api("GET", "/api/runs/1")).body.gates.find((x: any) => x.id === gate.id);
    expect(g.answer).toMatchObject({ decision: "approve", by: "carol", via: "command", text: "go" });
  } finally {
    await srv.stop();
  }
  for (const [yaml, message] of [
    [ROUTED("via: github-review"), "needs both `approver`"],
    [ROUTED("approver: alice, via: github-review"), "needs `pr`"],
    [ROUTED("approver: alice, via: command"), "needs `command`"],
  ]) {
    const v = chief.run(["workflow", "validate", chief.file("v.yaml", yaml), "--json"]).json();
    expect(v.errors.join("\n"), message).toContain(message);
  }
});

test("E20.3-1 a step held to a window waits for it, and a person may run it now or stop", async ({ chief }) => {
  // 2026-12-05 is a Saturday; local time, as the window is.
  const SATURDAY = { CHIEF_WINDOW_NOW: "2026-12-05T10:00:00" }, MONDAY = { CHIEF_WINDOW_NOW: "2026-12-07T09:00:30" };
  expect(chief.importWorkflow(`
name: deploy
nodes:
  - { id: build, type: agent, mcp: [], prompt: 'build ${fake({ output: { ok: true } })}' }
  - { id: ship, type: agent, mcp: [], window: { days: mon-fri, hours: "09:00-17:00" }, prompt: 'ship ${fake({ output: { shipped: true } })}' }
edges: [build -> ship]
`).code).toBe(0);
  const r = chief.run(["run", "deploy", "--json"], { env: SATURDAY }).json();
  expect(r.run.status).toBe("waiting_gate");
  const gate = r.gates.find((g: any) => g.status === "waiting");
  expect(gate).toMatchObject({ reason: "window", kind: "input" });
  expect(new Date(gate.payload.next_at).getDay(), "it starts on Monday").toBe(1);
  expect(new Date(gate.payload.next_at).getHours()).toBe(9);
  expect(chief.calls().map((c) => c.prompt.split(" ")[0])).toEqual(["build"]);
  chief.run(["gate", "answer", String(gate.id), '{"option": "run-now"}'], { env: SATURDAY });
  expect(show(chief, 1).run.status, "run now").toBe("completed");

  chief.run(["run", "deploy"], { env: SATURDAY });
  const second = chief.run(["gate", "list", "--json"]).json()[0];
  chief.run(["gate", "answer", String(second.id), '{"option": "stop"}'], { env: SATURDAY });
  expect(show(chief, 2).run.status).toBe("cancelled");

  chief.run(["run", "deploy"], { env: SATURDAY });
  expect(show(chief, 3).run.status).toBe("waiting_gate");
  const srv = await chief.serve({ env: { ...MONDAY, CHIEF_WAKER_TICK_MS: "100" } });
  try {
    await chief.until(async () => (await srv.api("GET", "/api/runs/3")).body.run.status === "completed", 20_000);
  } finally {
    await srv.stop();
  }
  const bad = chief.run(["workflow", "validate", chief.file("w.yaml", "name: w\nnodes:\n  - { id: a, type: agent, mcp: [], window: { days: weekdays, hours: '9-5' }, prompt: x }\n"), "--json"]).json();
  expect(bad.errors.join("\n")).toContain('window: "weekdays" is not a day');
});
