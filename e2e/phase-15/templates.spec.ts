import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "../helpers";

/**
 * Workflow templates (15.133): a workflow can be imported from a link to its file — a template in the public templates
 * repository, usually — as well as from a file on disk or pasted text.
 *
 * The files are served from this machine by a small server in its own process: the CLI is started with `spawnSync`,
 * which would block a server running in the test's own process, and a case that needs GitHub to be up is not a case.
 */

const BRIEF = `name: topic-brief
description: Research a topic and write a one-page brief
inputs: { topic: solar panels }
nodes:
  - { id: research, type: agent, mcp: [], prompt: 'List five facts about {{inputs.topic}}.' }
  - { id: write, type: agent, mcp: [], prompt: 'Write a one-page brief from {{nodes.research.output}}' }
edges: [research -> write]
`;

/** Serve `files` on 127.0.0.1 from a child process; resolves with its origin. */
async function serveFiles(files: Record<string, string>): Promise<{ origin: string; proc: ChildProcess }> {
  const dir = mkdtempSync(join(tmpdir(), "chief-templates-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const code = `
    const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
    const s = http.createServer((req, res) => {
      const f = path.join(${JSON.stringify(dir)}, path.basename(decodeURIComponent(req.url)));
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "Content-Type": f.endsWith(".html") ? "text/html" : "text/plain" }); res.end(fs.readFileSync(f));
    });
    s.listen(0, "127.0.0.1", () => process.stdout.write(String(s.address().port) + "\\n"));`; // not console.log: FORCE_COLOR would colour the number
  const proc = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<string>((ok, fail) => {
    proc.stdout!.once("data", (d) => ok(String(d).trim()));
    proc.once("exit", (c) => fail(new Error(`file server exited with ${c}`)));
  });
  return { origin: `http://127.0.0.1:${port}`, proc };
}

test("E15.133-1 a workflow imports from a link: the CLI saves it, the API fetches it, and bad links say why", async ({ chief }) => {
  const files = await serveFiles({ "topic-brief.yaml": BRIEF, "page.html": "<!doctype html><html><body>a page</body></html>" });
  try {
    // The CLI takes a link where it takes a file, and saves the workflow as an import from disk would.
    const r = chief.run(["workflow", "import", `${files.origin}/topic-brief.yaml`]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("imported topic-brief (version 1)");
    expect(chief.run(["workflow", "export", "topic-brief"]).stdout).toContain("Write a one-page brief");

    // A link that is not a workflow file is refused with the reason, and nothing is saved.
    const page = chief.run(["workflow", "import", `${files.origin}/page.html`]);
    expect(page.code).not.toBe(0);
    expect(page.stderr).toContain("is a web page, not a workflow file");
    const missing = chief.run(["workflow", "import", `${files.origin}/nope.yaml`]);
    expect(missing.stderr).toContain("HTTP 404");
    // Plain http is for this machine only.
    expect(chief.run(["workflow", "import", "http://example.com/x.yaml"]).stderr).toContain("only https links can be imported");

    // The API fetches the text and saves nothing: the designer shows it for review first.
    const srv = await chief.serve();
    try {
      const meta = await srv.api("GET", "/api/meta");
      expect(meta.body.templates_repo).toBe("https://github.com/ccwukong/chief-workflow-templates");
      const before = (await srv.api("GET", "/api/workflows")).body.length;
      const got = await srv.api("POST", "/api/workflows/fetch", { url: `${files.origin}/topic-brief.yaml` });
      expect(got.status, JSON.stringify(got.body)).toBe(200);
      expect(got.body.yaml).toBe(BRIEF);
      expect((await srv.api("GET", "/api/workflows")).body.length).toBe(before);
      expect((await srv.api("POST", "/api/workflows/fetch", {})).status).toBe(400);
      const refused = await srv.api("POST", "/api/workflows/fetch", { url: "ftp://example.com/x.yaml" });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toContain("only https");
    } finally {
      await srv.stop();
    }
  } finally {
    files.proc.kill();
  }
});

test("E15.133-2 the designer's Import fetches a link onto the canvas and points at the templates", async ({ chief, page }) => {
  const files = await serveFiles({ "topic-brief.yaml": BRIEF });
  const srv = await chief.serve();
  try {
    await page.goto(srv.url + "/#/designer");
    await page.getByTestId("btn-import").click();
    // The templates are one click away, and the note says whose responsibility a template is.
    const note = page.getByTestId("import-templates");
    await expect(note.getByRole("link", { name: "Browse the workflow templates" })).toHaveAttribute("href", "https://github.com/ccwukong/chief-workflow-templates");
    await expect(note).toContainText("your own responsibility");

    // A bad link reports why, in the dialog.
    await page.getByTestId("import-url").fill(`${files.origin}/nope.yaml`);
    await page.getByTestId("import-fetch").click();
    await expect(page.getByTestId("import-errors")).toContainText("HTTP 404");

    // A good one fills the text box — read before it is loaded — and loads like pasted text.
    await page.getByTestId("import-url").fill(`${files.origin}/topic-brief.yaml`);
    await page.getByTestId("import-fetch").click();
    await expect(page.getByTestId("import-yaml")).toHaveValue(BRIEF);
    await expect(page.getByTestId("import-url")).toHaveValue("");
    await page.getByTestId("import-load").click();
    await expect(page.getByTestId("import-modal")).toHaveCount(0);
    for (const n of ["research", "write"]) await expect(page.getByTestId(`flow-node-${n}`)).toBeVisible();
  } finally {
    await srv.stop();
    files.proc.kill();
  }
});
