# Antigravity adapter: print-mode contract

**Status: checked against a real CLI**: `agy` 1.5.11 on macOS (2026-11-19), with the model
`gemini-3.8-flash-low`. The adapter is `packages/chief/src/adapters/antigravity.ts`. Select it with
`agent: antigravity`. The binary is `agy`; set `antigravity.path` if it is not on PATH.

## Invocation

```sh
agy --print= --input-format stream-json --output-format stream-json \
  [--model <model>] [--conversation <id>] [--dangerously-skip-permissions]
```

stdin carries one line: `{"event":"user","message":{"role":"user","content":"<prompt>"}}`.

- **The prompt goes on stdin, never on the command line.** `--print` always takes a value (given a
  separate word, it swallows the next flag, and agy exits 2 with a message), so Chief passes it
  empty (`--print=`). With `--input-format stream-json`, agy reads the prompt from stdin, one turn
  per line, and exits when stdin closes. A line without `"event"` fails with
  `stream input message is missing the "event" field`.
- `--model` takes an id from `agy models`. An unknown model fails at once with exit 1 and an
  `ERROR` result that lists the available models.
- **Built-in tools are agy's own** (18.11). Chief no longer passes `--mode`: agy's own mode applies (Auto
  where it is available, headless). With full autonomy (the setting `agent-permissions`, default) Chief
  adds `--dangerously-skip-permissions` ("auto-approve all tool permission requests without
  prompting"); with the agent's own rules it adds nothing. A step with its tools off (`tools: none`,
  18.12) gets `--mode plan`: it reads and plans, and makes no edits and runs no commands.

## Output stream (observed)

| Event | Used for |
|---|---|
| `{"event":"init","conversation_id":…,"init":{"model":…,"cwd":…,"tools":[…]}}` | Session id, model |
| `{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":…,"state":"ACTIVE"\|"DONE","usage":…}}` | Reply text, built up per `step_index` |
| `{"event":"step_update","step_update":{"step_type":"tool","state":"ACTIVE","tool_name":…,"tool_info":{"parameters":…}}}` | Tool call |
| `… "step_type":"tool","state":"DONE"\|"ERROR","tool_info":{"output":…\|"error":{"message":…}}` | Tool result |
| `{"event":"result","result":{"status":"SUCCESS"\|"ERROR","response":…,"error":…,"usage":…}}` | Final answer, totals |

`result.usage` has `input_tokens`, `output_tokens`, `thinking_tokens` and `cache_read_tokens`
(input does not include the cached part). Chief counts thinking tokens as output. **No cost is
reported**, so USD budgets do not limit Antigravity nodes.

A failure ends with `"status":"ERROR"` and the reason in `result.error`, and agy exits 1.

## Resume

`--conversation <id>` with the `conversation_id` from the first call, and the follow-up prompt on
stdin. Checked: the resumed turn answered from the first turn's context.

## MCP servers

agy keeps its servers in `~/.gemini/config/mcp_config.json` (plus servers that plugins bring).
`agy mcp list` prints them as a table (`NAME TYPE STATUS COMMAND/URL`), and Chief reads that table.
The status is `enabled` or `disabled`. agy reports no connection state outside a session, so an
enabled server is shown as `configured`. agy has no per-folder servers.

**Scoping is by instruction only**, as for Grok Build. agy has no per-invocation switch to hide a
configured server: `--settings` takes `settings.json` keys, and none of them is documented for
this. `agy mcp enable|disable` changes global state, which Chief never touches. So Chief tells the
node in the prompt which servers it may use, or that it may use none.

## Models

`agy models` prints `id<TAB>display name` per line. These fill the model dropdown.

## Plan mode and MCP tools

Checked 2027-01-02: with `--mode plan`, a call to a server's tool is refused ("user denied permission for
mcp(github/pull_request_read)") unless a rule allows it. To check links before a run (26.5) Chief passes
`--settings '{"permissions":{"allow":["mcp(<server>/<tool>)", …]}}'`, which holds for that session only, with
the tools whose name says they read. The names come from `~/.gemini/antigravity-cli/mcp/<server>/*.json`.
agy calls every server through its tool `call_mcp_tool`; the real name is in the input's `ToolName`.

## Not verified

- The behaviour on SIGINT (pause). The fake CLI covers Chief's side.
- Whether `agy mcp list` includes servers that come from plugins.

## Web search without approve-everything (26.10)

Checked 2027-01-02, headless: `search_web` is refused with `permission check failed for custom "tool:search_web": user
denied permission for custom(tool:search_web)`. Neither `custom(tool:search_web)` nor `custom(search_web)` in
`--settings` lets it through, and the permissions page lists no action for it. Chief therefore offers
`--dangerously-skip-permissions` for that one workflow, and says so on the button. `command(*)`, `write_file(*)` and
`mcp(<server>/*)` are documented rules; Chief passes them when they were allowed, but they were not run here.

Several searches refused side by side are each reported as done with nothing in them; only stderr says it, as the process
ends: `a tool required the "custom" permission that headless mode cannot prompt for, so it was auto-denied`. Chief reads that.
