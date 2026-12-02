import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, fake, roomyLayout, test } from "../helpers";

/** Phase 20.10: a script is run by a check; the Script block is gone, `type: script` still loads. */

const FETCH = `cat > /dev/null
echo '{"count": 3, "side_effects": [{"kind": "file", "ref": "out.csv"}]}'
`;

test("E20.10-1 a check that runs a script gives the JSON it prints as value, and its approval covers the script's content", ({ chief }) => {
  chief.file("fetch.sh", FETCH);
  expect(chief.importWorkflow(`
name: fetcher
nodes:
  - { id: fetch, type: check, command: 'sh fetch.sh', sandbox: { network: true } }
  - { id: words, type: check, command: 'echo plain words' }
  - { id: use, type: agent, mcp: [], prompt: 'count={{nodes.fetch.output.value.count}} ${fake({ output: { ok: true } })}' }
edges: [fetch -> use, words -> use]
`).code).toBe(0);

  const refused = chief.run(["run", "fetcher", "--json"]);
  expect(refused.code).toBe(1);
  expect(refused.json().error).toContain("is not approved for its current command, the files it runs and its sandbox settings");
  expect(chief.run(["workflow", "approve", "fetcher"]).code).toBe(0);

  const r = chief.run(["run", "fetcher", "--json"]);
  expect(r.code, r.stderr).toBe(0);
  const out = (id: string) => r.json().node_runs.find((n: any) => n.node_id === id).output;
  expect(out("fetch")).toMatchObject({ passed: true, exit_code: 0, value: { count: 3 } });
  expect(out("words"), "text is not a value").toEqual({ passed: true, exit_code: 0, output: "plain words" });
  expect(chief.calls().at(-1)!.prompt).toContain("count=3");
  const shown = chief.run(["runs", "show", String(r.json().run.id), "--json"]).json();
  expect(shown.side_effects).toEqual([expect.objectContaining({ kind: "file", ref: "out.csv" })]);

  // The script the command runs changed: approved no longer, until approved again.
  writeFileSync(join(chief.dir, "fetch.sh"), FETCH.replace('"count": 3', '"count": 4'));
  const changed = chief.run(["run", "fetcher", "--json"]);
  expect(changed.code).toBe(1);
  expect(changed.json().error).toContain("is not approved for its current command");
  expect(chief.run(["workflow", "approve", "fetcher"]).code).toBe(0);
  expect(chief.run(["run", "fetcher", "--json"]).json().node_runs.find((n: any) => n.node_id === "fetch").output.value).toEqual({ count: 4, side_effects: [{ kind: "file", ref: "out.csv" }] });

  // The older `type: script` still loads and runs.
  chief.file("old.sh", "cat > /dev/null\necho '{\"old\": true}'\n");
  expect(chief.importWorkflow("name: older\nnodes:\n  - { id: s, type: script, run: old.sh }\n").code).toBe(0);
  expect(chief.run(["run", "older", "--json"]).json().node_runs[0].output).toEqual({ old: true });
});

test("E20.10-2 the designer has no Script block, and a workflow with a script step still opens and edits", async ({ chief, page }) => {
  chief.file("old.sh", "cat > /dev/null\necho '{}'\n");
  expect(chief.importWorkflow(`
name: older
nodes:
  - { id: s, type: script, run: old.sh }
  - { id: each, type: for-each, over: '["a"]', node: { type: script, run: old.sh } }
edges: [s -> each]
`).code).toBe(0);
  const srv = await chief.serve();
  await roomyLayout(srv);
  const tid = (id: string) => page.getByTestId(id);
  try {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${srv.url}/#/designer/older`);
    await expect(tid("palette")).toHaveAttribute("data-ready", "true");
    await expect(tid("palette-check")).toBeVisible();
    await expect(tid("palette-script")).toHaveCount(0);

    await tid("flow-node-s").click();
    await expect(tid("node-panel")).toHaveAttribute("data-node-type", "script");
    await tid("node-run").fill("old2.sh");
    await expect.poll(async () => (await srv.api("GET", "/api/workflows/older")).body.definition.nodes[0].run).toBe("old2.sh");

    await tid("flow-node-each").click();
    await expect(tid("inner-type")).toHaveValue("script");
    await expect(tid("inner-type").locator('option[value="script"]'), "only for the step that already is one").toHaveCount(1);
    await tid("inner-type").selectOption("check");
    await expect(tid("inner-type").locator('option[value="script"]')).toHaveCount(0);
  } finally {
    await srv.stop();
  }
});
