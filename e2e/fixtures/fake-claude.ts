#!/usr/bin/env node
/**
 * Stand-in for the Claude Code CLI (headless contract: docs/adapters/claude-code.md).
 *
 * Behaviour is scripted from the prompt: `<fake>{"turns":[{...},{...}]}</fake>`.
 * One entry per turn of the session. Turn fields:
 *   output        object   JSON to finish with (side_effects defaults to [])
 *   needs_input   {question, proposed}
 *   text          string   raw reply instead of a JSON block
 *   sleep_ms      number   wait before replying (SIGINT during the wait ends the turn)
 *   crash_times   number   exit 1 without a result for the first N sessions started with this prompt
 *   error         true | string  finish with an error result (a string is its message)
 *   cost          number   total_cost_usd for the turn (default 0.01)
 *   tokens        {in, out}
 *   write_file    {path, content}  simulate a tool writing a file
 *   tools         [{name, input, result, is_error}]  tool calls made before the reply
 *   denials       [tool name, …]  reported as the result's `permission_denials`, as Claude Code does
 *   by_start      [turn, turn, …]  the turn to play for the 1st, 2nd, … session started with this
 *                 prompt (the last one repeats): a step that fails once and works when retried
 *   by_attempt    [turn, turn, …]  as by_start, counted per directive rather than per prompt: for a retry
 *                 whose prompt gains text (what a person changed), so is a new prompt
 * FAKE_CLAUDE_REFUSES=opus,default: these models are refused, whatever the prompt, as a plan without them does.
 * Without a directive the reply is {"ok": true, "side_effects": []}, unless FAKE_CLAUDE_RULES
 * points to a JSON file of [{ match, turns }] rules matched against the first prompt.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { exitAfterFlush, readStdin, sleep } from "./node-compat.ts";

const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const emit = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");

if (argv.includes("--version")) { console.log(`${process.env.FAKE_CLAUDE_VERSION ?? "2.1.311"} (Claude Code)`); await exitAfterFlush(0); }

// The servers this "Claude Code" has. FAKE_CLAUDE_MCP_LIST=<file> replaces them (same text format as `claude mcp list`).
const mcpListText = process.env.FAKE_CLAUDE_MCP_LIST ? readFileSync(process.env.FAKE_CLAUDE_MCP_LIST, "utf8") : [
  "Checking MCP server health…", "",
  "claude.ai Slack: https://mcp.slack.com/mcp - ✔ Connected",
  "claude.ai GitHub Custom: https://api.githubcopilot.com/mcp - ✔ Connected",
  "claude.ai Atlassian: https://mcp.atlassian.com/v1/mcp - ✔ Connected",
  "claude.ai Google Drive: https://drivemcp.googleapis.com/mcp/v1 - ✔ Connected",
  "claude.ai Notion: https://mcp.notion.com/mcp - ! Needs authentication",
].join("\n") + (() => {
  // Project-scoped servers: fake-mcp-list.txt in the cwd, same format.
  try { return "\n" + readFileSync(join(process.cwd(), "fake-mcp-list.txt"), "utf8").trim(); } catch { return ""; }
})();

if (argv[0] === "mcp" && argv[1] === "list") {
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ event: "mcp-list", ts: Date.now() }) + "\n");
  console.log(mcpListText);
  await exitAfterFlush(0);
}

// `claude mcp add` (21.4): logs its argv, adds the server to this folder's list (by name and command only), and echoes
// its arguments, values included, so a test can check that Chief masks what the CLI prints.
if (argv[0] === "mcp" && argv[1] === "add") {
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ event: "mcp-add", argv, cwd: process.cwd(), ts: Date.now() }) + "\n");
  const rest = argv.slice(2);
  const takesValue = new Set(["-e", "--env", "-H", "--header", "--transport", "-t", "--scope", "-s"]);
  let name = "";
  for (let i = 0; i < rest.length && !name; i++) { if (takesValue.has(rest[i])) i++; else if (!rest[i].startsWith("-")) name = rest[i]; }
  const dash = rest.indexOf("--");
  const target = dash >= 0 ? rest.slice(dash + 1).join(" ") : rest[rest.indexOf(name) + 1] ?? "";
  appendFileSync(join(process.cwd(), "fake-mcp-list.txt"), `\n${name}: ${target} - ✔ Connected`);
  console.log(`Added MCP server ${name} with ${rest.join(" ")} to local config`);
  await exitAfterFlush(0);
}

// SDK control protocol (`initialize` → models, `mcp_status` → servers); never runs a turn.
// FAKE_CLAUDE_MCP_SLOW=1: empty, then pending, answers first. FAKE_CLAUDE_NO_INIT_MCP=1: no mcp_status.
if (argv.includes("--input-format")) {
  const log = (event: string) => { if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ event, ts: Date.now() }) + "\n"); };
  const fileDefs: Record<string, any> = (() => { try { return JSON.parse(readFileSync(join(process.cwd(), ".mcp.json"), "utf8")).mcpServers ?? {}; } catch { return {}; } })();
  const servers = [...mcpListText.matchAll(/^(.+?): .+ - (✔|!|✘)/gm)].map((m) => ({
    name: m[1], status: m[2] === "✔" ? "connected" : m[2] === "!" ? "needs-auth" : "failed",
    scope: m[1].startsWith("claude.ai ") ? "claudeai" : "project", config: m[1].startsWith("claude.ai ") ? { type: "claudeai-proxy" } : fileDefs[m[1]],
  }));
  let polls = 0;
  let buf = "";
  const answer = (req: any) => {
    const ok = (response: object) => emit({ type: "control_response", response: { subtype: "success", request_id: req.request_id, response } });
    if (req.request?.subtype === "initialize") {
      log("models");
      ok({ models: [
        { value: "default", resolvedModel: "claude-fable-5-1", displayName: "Default (recommended)", description: "Fable 5.1" },
        { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", description: "For complex work" },
        { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5", description: "Most efficient" },
        { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5", description: "Fastest" },
      ] });
    } else if (req.request?.subtype === "mcp_status" && !process.env.FAKE_CLAUDE_NO_INIT_MCP) {
      if (++polls === 1) log("mcp-control");
      const slow = !!process.env.FAKE_CLAUDE_MCP_SLOW;
      if (slow && polls <= 2) ok({ mcpServers: [] });
      else if (slow && polls <= 4) ok({ mcpServers: servers.map((s) => ({ ...s, status: s.status === "connected" ? "pending" : s.status })) });
      else ok({ mcpServers: servers });
    } else {
      emit({ type: "control_response", response: { subtype: "error", request_id: req.request_id, error: `Unsupported control request subtype: ${req.request?.subtype}` } });
    }
  };
  setTimeout(() => { void exitAfterFlush(0); }, 15_000); // chief ends the process once it has its answer
  for await (const chunk of process.stdin) {
    buf += new TextDecoder().decode(chunk as Buffer);
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) answer(JSON.parse(line)); }
  }
  await exitAfterFlush(0);
}

if (!argv.includes("-p")) { console.error("fake-claude: only -p, --version and `mcp list` are supported"); await exitAfterFlush(64); }

const stdinText = await readStdin();

// MCP probe: chief reads servers from the init line, then kills the session.
if (stdinText.startsWith("chief-mcp-probe")) {
  const servers = [...mcpListText.matchAll(/^(.+?): .+ - (✔|!|✘)/gm)].map((m) => ({ name: m[1], status: m[2] === "✔" ? "connected" : m[2] === "!" ? "needs-auth" : "failed", source: "fake" }));
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ event: "mcp-probe", ts: Date.now() }) + "\n");
  emit({ type: "system", subtype: "init", session_id: randomUUID(), model: "claude-fake-1", tools: [], ...(process.env.FAKE_CLAUDE_NO_INIT_MCP ? {} : { mcp_servers: servers }) });
  await sleep(process.env.FAKE_CLAUDE_NO_INIT_MCP ? 50 : 5000); // killed by chief as soon as it has the list
  await exitAfterFlush(0);
}

const stateDir = process.env.FAKE_CLAUDE_STATE ?? "/tmp/fake-claude-state";
mkdirSync(stateDir, { recursive: true });
const prompt = stdinText;
const resume = flag("--resume");
const model = flag("--model") ?? "claude-fake-1";

let session: { id: string; first_prompt: string; turn: number };
if (resume) {
  const f = join(stateDir, `${resume}.json`);
  if (!existsSync(f)) { emit({ type: "result", subtype: "error_during_execution", is_error: true, result: `No conversation found with session ID: ${resume}`, session_id: resume, total_cost_usd: 0 }); await exitAfterFlush(1); }
  session = JSON.parse(readFileSync(f, "utf8"));
} else {
  session = { id: randomUUID(), first_prompt: prompt, turn: 0 };
}
const save = () => writeFileSync(join(stateDir, `${session.id}.json`), JSON.stringify(session));

// Session starts with this first prompt (for crash_times and by_start).
const promptKey = join(stateDir, `prompt-${createHash("sha1").update(session.first_prompt).digest("hex")}.count`);
let starts = existsSync(promptKey) ? Number(readFileSync(promptKey, "utf8")) : 0;
if (!resume) { starts++; writeFileSync(promptKey, String(starts)); }

if (process.env.FAKE_CLAUDE_LOG) {
  appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ argv, prompt, cwd: process.cwd(), session: session.id, resume: resume ?? null, turn: session.turn, pid: process.pid, ts: Date.now() }) + "\n");
}
const logEnd = (how: string) => { if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ event: "end", how, session: session.id, pid: process.pid, ts: Date.now() }) + "\n"); };

const m = session.first_prompt.match(/<fake>([\s\S]*?)<\/fake>/);
let script: any = {};
if (m) { try { script = JSON.parse(m[1]); } catch (e) { console.error("fake-claude: bad <fake> directive: " + e); await exitAfterFlush(65); } }
// `"over_directive": true` rules win over a directive: a prompt quoting a run's record contains other prompts' directives.
let ruled = false;
if (process.env.FAKE_CLAUDE_RULES) {
  const rule = (JSON.parse(readFileSync(process.env.FAKE_CLAUDE_RULES, "utf8")) as any[]).find((r) => (!m || r.over_directive) && session.first_prompt.includes(r.match));
  if (rule) { script = rule; ruled = true; }
}
const turns: any[] = script.turns ?? (m || ruled ? [script] : []);
const scripted = turns[session.turn] ?? {};
const directiveKey = join(stateDir, `directive-${createHash("sha1").update(m?.[1] ?? "").digest("hex")}.count`);
let attempts = existsSync(directiveKey) ? Number(readFileSync(directiveKey, "utf8")) : 0;
if (!resume && m) { attempts++; writeFileSync(directiveKey, String(attempts)); }
const turn = Array.isArray(scripted.by_start) ? scripted.by_start[Math.min(starts, scripted.by_start.length) - 1] ?? {}
  : Array.isArray(scripted.by_attempt) ? scripted.by_attempt[Math.min(attempts, scripted.by_attempt.length) - 1] ?? {} : scripted;
session.turn++;
save();

// As Claude Code does: the mode it was started in, and its tools (FAKE_CLAUDE_TOOLS, comma-separated, to say others).
const permissionMode = argv.includes("--dangerously-skip-permissions") ? "bypassPermissions" : flag("--permission-mode") ?? "default";
emit({ type: "system", subtype: "init", session_id: session.id, model, tools: process.env.FAKE_CLAUDE_TOOLS ? process.env.FAKE_CLAUDE_TOOLS.split(",") : ["ToolSearch"], mcp_servers: [], permissionMode });

const usage = () => ({ input_tokens: turn.tokens?.in ?? 100, output_tokens: turn.tokens?.out ?? 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
const result = (extra: object) => emit({ type: "result", session_id: session.id, usage: usage(), modelUsage: { [model]: {} }, permission_denials: (turn.denials ?? []).map((name: string, i: number) => ({ tool_name: name, tool_use_id: `toolu_denied_${i}`, tool_input: {} })), num_turns: 1, ...extra });

if (process.env.FAKE_CLAUDE_REFUSES?.split(",").includes(flag("--model") ?? "default")) { result({ subtype: "error_during_execution", is_error: true, result: `You have reached your usage limit for ${flag("--model") ?? "the default model"}.`, total_cost_usd: 0 }); logEnd("refused"); await exitAfterFlush(0); }

if (turn.crash_times && starts <= turn.crash_times) { console.error("fake-claude: simulated crash"); logEnd("crash"); await exitAfterFlush(1); }

if (turn.sleep_ms) {
  let interrupted = false;
  process.on("SIGINT", () => { interrupted = true; });
  const until = Date.now() + turn.sleep_ms;
  while (Date.now() < until && !interrupted) await sleep(25);
  if (interrupted) { result({ subtype: "error_during_execution", is_error: true, total_cost_usd: 0.001 }); logEnd("sigint"); await exitAfterFlush(0); }
}

if (turn.write_file) writeFileSync(turn.write_file.path, turn.write_file.content ?? "");

// Tool calls are emitted even when the turn then errors.
for (const [i, t] of (turn.tools ?? []).entries()) {
  emit({ type: "assistant", message: { role: "assistant", model, content: [{ type: "tool_use", id: `toolu_${i}`, name: t.name, input: t.input ?? {} }] }, session_id: session.id });
  emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${i}`, content: t.result ?? "", is_error: !!t.is_error }] }, session_id: session.id });
}

if (turn.error) { result({ subtype: "error_during_execution", is_error: true, result: typeof turn.error === "string" ? turn.error : "simulated agent error", total_cost_usd: turn.cost ?? 0.01 }); await exitAfterFlush(0); }

let text: string;
if (turn.text !== undefined) text = turn.text;
else {
  const body = turn.needs_input
    ? { status: "needs_input", question: turn.needs_input.question, proposed: turn.needs_input.proposed ?? null, side_effects: turn.needs_input.side_effects ?? [] }
    : { side_effects: [], ...(turn.output ?? { ok: true }) };
  text = "Done.\n\n```json\n" + JSON.stringify(body, null, 2) + "\n```";
}
emit({ type: "assistant", message: { role: "assistant", model, content: [{ type: "text", text }] }, session_id: session.id });
result({ subtype: "success", is_error: false, result: text, total_cost_usd: turn.cost ?? 0.01 });
logEnd("ok");
