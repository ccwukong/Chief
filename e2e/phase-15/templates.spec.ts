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

test("E15.135-1 Import opens on the templates: a folder name, or a link into it, loads the template onto the canvas", async ({ chief, page }) => {
  // The server reads templates from `CHIEF_TEMPLATES_RAW`; here, a file server on this machine instead of GitHub.
  const files = await serveFiles({ "topic-brief.yaml": BRIEF });
  const srv = await chief.serve({ env: { CHIEF_TEMPLATES_RAW: files.origin } });
  try {
    // The API: the folder, a folder page, a file page and a raw link all name the same template; anything else says
    // what form it wants, and a folder that is not there says so.
    for (const template of ["Research/topic-brief", " /Research/topic-brief/ ",
      "https://github.com/ccwukong/chief-workflow-templates/tree/main/Research/topic-brief",
      "https://github.com/ccwukong/chief-workflow-templates/blob/main/Research/topic-brief/topic-brief.yaml",
      "https://raw.githubusercontent.com/ccwukong/chief-workflow-templates/main/Research/topic-brief/topic-brief.yaml"]) {
      const got = await srv.api("POST", "/api/workflows/fetch", { template });
      expect(got.status, `${template}: ${JSON.stringify(got.body)}`).toBe(200);
      expect(got.body).toMatchObject({ yaml: BRIEF, template: "Research/topic-brief" });
    }
    const bad = await srv.api("POST", "/api/workflows/fetch", { template: "topic-brief" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("<Category>/<template>");
    const none = await srv.api("POST", "/api/workflows/fetch", { template: "Research/nothing-here" });
    expect(none.body.error).toContain('there is no template "Research/nothing-here"');

    // The dialog opens on the templates, with the repository's address fixed in front of the field.
    await page.goto(srv.url + "/#/designer");
    await page.getByTestId("btn-import").click();
    await expect(page.getByTestId("import-tab-template")).toHaveAttribute("data-state", "active");
    await expect(page.getByTestId("import-template-prefix")).toHaveText("https://github.com/ccwukong/chief-workflow-templates/tree/main/");
    await expect(page.getByTestId("import-template")).toBeFocused();
    // No file picker and no free link field: two ways in, one per tab.
    await expect(page.getByTestId("import-file")).toHaveCount(0);
    await expect(page.getByTestId("import-url")).toHaveCount(0);
    const note = page.getByTestId("import-templates");
    await expect(note.getByRole("link", { name: "Browse the workflow templates" })).toHaveAttribute("href", "https://github.com/ccwukong/chief-workflow-templates");
    await expect(note).toContainText("your own responsibility");

    // A folder that is not there reports why, in the dialog; the right one loads its steps.
    await page.getByTestId("import-template").fill("Research/nothing-here");
    await page.getByTestId("import-template-load").click();
    await expect(page.getByTestId("import-errors")).toContainText('no template "Research/nothing-here"');
    await page.getByTestId("import-template").fill("Research/topic-brief");
    await page.getByTestId("import-template").press("Enter");
    await expect(page.getByTestId("import-modal")).toHaveCount(0);
    for (const n of ["research", "write"]) await expect(page.getByTestId(`flow-node-${n}`)).toBeVisible();
    await expect(page.getByTestId("designer-note")).toContainText("from the template Research/topic-brief");
  } finally {
    await srv.stop();
    files.proc.kill();
  }
});

test("E15.135-2 the YAML tab is a code editor: coloured, numbered, indenting, and it loads what is typed", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.goto(srv.url + "/#/designer");
    await page.getByTestId("btn-import").click();
    await page.getByTestId("import-tab-yaml").click();
    const editor = page.getByTestId("import-yaml");
    await editor.fill(BRIEF);
    // The text is coloured by kind, and a block scalar's prose is not read as YAML.
    const colours = page.getByTestId("import-yaml-colours");
    await expect(colours.locator('[data-yaml="key"]', { hasText: "nodes" })).toHaveCount(1);
    await expect(colours.locator('[data-yaml="key"]', { hasText: /^id$/ })).toHaveCount(2);
    await expect(colours.locator('[data-yaml="string"]').first()).toHaveText("'List five facts about {{inputs.topic}}.'");
    await expect(colours.locator('[data-yaml="key"]', { hasText: "edges" })).toHaveCount(1);
    await expect(page.getByTestId("import-yaml-code")).toContainText("7");

    // Enter after `key:` goes one level in; Tab is two spaces.
    await editor.fill("name: typed\nnodes:");
    await editor.press("End");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("- { id: only, type: agent, prompt: x }");
    await expect(editor).toHaveValue("name: typed\nnodes:\n  - { id: only, type: agent, prompt: x }");
    await page.getByTestId("import-load").click();
    await expect(page.getByTestId("import-modal")).toHaveCount(0);
    await expect(page.getByTestId("flow-node-only")).toBeVisible();
  } finally {
    await srv.stop();
  }
});
