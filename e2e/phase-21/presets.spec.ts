import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, FAKE_CODEX, test, type Chief } from "../helpers";

/** 21.4: recommended MCP servers from the templates repository, added through the CLI's own command. */
const PRESETS = {
  version: 1,
  presets: [
    { id: "brave-search", name: "Brave Search", description: "Web search.", transport: "stdio", command: "npx", args: ["-y", "@brave/brave-search-mcp-server"], values: [{ name: "BRAVE_API_KEY", label: "Brave Search API key", kind: "env", secret: true }] },
    { id: "chrome-devtools", name: "Chrome DevTools", description: "A headless Chrome.", transport: "stdio", command: "npx", args: ["-y", "chrome-devtools-mcp@latest", "--headless", "--isolated"], values: [] },
    { id: "github", name: "GitHub", description: "GitHub's remote server.", transport: "http", url: "https://api.githubcopilot.com/mcp/", values: [{ name: "Authorization", label: "GitHub personal access token", kind: "header", format: "Bearer {value}", secret: true }] },
    { id: "fetch", name: "Fetch", description: "Fetches a page.", requires: "uv", transport: "stdio", command: "uvx", args: ["mcp-server-fetch"], values: [] },
  ],
};
const KEY = "bsk-secret-0123456789";

/** Serve `files` on 127.0.0.1 from a child process (the CLI runs via `spawnSync`, which would block an in-process server). */
async function serveFiles(files: Record<string, string>): Promise<{ origin: string; proc: ChildProcess }> {
  const dir = mkdtempSync(join(tmpdir(), "chief-presets-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const code = `
    const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
    const s = http.createServer((req, res) => {
      const f = path.join(${JSON.stringify(dir)}, path.basename(decodeURIComponent(req.url)));
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "Content-Type": "text/plain" }); res.end(fs.readFileSync(f));
    });
    s.listen(0, "127.0.0.1", () => process.stdout.write(String(s.address().port) + "\\n"));`;
  const proc = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<string>((ok, fail) => { proc.stdout!.once("data", (d) => ok(String(d).trim())); proc.once("exit", (c) => fail(new Error(`file server exited with ${c}`))); });
  return { origin: `http://127.0.0.1:${port}`, proc };
}
/** Every file under `dir` whose text contains `needle`. */
function filesContaining(dir: string, needle: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); const st = statSync(p); if (st.isDirectory()) walk(p); else if (st.size < 50_000_000 && readFileSync(p).includes(needle)) out.push(p); } };
  walk(dir);
  return out;
}
const mcpAdds = (chief: Chief) => chief.mcpAdds();

test("E21.4-1 chief mcp presets prints each preset's command for Claude Code and the snippet for Codex, and runs nothing", async ({ chief }) => {
  const files = await serveFiles({ "mcp-presets.json": JSON.stringify(PRESETS) });
  try {
    const env = { CHIEF_TEMPLATES_RAW: files.origin };
    const r = chief.run(["mcp", "presets"], { env });
    expect(r.code, r.stderr).toBe(0);
    for (const id of ["brave-search", "chrome-devtools", "github", "fetch"]) expect(r.stdout).toContain(`${id} — `);
    expect(r.stdout).toContain('mcp add --scope user --transport stdio -e "BRAVE_API_KEY=<your Brave Search API key>" brave-search -- npx -y @brave/brave-search-mcp-server');
    expect(r.stdout).toContain('mcp add --scope user --transport http -H "Authorization: Bearer <your GitHub personal access token>" github https://api.githubcopilot.com/mcp/');
    expect(r.stdout).toContain("needs: uv");
    expect(mcpAdds(chief), "nothing was run").toEqual([]);

    const codex = chief.run(["mcp", "presets", "--adapter", "codex", "--json"], { env }).json();
    const brave = codex.presets.find((p: any) => p.id === "brave-search");
    expect(brave.runnable).toBe(false);
    expect(brave.snippet).toBe('[mcp_servers.brave-search]\ncommand = "npx"\nargs = ["-y", "@brave/brave-search-mcp-server"]\nenv = { BRAVE_API_KEY = "<your Brave Search API key>" }');
  } finally { files.proc.kill(); }

  const broken = await serveFiles({ "mcp-presets.json": JSON.stringify({ presets: [{ id: "x", name: "X", description: "x", transport: "ftp" }] }) });
  try {
    const r = chief.run(["mcp", "presets"], { env: { CHIEF_TEMPLATES_RAW: broken.origin } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("mcp-presets.json is not valid: preset 1 (x): `transport` is \"stdio\" or \"http\"");
  } finally { broken.proc.kill(); }
  const add = chief.run(["mcp", "add", "brave-search"]);
  expect(add.code).toBe(1);
  expect(add.stderr).toContain("unknown command: mcp add");
});

test("E21.4-2 the preview is the argv the add runs, with the key masked; the CLI gets the real key, which Chief returns masked and keeps nowhere", async ({ chief }) => {
  const files = await serveFiles({ "mcp-presets.json": JSON.stringify(PRESETS) });
  const srv = await chief.serve({ env: { CHIEF_TEMPLATES_RAW: files.origin } });
  try {
    const apply = (id: string, b: object) => srv.api("POST", `/api/mcp/presets/${id}/apply`, { adapter: "claude-code", ...b });
    const preview = await apply("brave-search", { name: "brave-search", values: { BRAVE_API_KEY: KEY }, dryRun: true });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.command).toMatch(/mcp add --scope user --transport stdio -e BRAVE_API_KEY=•+ brave-search -- npx -y @brave\/brave-search-mcp-server$/);
    expect(JSON.stringify(preview.body)).not.toContain(KEY);
    expect(mcpAdds(chief), "a preview runs nothing").toEqual([]);

    const added = await apply("brave-search", { name: "brave-search", values: { BRAVE_API_KEY: KEY } });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.command, "what ran is what was previewed").toBe(preview.body.command);
    const got = mcpAdds(chief);
    expect(got).toHaveLength(1);
    expect(got[0].argv).toEqual(["mcp", "add", "--scope", "user", "--transport", "stdio", "-e", `BRAVE_API_KEY=${KEY}`, "brave-search", "--", "npx", "-y", "@brave/brave-search-mcp-server"]);
    expect(added.body.stdout, "the CLI echoed the key; Chief masks it").toContain("BRAVE_API_KEY=••••••");
    expect(JSON.stringify(added.body)).not.toContain(KEY);
    expect(added.body.after?.count ?? (await srv.api("GET", "/api/mcp")).body.filter((r: any) => r.name === "brave-search").length).toBeTruthy();
    expect(filesContaining(chief.home, KEY), "no file under Chief's home holds the key").toEqual([]);

    // A header value is masked the same way.
    const gh = await apply("github", { values: { Authorization: "ghp_token_abcdef" }, dryRun: true });
    expect(gh.body.command).toMatch(/-H Authorization: ?•+ github https:\/\/api\.githubcopilot\.com\/mcp\/$/);

    for (const bad of ["-x", "has space"]) {
      const r = await apply("chrome-devtools", { name: bad, dryRun: true });
      expect(r.status, bad).toBe(400);
      expect(r.body.error, bad).toContain("must not start with a dash");
    }
    expect((await apply("brave-search", { name: "b2" })).body.error, "the key is needed to add").toContain("Brave Search API key is needed");
    const codex = await srv.api("POST", "/api/mcp/presets/chrome-devtools/apply", { adapter: "codex", dryRun: true });
    expect(codex.status).toBe(409);
    expect(codex.body.error).toContain("Chief does not write it");
  } finally { await srv.stop(); files.proc.kill(); }
});

test("E21.4-3 Settings › MCP servers › Recommended: a side panel with the masked key and the exact command, Add, and a snippet for a CLI without mcp add", async ({ chief, page }) => {
  const files = await serveFiles({ "mcp-presets.json": JSON.stringify(PRESETS) });
  // Codex installed too: the CLI picker offers only installed CLIs, and Codex has no `mcp add`.
  const srv = await chief.serve({ env: { CHIEF_TEMPLATES_RAW: files.origin, CHIEF_CODEX_BIN: FAKE_CODEX, CODEX_HOME: chief.file("codex-home/.keep", "").replace(/\/\.keep$/, "") } });
  const tid = (id: string) => page.getByTestId(id);
  try {
    await page.setViewportSize({ width: 1400, height: 950 });
    await page.goto(`${srv.url}/#/settings/mcp`);
    await tid("mcp-presets-show").click();
    await tid("mcp-preset-open-brave-search").click();
    const panel = tid("mcp-preset-panel");
    await expect(panel).toBeVisible();
    await expect(tid("mcp-preset-panel-resize")).toBeVisible();
    await expect(tid("mcp-preset-value-BRAVE_API_KEY")).toHaveAttribute("type", "password");
    await expect(tid("mcp-preset-add")).toBeDisabled();
    await tid("mcp-preset-value-BRAVE_API_KEY").fill(KEY);
    await expect(tid("mcp-preset-preview")).toHaveText(/mcp add --scope user --transport stdio -e BRAVE_API_KEY=•+ brave-search -- npx -y @brave\/brave-search-mcp-server/);
    await expect(panel).not.toContainText(KEY);
    await tid("mcp-preset-add").click();
    await expect(tid("mcp-preset-result")).toHaveAttribute("data-ok", "true");
    await expect(tid("mcp-preset-result")).toContainText("BRAVE_API_KEY=••••••");
    await expect(panel).not.toContainText(KEY);
    expect(mcpAdds(chief)[0].argv).toContain(`BRAVE_API_KEY=${KEY}`);
    await expect(tid("mcp-preset-value-BRAVE_API_KEY"), "the key is not kept in the form").toHaveValue("");

    // A CLI with no `mcp add`: the snippet, and no Add.
    await tid("mcp-preset-agent").selectOption("codex");
    await expect(tid("mcp-preset-snippet")).toContainText("[mcp_servers.brave-search]");
    await expect(tid("mcp-preset-snippet")).toContainText('BRAVE_API_KEY = "<your Brave Search API key>"');
    await expect(tid("mcp-preset-add")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  } finally { await srv.stop(); files.proc.kill(); }
});
