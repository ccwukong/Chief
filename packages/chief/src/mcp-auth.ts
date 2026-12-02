/**
 * MCP sign-in through the CLI's own login command: the child is held open, its output parsed for the auth URL,
 * and the pasted redirect written to its stdin. Security: chief never stores, logs or forwards the code or token.
 */
import type { AgentAdapter } from "./adapters/types.ts";
import { runProcess } from "./util/proc.ts";

export type AuthStatus = "starting" | "waiting_url" | "waiting_redirect" | "done" | "failed" | "cancelled";

export interface AuthFlow {
  id: string;
  adapter: string;
  name: string;
  action: "login" | "logout";
  mode: "url" | "browser";
  status: AuthStatus;
  /** The command being run, shown before a sign-in touches credentials. */
  command: string;
  /** The authorization URL the CLI printed. Never a credential. */
  url: string | null;
  /** Trimmed CLI output; no secrets. */
  output: string;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

interface Live extends AuthFlow {
  write: ((text: string) => void) | null;
  cancel: () => void;
}

/** An abandoned flow is dropped (and its child stopped) after this. */
const MAX_MS = 10 * 60_000;
const KEEP_MS = 10 * 60_000;

const flows = new Map<string, Live>();
let seq = 0;

const prune = () => {
  const now = Date.now();
  for (const [id, f] of flows) {
    const ended = f.finishedAt ?? f.startedAt;
    const tooOld = now - ended > (f.finishedAt ? KEEP_MS : MAX_MS);
    if (tooOld) { if (!f.finishedAt) f.cancel(); flows.delete(id); }
  }
};

const view = (f: Live): AuthFlow => ({
  id: f.id, adapter: f.adapter, name: f.name, action: f.action, mode: f.mode, status: f.status, command: f.command,
  url: f.url, output: f.output.slice(-4000), error: f.error, startedAt: f.startedAt, finishedAt: f.finishedAt,
});

const URL_RE = /https?:\/\/[^\s"'<>]+/;

/**
 * `url` mode: the CLI prints the URL and reads the redirect from stdin. `browser` mode: the CLI opens the browser.
 * The exit code is not the answer (these CLIs exit 0 on "No MCP server named …"); `verify` re-reads the CLI's list.
 */
export function beginMcpAuth(
  adapter: AgentAdapter,
  opts: { action: "login" | "logout"; name: string; cwd: string; verify?: () => Promise<boolean> },
): AuthFlow {
  prune();
  if (!adapter.mcpAuth) throw new Error(`${adapter.name} has no command for sign-in`);
  const plan = adapter.mcpAuth(opts);
  if (!plan) throw new Error(`${adapter.name} has no command for ${opts.action === "login" ? "signing in" : "signing out"}`);
  const id = `${adapter.name}-${++seq}`;
  let askedToStop = false;
  const live: Live = {
    id, adapter: adapter.name, name: opts.name, action: opts.action, mode: plan.mode, command: plan.command,
    status: "starting", url: null, output: "", error: null, startedAt: Date.now(), finishedAt: null,
    write: null, cancel: () => { askedToStop = true; },
  };
  flows.set(id, live);

  // Not awaited: the page polls rather than holding a request open through an OAuth screen.
  void runProcess({
    argv: plan.argv,
    cwd: opts.cwd,
    timeoutMs: MAX_MS,
    env: process.env as Record<string, string>,
    shouldStop: () => (askedToStop ? "cancel" : null),
    stdinOpen: plan.mode === "url" ? (write) => { live.write = write; live.status = "waiting_redirect"; } : undefined,
    onStdoutLine: (line) => {
      live.output += `${line}\n`;
      if (!live.url) {
        const m = URL_RE.exec(line);
        if (m && /authorize|oauth|consent|login|auth/i.test(m[0])) { live.url = m[0]; live.status = "waiting_redirect"; }
        else if (m) live.url = live.url ?? m[0];
      }
    },
  }).then(async (r) => {
    live.finishedAt = Date.now();
    live.write = null;
    if (r.stopped === "cancel") { live.status = "cancelled"; return; }
    if (r.timedOut) { live.status = "failed"; live.error = "the sign-in was not finished within ten minutes"; return; }
    if (r.spawnError) { live.status = "failed"; live.error = r.spawnError; return; }
    const said = `${r.stdout}\n${r.stderr}`.trim();
    // Refusals arrive with exit code 0, so the output is checked too.
    const refused = /no mcp server named|not found|unknown server|is not configured/i.test(said);
    if (r.code !== 0 || refused) {
      live.status = "failed";
      live.error = (said || `exit code ${r.code}`).slice(0, 600);
      return;
    }
    let changed = true;
    if (opts.verify) {
      try { changed = await opts.verify(); } catch { changed = false; }
    }
    live.finishedAt = Date.now();
    if (!changed) {
      live.status = "failed";
      live.error = "the CLI finished but nothing changed: its list still reports the same status" + (said ? ` (it said: ${said.slice(0, 300)})` : "");
      return;
    }
    live.status = "done";
  }).catch((e: any) => {
    live.finishedAt = Date.now(); live.status = "failed"; live.error = e?.message ?? String(e);
  });

  return view(live);
}

/** The argv a sign-in would run, without starting it. */
export function planMcpAuth(adapter: AgentAdapter, opts: { action: "login" | "logout"; name: string; cwd: string }) {
  if (!adapter.mcpAuth) throw new Error(`${adapter.name} has no command for signing in`);
  const plan = adapter.mcpAuth(opts);
  if (!plan) throw new Error(`${adapter.name} has no command for ${opts.action === "login" ? "signing in" : "signing out"}`);
  return { command: plan.command, mode: plan.mode, note: plan.note ?? null };
}

/** Hand the pasted redirect back to the waiting CLI. The code is written to the pipe and nowhere else. */
export function answerMcpAuth(id: string, redirect: string): AuthFlow {
  const f = flows.get(id);
  if (!f) throw new Error("that sign-in is no longer waiting");
  if (!f.write) throw new Error("that sign-in is not waiting for a redirect");
  const text = redirect.trim();
  if (!text) throw new Error("paste the URL the browser landed on");
  f.output += "(redirect pasted)\n"; // the value itself is never echoed, logged or stored
  f.write(`${text}\n`);
  return view(f);
}

export function cancelMcpAuth(id: string): AuthFlow {
  const f = flows.get(id);
  if (!f) throw new Error("that sign-in is no longer running");
  f.cancel();
  if (!f.finishedAt) { f.status = "cancelled"; f.finishedAt = Date.now(); }
  return view(f);
}

export function mcpAuthState(id: string): AuthFlow | null {
  prune();
  const f = flows.get(id);
  return f ? view(f) : null;
}

export function mcpAuthList(): AuthFlow[] {
  prune();
  return [...flows.values()].map(view).sort((a, b) => b.startedAt - a.startedAt);
}
