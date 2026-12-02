# Grok Build adapter — headless contract

**Status: not verified against a real CLI.** `grok` is not installed on the machine where this
adapter was written (2026-12-01), so it was written from xAI's published documentation
(`docs.grok.com/build`) and is tested only against a fake CLI (`e2e/fixtures/fake-grok.ts`). The
first step once the CLI is installed is to run the `@real` case E7.2-3 and correct this page.

This adapter took the place of the Cursor adapter (task 15.137). The agent is `grok-build` and the
program is `grok`; `agent: cursor` is refused with a message that names the new one, and
`cursor-agent` is no longer started by Chief.

The adapter is `packages/chief/src/adapters/grok-build.ts`. Select it with `agent: grok-build`.

**Binary name:** `grok`. Install it with `curl -fsSL https://x.ai/cli/install.sh | bash`, or
`npm install -g @xai-official/grok`. If it is somewhere PATH does not reach, run
`chief settings set grok-build.path "$(which grok)"`, or set `CHIEF_GROK_BIN`.

## Signing in

The CLI has to be signed in before any of this works — an installed CLI is not a signed-in one, and
Chief does not and cannot sign it in for you. Once, in a terminal:

```sh
grok login                 # opens the browser
grok login --device-auth   # a code to enter on another device, for a machine with no browser
```

For an unattended machine, use a key instead of a browser session:

```sh
export XAI_API_KEY="xai-…"
```

`grok logout` clears a stored session. When the model list cannot be read because the CLI is not
signed in, Chief shows *"Grok Build is installed but not signed in"* followed by `grok login` in the
step's model picker, and any run with a Grok Build step fails with the CLI's own message.

## Invocation

```sh
grok --output-format streaming-json --no-auto-update --cwd <cwd> \
  [--model <model>] [--resume <session-id>] [--always-approve] -p "<prompt>"
```

- **The prompt is the value of `-p`** (`--single`). Chief passes it as one argv entry without a
  shell, so nothing in it is interpreted, but very large prompts are bounded by the operating
  system's argument limit (about 1 MB on macOS).
- `--no-auto-update` keeps a run from stopping to replace the program it is running.
- `--always-approve` (auto-approve tool executions) is added for every step with full autonomy (the
  setting `agent-permissions`, default; 18.11) and for none with the agent's own rules. A step with its
  tools off (`tools: none`, 18.12) never gets it, so its tool calls are not approved.
- `grok version` is what `chief doctor` reads; `grok models` fills the model dropdown.

## Output stream

The documentation says `streaming-json` is "newline-delimited JSON events" and names the session id
field of the `json` format (`sessionId`). It does **not** document the events. The types below are
from a third-party command reference, and the field names beside them are what the adapter accepts,
several spellings each, because none is confirmed:

| Event `type` | Used for | Fields read |
|---|---|---|
| any | Session id, model | `sessionId` (or `session_id`), `model` |
| `text` | Reply text, appended piece by piece | `text` (or `delta`, `content`) |
| `tool_call` | Logged as a tool call | `name` (or `toolName`, `title`), `input` |
| `usage` | Tokens and cost | `usage.inputTokens`, `usage.outputTokens`, `usage.costUsdTicks` (10¹⁰ ticks to the dollar) |
| `error` | The run failed | `message` |
| `end` | The last event: the reply is complete | `text`, when it carries the whole reply |

Other types (`thought`, `plan`, `tool_call_update`, `available_commands`) are ignored. A run that
ends without an `end` event is an infrastructure failure, as is one with an `error` event.

If the real stream reports tokens and cost as described, Grok Build steps count towards a run's
usage and budget; until that is checked against a real CLI, do not rely on a budget to stop one.

## Resume

`--resume <session-id>` with the follow-up prompt, using the `sessionId` of the first call.

## MCP scoping — weaker than Claude Code, Codex and OpenCode

Grok Build reads servers from `[mcp_servers.<name>]` tables in `~/.grok/config.toml` (`GROK_HOME`
moves the folder) and in `<project>/.grok/config.toml`; Chief reads the same two files for discovery,
and a table with `enabled = false` is shown as disabled. Grok Build also loads servers from other
tools' files (`~/.claude.json`, `.cursor/mcp.json`, `.mcp.json`); Chief does **not** list those, so a
step cannot name one of them in `mcp:`.

The CLI has no documented per-invocation switch to hide a configured server. So for Grok Build, Chief
can only **tell** the node which servers it may use, in a note appended to the prompt. A node can
technically call any server the CLI has. Use Claude Code or Codex for nodes where hard scoping matters.

Chief runs no MCP command for this CLI. `grok mcp add`, `remove`, `list` and `doctor` exist, but the
argument order of `add` is not documented precisely enough to run it on someone's behalf, and there is
no documented command that signs in to a server — so Settings shows the config file for adding one, and
no Log in or Log out beside its servers.

## Not verified

Everything on this page, and in particular:

- the names of the stream's events and every field in them;
- whether a session started by `-p` can be resumed with `--resume` in headless mode;
- whether the stream names the session **before** the reply ends. Chief takes the id from the first event that carries
  one; if the real CLI gives it only at the end, a step paused mid-work starts again on resume instead of continuing
  its chat (the stand-in CLI names it first, which is what case E7.2-2 relies on);
- what a headless run does with a tool call that `--always-approve` did not cover (deny, or wait);
- the behaviour on SIGINT;
- the layout of `grok models` and of `grok version` (`chief doctor` shows the first word with a digit in it);
- the wording of the "not signed in" error that the model picker recognises.
