import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, fake, test } from "../helpers";

/** Phase 24's gists became the notes of a workflow (26.8). */
test("E24.1-1 a finished run files nothing on its own", async ({ chief }) => {
  expect(chief.importWorkflow(`name: weekly\nnodes:\n  - { id: collect, type: agent, mcp: [], prompt: 'Collect ${fake({ output: { ok: true } })}' }\n`).code).toBe(0);
  const srv = await chief.serve({ env: { CHIEF_TAKEAWAYS: "on" } });
  try {
    const run = (await srv.api("POST", "/api/runs", { workflow: "weekly" })).body.run.id;
    await chief.until(async () => (await srv.api("GET", `/api/runs/${run}`)).body.run.status === "completed");
    expect((await srv.api("GET", "/api/workflows/weekly/notes")).body).toEqual([]);
    expect(chief.calls()).toHaveLength(1);
  } finally { await srv.stop(); }
});

test("E24.2-1 a gist saved before 26.8 is a note of its workflow", async ({ chief }) => {
  expect(chief.importWorkflow("name: weekly\nnodes:\n  - { id: collect, type: agent, mcp: [], prompt: 'Collect' }\n").code).toBe(0);
  const row = (status: string, text: string, next: string) => `INSERT INTO digest__knowledge (workflow_name, status, statement, next, created_at, updated_at) VALUES ('weekly', '${status}', '${text}', '${next}', '2026-12-05', '2026-12-05');`;
  const r = spawnSync("/usr/bin/sqlite3", [join(chief.home, "chief.db"), [
    "DELETE FROM system__migrations WHERE id = 22;",
    row("saved", "Keep the count at the top.", "when you brief, check it"), row("saved", "Item b slips.", ""), row("folded", "Nobody chose this.", ""),
  ].join("\n")], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  const srv = await chief.serve();
  try {
    const notes = (await srv.api("GET", "/api/workflows/weekly/notes")).body;
    expect(notes.map((n: any) => n.text)).toEqual(["Keep the count at the top. (when you brief, check it)", "Item b slips."]);
    expect((await srv.api("GET", "/api/gists")).status).toBe(404);
  } finally { await srv.stop(); }
});
