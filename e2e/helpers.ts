import { test as base, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const ROOT_DIR = ROOT;
export const CLI = join(ROOT, "packages/chief/src/cli.ts");
/** Open a section of Settings. `#/settings` is General; the others are `#/settings/<tab>`, and a reload stays there. */
/** The workflow menu in the top bar. An empty name is All workflows. */
export async function chooseWorkflow(page: Page, name: string): Promise<void> {
  await page.getByTestId("wf-picker").click();
  await page.getByTestId(name ? `wf-picker-option-${name}` : "wf-picker-all").click();
}

/** Run on the canvas: it starts at once, or opens the form of what the workflow asks for, already filled in (25.2). */
export async function pressRun(page: Page): Promise<void> {
  await page.getByTestId("btn-run").click();
  const start = page.getByTestId("start-run-start");
  await expect(start.or(page.getByTestId("run-title")).first()).toBeVisible();
  if (await start.count()) await start.click();
}

/** Choose in a model picker (26.6). `agent` null is its "no choice" entry; `model` null is the CLI's own default. */
export async function pickModel(page: Page, testid: string, agent: string | null, model: string | null = null): Promise<void> {
  const button = page.getByTestId(testid);
  await expect(button).toHaveAttribute("data-loaded", "true", { timeout: 20_000 });
  await button.click();
  if (agent && model) await page.getByTestId(`${testid}-search`).fill(model);
  await page.getByTestId(agent ? `${testid}-option-${agent}-${model ?? "default"}` : `${testid}-none`).click();
  await expect(page.getByTestId(`${testid}-list`)).toHaveCount(0);
  await expect(button).toHaveAttribute("data-agent", agent ?? "");
  await expect(button).toHaveAttribute("data-model", model ?? "");
}

export async function showSettings(page: Page, tab: "general" | "appearance" | "agents" | "mcp" | "advanced"): Promise<void> {
  const trigger = page.getByTestId(`settings-tab-${tab}`);
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute("data-state")) !== "active") await trigger.click();
}

/**
 * Select a step's tab on a run's page.
 *
 * The steps of a run are tabs (task 15.93): only the selected step's row is in the DOM, so a case that inspects a step
 * other than the one in view must select it first. Harmless when the tab is already selected, and a no-op on a page that
 * has no step tabs (the run has not started), so a case may call it unconditionally.
 */
export async function showStep(page: Page, nodeId: string): Promise<void> {
  // Wait for the step to be on the page, as a tab or a row, before deciding which: right after a reload neither is
  // there yet, and a count of zero then skipped the tab and left the page on the diagram (E9.45-1 on CI).
  const tab = page.getByTestId(`node-tab-${nodeId}`);
  await expect(tab.or(page.locator(`[data-testid^="node-run-"][data-node-id="${nodeId}"]`)).first()).toBeVisible();
  if (await tab.count()) await tab.click();
}

/**
 * Select a step's tab and leave its row **closed** (task 16.2).
 *
 * The step a finished run opens on has its details open already, because its result is what the page is opened for. A
 * case that reads the closed row's previews, or that opens the row itself, starts from here: a click on a row that is
 * already open would close it.
 */
export async function showStepClosed(page: Page, nodeId: string): Promise<void> {
  await showStep(page, nodeId);
  const row = page.locator(`[data-testid^="node-run-"][data-node-id="${nodeId}"]`).first();
  if ((await row.getAttribute("aria-expanded")) === "true") await row.click();
}

/**
 * Open the Input section of the step details in view (task 16.2): it is folded while the step has a result to read,
 * and open when the input is all there is — so this is a no-op then, and a case may call it either way.
 */
export async function showInput(page: Page): Promise<void> {
  const fold = page.getByTestId("node-input-fold");
  await fold.waitFor({ state: "attached" });
  if (!(await fold.evaluate((el) => (el as HTMLDetailsElement).open))) await page.getByTestId("node-input-toggle").click();
}

export const FAKE_CLAUDE = join(ROOT, "e2e/fixtures/fake-claude.ts");
export const FAKE_CODEX = join(ROOT, "e2e/fixtures/fake-codex.ts");
export const FAKE_GROK = join(ROOT, "e2e/fixtures/fake-grok.ts");
export const FAKE_ANTIGRAVITY = join(ROOT, "e2e/fixtures/fake-antigravity.ts");
export const FAKE_OPENCODE = join(ROOT, "e2e/fixtures/fake-opencode.ts");
export const EXAMPLES = join(ROOT, "examples");

export interface CliResult { code: number; stdout: string; stderr: string; json: <T = any>() => T }

export interface Server {
  url: string;
  port: number;
  proc: ChildProcess;
  /** Call the JSON API. Returns status and parsed body (or text when it is not JSON). */
  api: <T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: T }>;
  stop: () => Promise<void>;
  /** Everything the server printed so far (stdout and stderr). */
  output: () => string;
}

export interface Chief {
  /** Isolated CHIEF_HOME for this test. */
  home: string;
  /** Working directory for this test's workflow files and scripts (inside the user's home, so the sandbox accepts it as cwd). */
  dir: string;
  env: Record<string, string>;
  run: (args: string[], opts?: { env?: Record<string, string>; cwd?: string }) => CliResult;
  /** Start the CLI without waiting for it. */
  start: (args: string[], opts?: { env?: Record<string, string> }) => { proc: ChildProcess; done: Promise<CliResult> };
  /** Write a file under `dir` and return its path. */
  file: (name: string, content: string, mode?: number) => string;
  /** Write a workflow YAML under `dir`, import it, and return the import result. */
  importWorkflow: (yaml: string, extraArgs?: string[]) => CliResult;
  /** Invocations recorded by the fake Claude CLI. */
  calls: () => { cli?: string; argv: string[]; prompt: string; cwd: string; session: string; resume: string | null; turn: number; pid: number; ts: number }[];
  /** How often chief asked the fake Claude CLI for its MCP servers: over the control protocol, by session probe, and by `mcp list`. */
  mcpReads: () => { control: number; probes: number; lists: number };
  /** 21.4: each `claude mcp add` the fake CLI was given, with its argv. */
  mcpAdds: () => { argv: string[]; cwd: string; ts: number }[];
  /** How each fake Claude process ended: ok, sigint or crash. */
  ends: () => { how: string; session: string; pid: number; ts: number }[];
  /** Start `chief serve` on a free port and wait until it answers. */
  serve: (opts?: { env?: Record<string, string> }) => Promise<Server>;
  /** Poll until `fn` returns a truthy value. */
  until: <T>(fn: () => T | Promise<T>, timeoutMs?: number) => Promise<T>;
}

function result(code: number | null, stdout: string, stderr: string): CliResult {
  return { code: code ?? -1, stdout, stderr, json: () => { try { return JSON.parse(stdout); } catch { throw new Error(`not JSON:\n${stdout}\n${stderr}`); } } };
}

export const test = base.extend<{ chief: Chief }>({
  chief: async ({}, use, testInfo) => {
    // The unique part goes last and is never cut off: two runs of one test must not share a directory.
    const title = testInfo.titlePath.slice(1).join("-").replace(/[^a-zA-Z0-9]+/g, "-").slice(0, 70).toLowerCase();
    const slug = `${title}-${testInfo.repeatEachIndex}-${testInfo.retry}-${testInfo.workerIndex}`;
    // chief's home must not sit inside a script's working directory (it is a protected path).
    const base = join(ROOT, "e2e/.tmp", slug);
    rmSync(base, { recursive: true, force: true });
    const dir = join(base, "work");
    mkdirSync(join(base, "home"), { recursive: true });
    mkdirSync(dir, { recursive: true });
    const log = join(base, "fake-claude.log");
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      CHIEF_HOME: join(base, "home"),
      CHIEF_CLAUDE_BIN: FAKE_CLAUDE,
      // Codex, Grok Build, Antigravity and OpenCode are "not installed" unless a test points these at the fakes.
      CHIEF_CODEX_BIN: "/nonexistent/codex",
      CHIEF_GROK_BIN: "/nonexistent/grok",
      CHIEF_ANTIGRAVITY_BIN: "/nonexistent/agy",
      CHIEF_OPENCODE_BIN: "/nonexistent/opencode",
      // A finished run would otherwise get a takeaway: one more agent call per run, which every case that counts calls
      // would have to know about. The takeaway cases switch it back on.
      CHIEF_TAKEAWAYS: "off",
      // Likewise the one-word question a workflow's models are asked before it runs (26.2).
      CHIEF_READY_CHECK: "off",
      // And the explanation a failed run gives by itself (26.7).
      CHIEF_EXPLAIN: "off",
      CODEX_HOME: join(base, "codex-home"),
      GROK_HOME: join(base, "grok-home"),
      FAKE_AGY_MCP: join(base, "agy-mcp.json"),
      OPENCODE_CONFIG: join(base, "opencode.json"),
      FAKE_CLAUDE_LOG: log,
      FAKE_CLAUDE_STATE: join(base, "fake-state"),
      CHIEF_NOTIFY_LOG: join(base, "notify.log"),
      // The MCP list is re-asked until it has settled; tests do not need to wait half a second each time.
      CHIEF_MCP_POLL_MS: "40",
      // Existing tests expect a fresh empty database; E15.127-1 unsets this to test first-run seeding.
      CHIEF_NO_SEED: "1",
    };
    // Node warns on stderr when NO_COLOR and FORCE_COLOR are both set: the harness's own colour
    // settings must not reach the product's output (case E9.9-3 compares chief's stderr exactly).
    delete env.NO_COLOR;
    const procs: ChildProcess[] = [];
    const lines = (): any[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
    const chief: Chief = {
      home: env.CHIEF_HOME, dir, env,
      run: (args, opts = {}) => {
        const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...env, ...opts.env }, cwd: opts.cwd ?? dir, encoding: "utf8", timeout: 120_000 });
        return result(r.status, r.stdout ?? "", r.stderr ?? "");
      },
      start: (args, opts = {}) => {
        const proc = spawn(process.execPath, [CLI, ...args], { env: { ...env, ...opts.env }, cwd: dir });
        procs.push(proc);
        let stdout = "", stderr = "";
        proc.stdout!.on("data", (d) => (stdout += d));
        proc.stderr!.on("data", (d) => (stderr += d));
        const done = new Promise<CliResult>((res) => proc.on("close", (code) => res(result(code, stdout, stderr))));
        return { proc, done };
      },
      file: (name, content, mode) => {
        const p = join(dir, name);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, content, mode ? { mode } : undefined);
        return p;
      },
      importWorkflow: (yaml, extraArgs = []) => {
        const name = yaml.match(/^name:\s*(\S+)/m)?.[1] ?? "wf";
        return chief.run(["workflow", "import", chief.file(`${name}.yaml`, yaml), "--json", ...extraArgs]);
      },
      serve: async (opts = {}) => {
        const { proc } = chief.start(["serve", "--port", "0", "--no-open"], opts);
        let out = "";
        proc.stdout!.on("data", (d) => (out += d));
        proc.stderr!.on("data", (d) => (out += d));
        // Thirty seconds is the allowance for a loaded CI runner to start a server, not a measure of how fast it starts.
        const port = await chief.until(() => Number(out.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1]) || (proc.exitCode !== null ? Promise.reject(new Error("chief serve exited:\n" + out)) : 0), 30_000)
          .catch((e: Error) => { throw e.message.startsWith("chief serve exited") ? e : new Error(`${e.message}: chief serve printed no address. What it printed:\n${out || "(nothing)"}`); });
        const url = `http://127.0.0.1:${port}`;
        return {
          url, port, proc,
          output: () => out,
          api: async (method, path, body, headers = {}) => {
            const res = await fetch(url + path, { method, headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
            const text = await res.text();
            let parsed: any = text;
            try { parsed = JSON.parse(text); } catch { /* text response */ }
            return { status: res.status, body: parsed };
          },
          stop: () => new Promise<void>((res) => { if (proc.exitCode !== null) return res(); proc.once("close", () => res()); proc.kill("SIGTERM"); }),
        };
      },
      calls: () => lines().filter((l) => !l.event),
      ends: () => lines().filter((l) => l.event === "end"),
      mcpAdds: () => lines().filter((l) => l.event === "mcp-add"),
      mcpReads: () => ({ control: lines().filter((l) => l.event === "mcp-control").length, probes: lines().filter((l) => l.event === "mcp-probe").length, lists: lines().filter((l) => l.event === "mcp-list").length }),
      until: async (fn, timeoutMs = 20_000) => {
        const t0 = Date.now();
        for (;;) {
          const v = await fn();
          if (v) return v;
          if (Date.now() - t0 > timeoutMs) throw new Error("until(): timed out");
          await new Promise((r) => setTimeout(r, 100));
        }
      },
    };
    // Tests use the fake CLI's MCP list unless they set their own.
    await use(chief);
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
  },
});

export { expect };

/** Shorthand for a scripted fake-agent directive inside a prompt. */
export const fake = (...turns: object[]) => `<fake>${JSON.stringify({ turns })}</fake>`;

/**
 * The designer's layout choices that open everything (sidebar, blocks column, side panel), stored
 * the way the page stores them. On a window narrower than 1600 px the designer starts compact; the
 * browser cases were written for the open layout, so they begin as a user who opened it all would.
 * The case for the compact layout (E9.59-1) starts without this.
 */
export const ROOMY_LAYOUT_KEYS = ["ui:designer-panel-open", "ui:designer-blocks-open", "ui:designer-sidenav-open"];
/**
 * Opens the designer's side panel if it is closed. It waits for the workflow to load first: the panel may open by
 * itself as it loads, and a toggle pressed before that would close it again. Only a toggle that says the panel is
 * closed is pressed.
 */
export async function openDesignerPanel(page: Page) {
  await expect(page.getByTestId("designer-status")).toBeVisible();
  const closed = page.locator('[data-testid="panel-toggle"][aria-expanded="false"]');
  if (await closed.isVisible()) await closed.click();
}

export async function roomyLayout(srv: Server) {
  await srv.api("PUT", "/api/drafts/" + encodeURIComponent("ui:designer-panel-open"), { value: { compact: true, wide: true }, seq: 1 });
  await srv.api("PUT", "/api/drafts/" + encodeURIComponent("ui:designer-blocks-open"), { value: { compact: true, wide: true }, seq: 1 });
  await srv.api("PUT", "/api/drafts/" + encodeURIComponent("ui:designer-sidenav-open"), { value: true, seq: 1 });
}

/**
 * Go to the Runs page **on its runs list**. The page opens on Runs (since 2026-12-01; before that on Input data), and a
 * case about a run's row, the run panel or the run pager still says which tab it means rather than relying on the default.
 */
export async function gotoRuns(page: import("@playwright/test").Page, url: string) {
  // `url` may be the server's origin with no hash at all, so the hash is built rather than replaced.
  await page.goto(`${url.split("#")[0]}/#/runs?tab=runs`);
}

/**
 * Open the input data set panel on the Runs page, from whichever tab is showing.
 *
 * The page opens on Runs (`#/runs`; Input data is `#/runs?tab=input-data`), and a hash navigation does not reload the
 * document — so a case that comes back with `page.goto` finds the tab it left (15.126). Clicking the tab first is
 * idempotent and says what the case needs.
 */
/**
 * Save the new input data set in the open panel, then start a run from it. A new form has only **Save data set**;
 * **Start run** is on the saved set (15.125), and only once every field has a value in the set (0.4.3).
 */
export async function saveAndStartInputSet(page: Page) {
  await page.getByTestId("input-set-save").click();
  await expect(page.getByTestId("input-set-save")).toHaveCount(0);
  await expect(page.getByTestId("input-set-start")).toBeEnabled();
  await page.getByTestId("input-set-start").click();
}

export async function openInputSetPanel(page: Page) {
  // Wait for the tab rather than ask whether it is there yet: right after a navigation `count()` is 0, the click was
  // skipped, and the case then waited for a button on the hidden tab (18.6).
  await page.getByTestId("runs-tab-input-sets").click();
  await page.getByTestId("new-run-new").click();
}

/** The bot, wherever this page has it (26.7): its own box, or ⌘K where it has none. What was said here before is shown. */
export async function openBot(page: import("@playwright/test").Page) {
  const own = page.locator("main [data-bot-box]");
  // A page that loads its data first draws its box a moment later.
  const expected = /#\/(today|designer|workflows\/.|runs\/\d)/.test(page.url()) || !page.url().includes("#");
  if (expected) await own.waitFor();
  if (await own.count()) {
    await own.focus();
    const unfold = page.getByTestId("assistant-unfold");
    if (await unfold.isVisible().catch(() => false)) await unfold.click();
  } else if (!(await page.getByTestId("assistant-dialog").isVisible())) {
    await page.getByTestId("ask").or(page.getByTestId("ask-bar")).first().waitFor({ state: "attached" });
    await page.keyboard.press("Meta+k");
  }
  await page.getByTestId("assistant-panel").waitFor();
}
