#!/usr/bin/env node
/**
 * Stand-in for the Antigravity CLI (`agy`), with the events agy 1.5.11 prints:
 * `--version`, `models`, `mcp list`, and `--print= --input-format stream-json --output-format stream-json`
 * with the prompt as a `{"event":"user","message":…}` line on stdin and `--conversation <id>` to resume.
 * Its MCP servers are read from the file in FAKE_AGY_MCP (same format as `~/.gemini/config/mcp_config.json`).
 */
import { existsSync, readFileSync } from "node:fs";
import { scripted } from "./fake-agent-core.ts";
import { exitAfterFlush, readStdin } from "./node-compat.ts";

const argv = process.argv.slice(2);
const emit = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

if (argv.includes("--version")) { console.log("1.5.11"); await exitAfterFlush(0); }
if (argv[0] === "models") { console.log("gemini-3.8-flash-low\tGemini 3.8 Flash (Low)\ngemini-4-neon-high\tGemini 4 Neon (High)"); await exitAfterFlush(0); }
if (argv[0] === "mcp" && argv[1] === "list") {
  const file = process.env.FAKE_AGY_MCP;
  const defs: Record<string, any> = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).mcpServers ?? {} : {};
  if (!Object.keys(defs).length) { console.log("No MCP servers configured."); await exitAfterFlush(0); }
  console.log("NAME     TYPE   STATUS    COMMAND/URL");
  for (const [name, d] of Object.entries(defs)) {
    const url = d.url ?? d.serverUrl;
    console.log(`${name}  ${url ? "http" : "stdio"}  ${d.disabled ? "disabled" : "enabled"}  ${url ?? [d.command, ...(d.args ?? [])].join(" ")}`);
  }
  await exitAfterFlush(0);
}
if (!argv.includes("--print=") || flag("--input-format") !== "stream-json" || flag("--output-format") !== "stream-json") {
  console.error("fake-agy: only --print= --input-format stream-json --output-format stream-json is supported"); await exitAfterFlush(64);
}

const first = (await readStdin()).split("\n").find((l) => l.trim());
const msg = first ? JSON.parse(first) : null;
if (msg?.event !== "user" || !msg.message) { emit({ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: 'stream input message is missing the "event" field' } }); await exitAfterFlush(1); }
const prompt = String(msg.message.content);
const model = flag("--model") ?? "gemini-fake";
const s = scripted("antigravity", argv, prompt, flag("--conversation"));
const id = s.sessionId;
const usage = { input_tokens: s.turn.tokens?.in ?? 100, output_tokens: s.turn.tokens?.out ?? 20, thinking_tokens: 5, cache_read_tokens: 40, total_tokens: 0 };

emit({ event: "init", conversation_id: id, init: { model, cwd: process.cwd(), tools: ["read_file", "run_command"] } });
emit({ event: "step_update", step_update: { conversation_id: id, step_index: 0, state: "DONE", step_type: "user_input" } });
if (s.crash) { console.error("fake-agy: simulated crash"); s.logEnd("crash"); await exitAfterFlush(1); }
if (await s.sleep()) { s.logEnd("sigint"); await exitAfterFlush(130); }
// `server_tool`: a call to a server's tool, which agy makes through one tool of its own.
if (s.turn.server_tool) {
  const tool = { name: "call_mcp_tool", parameters: { ServerName: "github", ToolName: s.turn.server_tool, Arguments: {} } };
  emit({ event: "step_update", step_update: { conversation_id: id, step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: tool } });
  emit({ event: "step_update", step_update: { conversation_id: id, step_index: 1, state: "DONE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { ...tool, output: "x" } } });
}
// `refused`: a tool nobody allowed, refused as agy does in print mode unless it was started to approve everything.
if (s.turn.refused && !argv.includes("--dangerously-skip-permissions")) {
  const info = { name: s.turn.refused, parameters: { query: "x" } };
  emit({ event: "step_update", step_update: { conversation_id: id, step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: s.turn.refused, tool_info: info } });
  emit({ event: "step_update", step_update: { conversation_id: id, step_index: 1, state: "ERROR", step_type: "tool", tool_name: s.turn.refused, tool_info: { ...info, error: { type: "TOOL_ERROR", message: `permission check failed for custom "tool:${s.turn.refused}": user denied permission for custom(tool:${s.turn.refused})` } } } });
  // The real one goes on for a while, trying other ways.
  if (s.turn.then_ms) { const until = Date.now() + s.turn.then_ms; while (Date.now() < until) await new Promise((r) => setTimeout(r, 50)); }
  emit({ event: "result", result: { conversation_id: id, status: "SUCCESS", response: "", num_turns: 1, usage } });
  s.logEnd("refused"); await exitAfterFlush(0);
}
// `refused_quietly`: several at once, as on 2027-01-02: every call is reported as done and empty, and only stderr says it was refused.
if (s.turn.refused_quietly && !argv.includes("--dangerously-skip-permissions")) {
  for (const step_index of [1, 2]) for (const state of ["ACTIVE", "DONE"]) emit({ event: "step_update", step_update: { conversation_id: id, step_index, state, step_type: "tool", tool_name: s.turn.refused_quietly, tool_info: { name: s.turn.refused_quietly, parameters: { query: "x" } } } });
  emit({ event: "result", result: { conversation_id: id, status: "SUCCESS", response: "", num_turns: 1, usage } });
  console.error('agy: no output produced — a tool required the "custom" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. custom(<target>)).');
  s.logEnd("refused"); await exitAfterFlush(0);
}
if (s.turn.error) {
  emit({ event: "result", result: { conversation_id: id, status: "ERROR", response: "", error: s.turn.error_text ?? "simulated agent error" } });
  s.logEnd("error"); await exitAfterFlush(1);
}
emit({ event: "step_update", step_update: { conversation_id: id, step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "x" } } } });
emit({ event: "step_update", step_update: { conversation_id: id, step_index: 1, state: "DONE", step_type: "tool", tool_name: "read_file", tool_info: { name: "read_file", output: "x" } } });
const text = s.text();
emit({ event: "step_update", step_update: { conversation_id: id, step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: text } });
emit({ event: "step_update", step_update: { conversation_id: id, step_index: 2, state: "DONE", step_type: "agent_response", text_delta: "\n", usage } });
emit({ event: "result", result: { conversation_id: id, status: "SUCCESS", response: text + "\n", num_turns: 1, usage } });
s.logEnd("ok");
