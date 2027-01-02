# Writing workflows

A workflow is a YAML (or JSON) file with a name, a list of nodes and the edges between them.
Import it with `chief workflow import <file>`, check it with `chief workflow validate <file>`, run
it with `chief run <name>`. The web designer (`chief serve`) edits the same format.

All keys are kebab-case. Node ids and workflow names are lower-case kebab-case.

## A first workflow

```yaml
name: hello-review
inputs: { repo: my-org/my-repo }
nodes:
  - id: find
    type: agent
    mcp: [github]
    prompt: |
      Read only. List the open pull requests in {{inputs.repo}} that request my review.
    output-schema: { prs: [{ title: string, url: string }] }

  - id: pick
    type: gate
    kind: select
    from: "{{nodes.find.output.prs}}"

  - id: review
    type: for-each
    over: "{{nodes.pick.output.selected}}"
    node:
      type: agent
      mcp: [github]
      prompt: |
        Review this pull request: {{item}}
        Do not post the review. Ask me first, with the full review text as the proposal.

edges: [find -> pick, pick -> review]
```

## Starting from an existing workflow

To make a variation of a workflow, clone it instead of building it again: **Clone** in the
designer, or `chief workflow clone <name> [<new-name>]`. The copy is a workflow of its own, at
version 1, with the same steps, layout, arrows, inputs, budget and agent. Rename it by typing a
name in the Workflow section of the designer's side panel, then change what differs.

- Not copied: the original's runs, schedules and script approvals. A script that widens the sandbox
  must be approved again for the copy.
- The working directory: a workflow in its default folder gives the copy its own default folder
  (`~/.chief/workspace/<new-name>`). A workflow whose folder you chose keeps that folder, because its
  scripts and any MCP servers set up for that folder are there. Change it in the designer if the
  copy should work elsewhere.
- MCP servers set up in Claude Code for the original's folder only are not available in a new
  folder; see "MCP servers" in the README.

**From a Claude Code session.** Work you did once by hand in Claude Code can become a workflow:

```sh
chief workflow from-session ~/.claude/projects/<folder>/<session-id>.jsonl            # print the proposal
chief workflow from-session ~/.claude/projects/<folder>/<session-id>.jsonl --import   # and import it
```

Chief condenses the session to what the work was (your requests in order, the tools and MCP servers
used, the commands run, by their first words only, the files changed, and how it ended) and Chief bot
proposes a workflow, with inputs for what changes from one time to the next. Tool output and the
arguments of commands are not sent: they are where tokens and keys turn up. The proposal is checked like
any other; `--import` never replaces a workflow of the same name. It is a conversation of its own in
Chief bot, where you can keep refining it.

## Workflow fields

| Field | Meaning |
|---|---|
| `name` | Required. Unique name of the workflow |
| `description` | Free text |
| `agent` | The agent CLI of the steps that name none: `claude-code`, `codex`, `grok-build`, `antigravity`, `opencode`. Without it, the model in Settings › General is used |
| `model` | The model of the steps that name none, as `agent`'s CLI calls it; needs `agent` beside it. Both are what **Runs with** on the workflow's page sets |
| `budget` | `{ warn-usd, max-usd }`. At `max-usd` the run stops and asks whether to continue |
| `inputs` | Default values for the run inputs (see below). A run gives its own with `chief run <name> --input key=value` (`a.b=value` for a nested one), `--inputs-json`, or an input data set on the Runs page |
| `input-fields` | Optional list of declared input fields (`path`, `label`, `type`, `required`, `description`, `options`) so the Runs, Schedules and Design views can ask for inputs as a labelled form alongside JSON |
| `nodes` | The nodes, see below |
| `repo` | `{ path, branch, base, keep }`: the git repository this workflow changes. Every run works in its own copy of it (see "Working on a repository") |
| `keep-runs` | Keep only this many finished runs of the workflow (see "Many runs at once") |
| `takeaway` | `false`: with `learn: true`, no takeaway is written when a run completes |
| `learn` | `true`: its agent steps are also told what its last three completed runs taught (see "What a workflow remembers") |
| `trigger` | `{ command, every, sandbox }`: start a run for each new item a command lists (see "Starting when something new appears") |
| `max-concurrent` | At most this many of its runs open at once; a run waiting at a gate keeps its place (see "Many runs at once") |
| `edges` | `a -> b` means b runs after a completed. The graph must not contain a cycle; to repeat steps, use a `loop` |

A node runs when all nodes it depends on have completed. Nodes without edges between them have no
defined order.

## Run inputs

A workflow is reused for different cases by reading what differs from its inputs. The inputs are
one JSON object for the whole workflow, with one section per block, named by the block's id. A
block's prompt reads its values as `{{inputs.<block id>.<name>}}`:

```yaml
name: review
inputs:
  planner: { prlink: "" }
  runner: { mode: dry }
nodes:
  - id: planner
    type: agent
    prompt: Plan the review of pull request {{inputs.planner.prlink}}.
  - id: runner
    type: agent
    prompt: Carry out the plan in {{inputs.runner.mode}} mode.
edges: [planner -> runner]
```

The designer's Workflow tab edits these as a structured **input field list** (with a JSON view of the
defaults beside it): change the values there, then press **Run**, which starts at once with them. From
the Runs page, you can prepare reusable **input data sets** using a **Form | JSON** switch in a
resizable right side-panel and start runs from them: a new set starts empty, is stored when you press
**Save data set**, and can start a run once every field has a value in the set (a workflow default does
not count); from the command line a run can also give its own
values, `{"planner": {"prlink": "https://github.com/my-org/app/pull/42"}}`, which are laid over the
workflow's level by level, so `runner.mode` keeps `dry` here.
The inputs belong to the run, not to one block: any block may read any section. Sections per
block are a convention, not a rule; `{{inputs.name}}` at the top level works too. An input a
prompt uses that has no value at all is refused before anything starts. From the command line:
`chief run review --input planner.prlink=https://…`.

A block's output is defined the same optional way, per block: its **Output schema** says which
fields its result has, and later blocks read them as `{{nodes.<block id>.output.<name>}}`.

### Describing the inputs, so a screen can ask for them

An input named by a path is enough for a prompt, but not enough to ask a person for it. `input-fields`
gives each input the words it is asked with, its type, and whether a value must be given:

```yaml
name: review
inputs: { runner: { mode: dry } }
input-fields:
  - { path: planner.prlink, label: Pull request link, type: text, required: true,
      description: The pull request to review }
  - { path: runner.mode, label: Mode, type: choose-one,
      options: [{ label: Dry run, value: dry }, { label: Real run, value: real }] }
nodes:
  - id: planner
    type: agent
    prompt: Plan the review of {{inputs.planner.prlink}}.
edges: []
```

`type` is `text`, `long-text`, `number`, `choose-one`, `choose-many` or `yes-no`; `choose-one` and
`choose-many` need `options`, each with a `label` and the `value` the step receives. There is no
`default` here on purpose: the default is the value in `inputs` (`runner.mode` above is `dry`), so a
required field cannot also have one — that is refused when the workflow is saved, as is an unknown
`type`, a path that is not a dotted name, an option with no `value`, and a text field whose default is
an object or a list (such a value is edited as JSON; leave the field undeclared).

Declaring is optional and additive. An input whose prompt is read but which nobody declared is asked
for by its path, typed from its default, so existing workflows keep working and a run may still carry
any field it likes. A run or a schedule that leaves a **required** field empty is refused before
anything starts, naming the label and the path.

A flat name (`prlink`, one segment) is the easiest to ask for in a form, and is what the designer
offers first; a section per block is a convention, not a requirement.

### Links are opened before the run starts

Start opens each link typed into the form once, with the CLI, model and servers of the step that reads it. If
a connected server answers that the item is not there, or that your login may not see it, the field says so and
nothing starts: correct it, or press **Start anyway**. Anything less certain never stops a run. It is one short
agent call (measured: about 10 s with Claude Code, 20 to 25 s with Antigravity), which may only read;
**Start without checking** skips it, and a link that opened is not asked about again for a day. It covers values
that are a link and nothing else, in the form and on a card from Chief, and not runs started by a
schedule, a trigger, a saved data set or the command line. `CHIEF_READY_CHECK=off` turns it off.

## Templates

`{{…}}` inserts a value. It is a lookup only: there are no expressions.

| Reference | Value |
|---|---|
| `{{inputs.name}}`, `{{inputs.params.prlink}}` | A run input, at any depth |
| `{{nodes.<id>.output.<path>}}` | Output of an earlier node. Paths may go through objects and list indexes (`items.0.title`) |
| `{{item}}`, `{{item.<path>}}` | The current element inside a `for-each` step |
| `{{round.<id>.output…}}`, `{{previous.<id>.output…}}`, `{{loop.round}}` | Inside a `loop`: a step of this round, the same step in the round before (empty in round 1), and the round number |

A value that is exactly one reference keeps its type, so `over: "{{nodes.plan.output.items}}"`
passes the list itself. Inside longer text, objects and lists are inserted as JSON. A node can only
refer to nodes that run before it. Nothing is ever cut off. In an
agent step's prompt, a value over the setting `output-size-limit` (20000 characters by default) is kept as
a file: the prompt has its beginning and the file's path, and tells the agent to read all of it. A step
that may not be able to read the file (`tools: none`, or Permissions set to what the CLI allows) gets the
whole value in its prompt instead, as scripts, checks, gates and called workflows always do.

## How steps share what they found

Every agent step runs as its own session. Steps do not share a conversation or a memory. What
they share is the **result** of each step, which Chief stores in its database as JSON, in whatever
shape the step returned. You do not define a schema for it (an `output-schema` is optional and
only there when you want to insist on a shape).

By default a step is given the results of the steps directly before it, so nothing needs wiring:

```yaml
name: context-example
nodes:
  - id: find
    type: agent
    prompt: Find my action items from the last day. Return them as a list, with whatever details are useful.
  - id: act
    type: agent
    prompt: Do the most urgent one and report what you did.   # is given the result of "find"
edges: [find -> act]
```

- The result is the JSON block an agent finishes with. Agents are told to put everything in it,
  in full. If a step nevertheless writes real content outside that block, that text is kept too,
  handed to the next step alongside the result, shown on the run page, and available as
  `{{nodes.<id>.reply}}`.
- You do not need to tell a step to store its findings somewhere: its result is saved for you.
- A result your prompt already inserts with `{{nodes.<id>.output…}}` is not added a second time.
- Inside a `for-each`, the inner step is given its item, not the whole list.
- Inside a `loop`, a step is given what this round has produced so far and what the round before ended with.
- A gate's answer is a result like any other, so the step after a gate sees what you chose.
- A gate that only carries your decision or a comment (an `input` gate, or an `approve` gate
  without a `value`) does not hide what it was about: the step after it is also given the result
  of the step before the gate. A gate that passes data on itself (`select`, `ask`, `approve` with
  a `value`) stands for it, so the next step works on what you picked or edited.
- A step cannot ask you anything while it works, and it has no database to read or write. If you
  want to choose between options, put an `ask` gate after the step that produces them.
- `context: all` gives a step the results of every earlier step; `context: none` gives it nothing
  beyond its prompt.
- A very large result (over the setting `output-size-limit`) is given to an agent step as a file to read, or
  whole in its prompt when the step may not be able to read the file. Nothing is cut off, and
  `chief runs replay` shows exactly what each step was given.

## Agent nodes

Run the agent CLI with a prompt.

| Field | Meaning |
|---|---|
| `prompt` | Required. What the agent should do |
| `mcp` | Optional restriction on the MCP servers this node may use. **Left out, the node may use every server your agent CLI is connected to, and the agent decides which ones the task needs.** A list restricts it to those servers: use the names shown by `chief mcp list`, a unique prefix (`github` for `github-custom`), or the CLI's name (`claude.ai Slack`); if the CLI is not connected to a listed one, the run stops with that error. An empty list (`mcp: []`) means none. Restrict a node when it must not be able to touch certain services, or to keep its cost down |
| `model` | Model for this node (for example `haiku` for cheap steps). `chief models` lists what the agent CLI offers; the designer shows the same list as a dropdown |
| `agent` | Adapter for this node, overriding the workflow default |
| `context` | What the step is told about earlier steps without your prompt asking for it: `previous` (default: the results of the steps directly before it), `all` (every earlier step), `none`. See "How steps share what they found" |
| `output-schema` | Shape the result must have, see below |
| `tools` | `none` turns the step's built-in tools off (18.12); see "Tools and permissions" below. Any other value is from before 18.11 and does nothing |
| `allowed-tools`, `disallowed-tools`, `permission-mode` | **No longer used** (since 18.11). A step uses the built-in tools and permission rules its agent CLI is configured with. A file that still has them loads, and `validate` warns that they do nothing |
| `cwd` | Working directory (default: the directory of the workflow file) |
| `timeout` | For example `10m`. Default 30 minutes |
| `irreversible` | `true` if the node does something that cannot be undone. Chief asks before running it; `confirm: false` skips that question |

Chief appends a short contract to every prompt. The agent must finish with a JSON block, list the
writes it performed in `side_effects`, and return a question instead of writing when the prompt
tells it to ask first. You do not need to repeat any of that in your prompt.

### Agent CLIs

Choosing a model in Chief also chooses its CLI: the picker lists the models of every CLI you have, and
stores the two together (`agent:` and `model:`). The CLIs behave the same towards Chief (sessions, gates, pause and resume) and differ
in what the CLI itself allows:

| `agent` | CLI | `mcp:` restriction | Full autonomy passes | Cost reported |
|---|---|---|---|---|
| `claude-code` | `claude` | Other servers hidden | `--dangerously-skip-permissions` | Yes |
| `codex` | `codex` | Other servers switched off for the run | `--dangerously-bypass-approvals-and-sandbox` | Tokens only |
| `grok-build` | `grok` | Told in the prompt only | `--always-approve` (unverified) | Yes, unverified |
| `antigravity` | `agy` | Told in the prompt only | `--dangerously-skip-permissions` | Tokens only |
| `opencode` | `opencode` | Other servers switched off for the run | `--auto` | Yes |

### When a model is refused

**Settings › General › If it is refused, use** (setting `backup-model`: `{"agent": "claude-code", "model": "haiku"}`, or
`null`) names what takes over when a CLI refuses a step's model: a usage limit, a model the plan does not include, a
login. The step starts again on the backup with its whole prompt, and for the next hour the later steps of that run
that use the same model start there too. The run page and the record name both models. There is no backup until you
choose one: the prompt goes to that CLI's provider.

A step that has used a tool that may have changed something is not run again. Chief goes by the tool's name: `get`,
`list`, `read` and `search` tools only read; anything else, a shell command included, may have acted.

### Tools and permissions

A step's built-in tools (reading and editing files, running commands, the web) and the rules about them
**belong to the agent CLI**, the same way its MCP servers do: you set them up in the CLI itself
(Claude Code's `permissions` in `~/.claude/settings.json`, Codex's `config.toml`, OpenCode's
`permission` in `opencode.json`, …), and Chief does not choose them for a step. Chief only decides one
thing, for every step, in **Settings › General › Permissions** (setting `agent-permissions`):

- **Full autonomy** (`full`, the default): Chief passes the CLI's own approve-everything flag (the table
  above). A step can do whatever the CLI can — edit files, run commands, use the web — with nobody asked.
  A CLI's own deny rules may still apply, depending on the CLI.
- **The agent's own rules** (`agent`): Chief passes none of those flags, so the CLI's configuration
  decides. A run has nobody to answer a permission question, so anything that would ask is refused;
  allow in the CLI what your steps need.

**One switch per step turns the built-in tools off**: `tools: none`, or **Turn off the agent's built-in
tools for this step** in the designer. That step gets no files, commands or web, whatever Agent
permissions says; its MCP servers still follow `mcp:`, so a Slack summary can have `mcp: [slack]` and
its tools off. Each CLI does the strictest it can, and the designer says which for the step's CLI:

| CLI | Tools off means |
|---|---|
| Claude Code | **Off**: every built-in tool is denied |
| Antigravity | **Read only**: `--mode plan`, no edits and no commands |
| Codex | **Read only**: `--sandbox read-only` |
| OpenCode | **Read only**: its `plan` agent, which cannot edit |
| Grok Build | **Nothing approved**: no `--always-approve`, so its tool calls are not approved (unverified) |

Full autonomy runs unattended steps with every approval given. If a step reads text you do not control
(Slack, a pull request, a web page), turn its tools off if it does not need them, and consider the
agent's own rules, gates before writes, and
`irreversible` on steps that cannot be undone. Chief bot and Chief's own short agent calls (an `ask`
gate's questions, takeaways) keep their own limits either way.

**Which tools a CLI has** is shown on its card in Settings › Agent CLIs, read-only, as the CLI reported
them when a step last started on it, with the permission mode it ran in (`bypassPermissions` is full
autonomy). Only Claude Code reports them; for the others, see the CLI's own documentation. They are
changed in the CLI, not in Chief.

Steps load your own Claude Code settings (`~/.claude/settings.json`: your hooks, permission rules and
environment) unless **Use my Claude Code user settings in steps** is switched off in Settings › Agent
CLIs › Claude Code (setting `claude-code.user-settings`).

Where the MCP restriction is only told in the prompt, an agent could still call another server it is connected
to; use one of the other CLIs for steps where that matters. Budgets limit only the CLIs that report
cost. Details per CLI are in [docs/adapters/](adapters/).

### One workflow, several agent CLIs

What a step runs on is its own `agent:` and `model:`, then the workflow's, then the model in Settings ›
General. A node that gives only a `model:` its workflow's CLI does not have runs on the other CLI that
has it, when exactly one does. So a single workflow can
use your personal subscription for one step and your work subscription for the next — which is the
usual reason to mix them.

Say your personal Antigravity (`agy`) is signed in to your personal Google Calendar through an MCP
server, and your work account is Claude Code. A workflow that finds a free slot personally and then
starts the work with the work account:

```yaml
name: find-slot-and-start
agent: claude-code          # every step that does not say otherwise

nodes:
  - id: slots
    type: agent
    agent: antigravity      # this step only: the personal subscription
    mcp: [google-calendar]  # and only that server, not every server agy is connected to
    model: gemini-2.5-pro
    prompt: >-
      Find a free 30-minute slot tomorrow between 09:00 and 12:00 in my calendar.
      Return {"start": "ISO time", "end": "ISO time"}.
    output-schema: { start: string, end: string }

  - id: pick
    type: gate
    kind: input
    agent: antigravity      # the gate's question is written by the same account that read the calendar
    prompt: Which slot should I start with?

  - id: start
    type: agent
    agent: claude-code      # the work account does the work, and nothing personal
    mcp: []                 # no MCP server at all: it only needs the slot
    prompt: >-
      Start work on the task for {{nodes.pick.output.option}}, beginning at
      {{nodes.slots.output.start}}. Report what you changed.

edges:
  - { from: slots, to: pick }
  - { from: pick, to: start }
```

In the designer, the same thing is the **Agent CLI for this node** dropdown in the step's panel; a step
that chose its own CLI shows it on the canvas, so a mixed workflow can be read at a glance.

Four things worth knowing before you rely on it:

- **MCP servers belong to the CLI *and* the folder.** Each step's server list is read from its own CLI
  in its own working directory. `google-calendar` must be connected in `agy` for the folder the
  workflow runs in (see `chief mcp list --workflow find-slot-and-start`). If a step names a server its
  CLI is not connected to, the run stops with that error rather than running without it.
- **A restriction is a promise only where the CLI can enforce it.** Claude Code, Codex and OpenCode
  hide or switch off the other servers; Grok Build and Antigravity can only be *told* which to use (the
  table above). For a boundary you actually trust, write `mcp: []` on the step that must not reach
  anything, and put the personal step on a CLI that hides the rest.
- **They share the workflow's folder.** Steps of different CLIs start in the same working directory, so
  a file one writes is there for the other. If personal and work must not share a folder, give the
  workflow its own `base-dir` and keep the split to the accounts, or use two workflows.
- **Cost is only tracked for CLIs that report it** (Claude Code and OpenCode). A budget does not limit
  a step on Grok Build or Antigravity.

### Output schema

A compact description of the JSON you expect:

```yaml
name: schema-example
nodes:
  - id: plan
    type: agent
    prompt: Summarise my day.
    output-schema:
      summary: string                 # string, number, boolean, object, array, or any
      count: number
      items: [{ title: string, url }] # a list of objects; a key without a type accepts anything
```

If the reply does not match, the agent gets one chance to correct it; after that the node fails.

### Asking before writing

Tell the agent in the prompt to ask first. It then returns its question and proposal, the run
waits, and you answer:

```sh
chief gate show 3                       # the question and the proposal
chief gate approve 3                    # go ahead as proposed
chief gate approve 3 --value "edited text" --text "shorter please"
chief gate reject 3 --text "not now"    # the agent is told not to do it
```

The answer goes to the same agent session, so it keeps its context.

## Check steps

A check runs one command in a sandbox and takes its **exit code as the result**: whether the tests
pass, a file exists, a build works. It is the step to use when a fact should decide rather than an
agent's reading of it (19.3), and the step that runs a script of your own (20.10).

```yaml
- id: tests
  type: check
  command: npm test
```

The result is `{ "passed": true, "exit_code": 0, "output": "…" }`: `passed` is true for exit code 0,
`output` is the end of what it printed (stdout and stderr, at most 4,000 characters). A failing command
is a **result**, not a failed step: a loop can read `{{round.tests.output.passed}}`, a gate can show it.
The step fails only when the command cannot start, or runs past its `timeout` (default 10 minutes).

| Field | Meaning |
|---|---|
| `command` | Required. Fixed text, run with `sh -c`; it takes no placeholders |
| `input` | The JSON sent on stdin; placeholders are allowed in its strings. Default: `{ inputs, item }` |
| `cwd`, `timeout` | Working directory (default: the step's folder), time limit (default 10 minutes) |
| `sandbox` | Widen the sandbox, see below |
| `irreversible` | As for agent nodes |

### Running a script

To run a script you wrote, the command runs it. Data reaches it on stdin; when it prints JSON (an
object or a list), that is the result's `value`, which later steps read by field:

```yaml
name: script-example
inputs: { items: [3, 1, 2] }
nodes:
  - id: sort
    type: check
    command: python3 scripts/sort.py      # relative to the step's folder
    input: { values: "{{inputs.items}}" }
  - id: report
    type: agent
    prompt: "The sorted list is {{nodes.sort.output.value.sorted}}."
edges: [sort -> report]
```

A script reports writes the same way agents do, with a `side_effects` list in the JSON it prints. A
script that should stop the run on failure exits non-zero, and the step after it is given `when:
"{{nodes.sort.output.passed}}"`.

### The sandbox

Every check runs sandboxed. By default it:

- has no network access;
- can create, change, move and delete files only in its working directory and in a scratch
  directory (`$TMPDIR`);
- can read most of the disk, but not credentials and secrets (`~/.ssh`, `~/.aws`, the agent CLIs'
  own folders such as `~/.claude`, `~/.gemini` and `~/.local/share/opencode`, keychains, …) or
  Chief's own data;
- sees only `PATH`, `HOME`, `TMPDIR` and `LANG` from the environment.

A step can widen this:

```yaml
name: sandbox-example
nodes:
  - id: fetch
    type: check
    command: python3 scripts/fetch.py
    sandbox:
      network: true                 # allow network access
      write: [~/reports]            # extra writable directories
      env: [REPORT_API_TOKEN]       # extra environment variables to pass through
```

- A workflow with a widened step must be approved before it runs: `chief workflow approve <name>`.
  The approval is tied to the command, to the content of every file the command names
  (`scripts/fetch.py` above) and to the sandbox settings, so changing any of them asks again.
- Some paths can never be granted: credentials, Chief's data, shell start-up files,
  `~/Library/LaunchAgents`, `.git/hooks` and `.git/config`,
  and anything outside your home directory.
- `sandbox` accepts only those three keys. There is no way to turn the sandbox off.
- The sandbox is macOS's own (`sandbox-exec`). Chief is built for macOS only; on any other system check
  steps are disabled.

### Script steps (the older form)

Workflows written before 20.10 may have `type: script` steps. They still load and run, and the designer
still edits them, but it no longer offers them: a check does the same. A script step runs `run` (a file,
with `interpreter` and fixed `args`), reads `input` on stdin, and must print JSON, which is its whole
result; a non-zero exit fails the step. Its approval is tied to the script's content. To move one to a
check, write `command: python3 <run>` and read `output.value` where you read `output`.

## The previous run

A step can read the previous completed run of its own workflow: `{{last-run.nodes.<step>.output…}}`,
`{{last-run.inputs…}}`, `{{last-run.id}}` and `{{last-run.finished_at}}` (19.6). It is how a workflow on a
schedule says what changed since last time: a watchlist, a weekly report, a status digest. In its first
run, and for a step that did not complete last time, every such field reads as empty text, so a prompt
can always mention it ("if there is nothing above, this is the first look"). See
`examples/watchlist.yaml`.

## Files a step makes

A run's files belong in the workflow's own folder: `~/.chief/workspace/<name>`, unless you chose another one
in the designer. Every agent step that can write is told so, even when its prompt names another place, so give
relative paths such as `drafts/post.md`. To have the files somewhere else, choose that folder for the
workflow, or as the `cwd` of the step. The exception is a step whose work is changing an existing project: it
changes the files of that project where they are.

When a step works in a folder (an agent, a script or a check), the files it creates or changes there
are **kept as the run's outputs** (19.5): Chief copies them into its home, so they stay after the run's
copy of a repository is removed, lists them on the step with their size and hash, and offers each for
download on the run page. The steps after it are told where the copies are. `.git`, `node_modules`
and similar folders are left out, a file over 10 MB or past the 50th is listed as not kept, and a
folder too large to watch (more than 20,000 files) keeps nothing. Deleting the run deletes the copies.
See `examples/stack-evaluation.yaml`.

## Gate nodes

Stop and ask.

| `kind` | Asks for | Fields | Output |
|---|---|---|---|
| `ask` | Whatever you describe in plain words | `prompt` (the instruction), `model` | One entry per question; for a list to pick from: `selected`, `unselected`; plus `summary` |
| `select` | A choice from a list | `from` (the list), `modes`, `message` | `{ selected, unselected, mode }` |
| `approve` | Yes or no, optionally editing the value | `value`, `message` | `{ approved, value, text }`. A rejection cancels the run. Inside a `loop` there is a third answer, **Ask for changes** (see "Loops") |
| `input` | Free text and optionally one of several options | `summary`, `options`, `message` | `{ text, option }` |

From the command line an approve gate is answered with `chief gate approve <id>` / `chief gate reject
<id>`, or with `chief gate answer <id>` and either `{"decision": "approve"}` or the shape the gate
returns, `{"approved": true}` (`false` rejects; `text` and `value` go along as they are).

In a run that works in a repository (`repo:`), an approve gate also shows **what the run has changed
there** (19.4): the files, and the diff from the commit the run started at, commits, uncommitted edits
and new files alike. It is what an approval of code rests on, not the agent's own summary of it.

### An approver who is not at Chief

An approve gate can wait for **a named person's answer somewhere else** (20.2), and Chief checks that
answer itself rather than reading it from a message:

```yaml
- id: review
  type: gate
  kind: approve
  approver: [alice, bob]          # every one of them must approve
  via: github-review
  pr: "{{nodes.open-pr.output.url}}"
```

- `via: github-review`: Chief asks each approver for a review with the GitHub CLI (`gh`), then looks at
  the pull request's reviews: the gate is approved when every approver's latest review approves, and
  rejected, with their text, when one asks for changes. Only reviews given after the gate opened count,
  and only from the logins listed.
- `via: command` with `command:`: a fixed command, given the gate as JSON on its input, that prints
  `{"decision": "approve" | "reject" | "pending", "by": "<who>", "text": "…"}` (or a list of them). Chief
  accepts a decision only from a listed approver. This is how a gate reaches email, Slack, Teams or a ticket: through your own CLI for
  it, run in the script sandbox (network needs your approval). Chief has no channel of its own.

Chief looks again on a timer (`every`, default 5 minutes) while `chief serve` runs, or once with
`chief gate check <id>`. The gate can still be answered in Chief at any time; the answer records `by`
and `via`.

### Gates described in plain words (`ask`)

With `kind: ask` you write what you want to be asked, as an instruction. When the run reaches the
gate, an agent reads the instruction together with the results of the steps before it and prepares
a form: a list to tick, a single choice, a text box, a yes/no. Your answers are the gate's result.

```yaml
name: ask-example
nodes:
  - id: plan
    type: agent
    prompt: List the database changes that are waiting, each with a title and a risk level.
  - id: review
    type: gate
    kind: ask
    model: haiku
    prompt: Show me the list and let me cherry-pick which changes go to the database. Ask for an optional note for the executor.
  - id: execute
    type: for-each
    over: "{{nodes.review.output.selected}}"
    node:
      type: agent
      prompt: Apply this change.
edges: [plan -> review, review -> execute]
```

- What you tick from a list is in `selected` (the complete original items), the rest in
  `unselected`; every question is also available under its own name, and `summary` is a readable
  recap.
- It costs one small model call; a cheap `model` is enough.
- `message` on the other gate kinds is only text shown above the form. It is not an instruction.
- From the command line, `chief gate show <id>` lists the questions and options, and you answer
  with option numbers: `chief gate answer <id> '{"values":{"selected":[0,2],"note":"…"}}'`.

Select gates offer three ways to choose (`modes`, all three by default):

| Mode | Answer | Selects | `mode` in the output |
|---|---|---|---|
| `one-by-one` | `{"mode":"one-by-one","selected":[0,2]}` | The listed items | `sequential` |
| `by-priority` | `{"mode":"by-priority","priority":"P1"}` | Items with that priority or higher, most urgent first | `sequential` |
| `all` | `{"mode":"all"}` | Everything | `parallel` |

Add `"run-mode": "sequential"` or `"parallel"` to an answer to override the last column. The items
you did not pick are in the gate's output as `unselected`.

An `input` gate with an option named `restart` is special: answering with it finishes the run and
starts a new one, with the feedback text and the unfinished items in `{{inputs.carry-over}}`.

## For-each steps

Run one inner step for every element of a list. (Until 0.6 this step was written `type: map`; that
spelling still reads, and Chief writes it back as `for-each`.)

| Field | Meaning |
|---|---|
| `over` | The list |
| `mode` | `sequential` (default) or `parallel`. May be a template, for example the `mode` of a select gate |
| `max-parallel` | How many run at once in parallel mode. Default 3 |
| `on-error` | `fail` (default): stop at the first failure. `continue`: finish the others and record the failure |
| `node` | The inner node, an `agent` or a `script`. It uses `{{item}}` |

The output is a list with one entry per element: `{ item, status, output }` (or `error`).

## Loops

Repeat a few steps until the result is good enough: a draft that is revised until you approve it, a
change that is fixed until the reviewer has nothing left to say.

```yaml
- id: review-cycle
  type: loop
  max-rounds: 5
  until: "{{round.verdict.output.approved}}"
  nodes:
    - id: draft
      type: agent
      prompt: |
        Write the performance review for {{inputs.engineer}}.
        Feedback on your last draft, if any: {{previous.verdict.output.text}}
    - { id: verdict, type: gate, kind: approve, value: "{{round.draft.output}}" }
```

| Field | Meaning |
|---|---|
| `nodes` | The steps of one round: `agent`, `script`, `gate`, `wait` or `workflow` steps, each with an `id`. They run in the order written; there are no arrows between them |
| `until` | One placeholder, read at the end of every round. The loop ends when it is `true` |
| `max-rounds` | Default 5. When it is reached and the loop is not done, Chief stops and asks: continue for as many rounds again, accept the last round as it is, or stop the run |

Inside the loop, `{{round.<id>.output…}}` is a step of this round that has already run,
`{{previous.<id>.output…}}` is the same step in the round before (every field is empty in round 1, so
a prompt can always mention it), and `{{loop.round}}` is the round number.

**Who decides.** End the round with an `approve` gate and you decide: in a loop the gate has a third
answer, **Ask for changes**, which needs a sentence saying what to change. That text is
`{{previous.<gate>.output.text}}` in the next round, and the gate's `approved` is `false`. Approve ends
the loop; Reject still cancels the run. Or end the round with a reviewing agent whose `output-schema`
is `{ approved: boolean, feedback: string }` and point `until` at its `approved` — and put your own
approve gate after the loop if you want the last word.

**What a step remembers.** From round 2 on, an agent step continues its own conversation: it already
holds what it read and wrote, and is sent the round's instructions and whatever is new. Write
`session: fresh` on a step that should start clean every round — a reviewer that should not be
anchored on its earlier opinion.

After the loop, other steps read the last round as `{{nodes.<loop>.output.last.<step>…}}`, and
`{{nodes.<loop>.output.rounds}}` and `.passed` say how it ended. Every round's prompt, reply and
answer stays in the run's record.

## Waiting for something outside Chief

A `wait` step holds the run until something has happened somewhere else: a reply on a ticket or a
page, a status that changed, a review that arrived, a file that appeared. It runs one **check** on a
timer and goes on when the check says yes. The people you are waiting for never open Chief.

```yaml
- id: reply
  type: wait
  every: 30m
  deadline: 5d
  until: "{{check.output.replied}}"
  check:
    type: agent
    mcp: [atlassian]
    model: haiku
    prompt: |
      Read only. Has anyone answered my last comment on {{inputs.page}}?
    output-schema: { replied: boolean, summary: string }
```

| Field | Meaning |
|---|---|
| `check` | One `agent` or `script` step. It starts clean every time, so it sees things as they are now. Give an agent check an `output-schema` with the yes/no field `until` reads |
| `until` | One placeholder over the check's result, `{{check.output.<field>}}`. The run goes on when it is true |
| `every` | The gap between two checks: `30s`, `15m`, `2h`, `1d`. Default `15m` |
| `deadline` | Required. After this long Chief stops checking and asks you: keep waiting as long again, go on without it, or stop the run |

After the step, `{{nodes.<id>.output.result…}}` is what the last check returned (so the next step can
read the reply it found), `.passed` says whether it happened, and `.checks` how often it looked.

Between checks the run holds no process and costs nothing: it is parked, like a run at a gate, and
is not counted as waiting for you. On its page you can **Check now**, **Go on without it** or **Stop
the run**. Three things to know:

- **Chief must be running** for the next check to happen (the app, or `chief serve`). `chief run` in a
  terminal stops at a wait after its first check.
- **An agent check spends tokens every time.** Every 5 minutes for a week is about 2,000 calls. Use a
  long gap, a cheap `model`, and a check that reads one place.
- **A check that fails once is tried again next time.** Three failures in a row fail the step.

A wait can be a step of a [loop](#loops): post a draft, wait for the reply, revise, and round again.

## Running a workflow as a step

A `workflow` step runs another workflow. It becomes a run of its own, with its own page, gates and
record, and the step's result is that run's result.

```yaml
- id: each-ticket
  type: for-each
  over: "{{nodes.plan.output.tickets}}"
  mode: parallel
  node:
    type: workflow
    workflow: build-ticket
    inputs: { ticket: "{{item.key}}" }
```

Use it to write a long process as a few small workflows, and as the step of a `for-each` when every
item needs several steps, a loop or gates of its own. After it, `{{nodes.<id>.output.result}}` is the
called run's last step, `{{nodes.<id>.output.nodes.<step>}}` any of its top-level steps, and
`.run_id` its number.

While the called run waits (at a gate, at a `wait`) the calling run waits with it; its page links to
the run it is waiting for, and answering the gate there is all that is needed. Pausing or cancelling
the caller does the same to the run it called. What the called run spent counts in the caller's
totals. A called run gets no takeaway of its own.

| Field | Meaning |
|---|---|
| `workflow` | The name of the workflow to run, or one placeholder that gives it when the step runs, such as `{{item.workflow}}` (19.2). It must exist then, and cannot be the workflow itself |
| `inputs` | The inputs it is started with. Values may be placeholders |
| `detach` | `true`: start it and go on at once, without waiting for it or reading its result. Chief starts it when it has room (see "Many runs at once") |
| `key` | With `detach`: a name for the piece of work, such as `review-{{item.key}}`. A run already started under that name is not started again |

`detach` and `key` together are how a workflow **looks for work on a schedule**: a first step lists
what is waiting (tickets in a status, files in a folder), a `for-each` starts a run for each, and each
piece is started once however often the workflow looks. Put `keep-runs: 5` on such a workflow so its
own runs do not fill the list. `examples/review-board.yaml` is one.

## Optional steps

Any step may have `when`: one placeholder. The step runs when the value is true and is skipped
otherwise. A skipped step counts as done, so the steps after it go on; its result is
`{ skipped: true }`.

```yaml
- id: deploy
  type: agent
  when: "{{inputs.deploy}}"
  irreversible: true
  prompt: Deploy what was merged.
```

A `when` (or a loop's `until`) that reads a field of a step that was itself skipped reads "no".

## Steps held to a time window

Any step may have `window` (20.3): the days and hours, in local time, when it may start.

```yaml
- id: deploy
  type: agent
  window: { days: mon-fri, hours: "09:00-17:00" }
  prompt: Deploy what was merged.
```

`days` is a range (`mon-fri`), a list (`mon,wed,fri`) or one day; `hours` is a span (`22:00-06:00` runs
over midnight). Either may be left out. Reached outside its window, the step does not start: the run
waits, as at a gate, and says when the window opens. While `chief serve` runs the step starts then by
itself; on the run page you may also **run it now** or **stop** the run. A window that cannot be read is
refused by `validate`.

## Working on a repository

A workflow that changes code names its repository once, at the top:

```yaml
repo:
  path: ~/code/my-service
  branch: "{{inputs.ticket}}"
```

Every run then works in **its own copy** of the repository — a git worktree, on its own branch — so
two runs never write over each other, and the steps' folder is that copy. The branch may use the run's
inputs; without one it is `chief/run-<number>`. A branch that exists is used as it is (also one that
exists only on `origin`, such as someone's pull request); otherwise it is made, from `base` if you
give one. The copy is removed when the run completes or is cancelled and kept when it fails, so a
failed run can be resumed where it stopped; `keep: true` always keeps it. The branch and every commit
on it stay in the repository either way. `path` (and `branch`, `base`) may be a run input, such as
`path: "{{inputs.repo}}"`, so one workflow works on whichever repository a run names; the copy is made
before the first step, so they can read only `{{inputs.…}}` (19.1).

Steps that change the code, or need `git` or the GitHub CLI, are agent steps: with full autonomy (the
default) they can edit and commit; with the agent's own rules, the CLI must allow editing files and the
commands they run (see "Tools and permissions"). A step whose CLI refuses fails with `blocked` and the
tools that were refused (see "When a step fails"). A script step is sandboxed to its folder and cannot
commit from a worktree.

## Many runs at once

Chief drives at most four runs at the same time (Settings › **Runs at once**; `0` is no limit). A run
started beyond that is **queued** and starts when another ends. Runs parked at a gate or a wait are
not being driven and do not count, and a run you resume or answer is never held back.

**One workflow at a time** (21.2). `max-concurrent: 1` on a workflow keeps its runs from overlapping, for
a workflow whose runs share something that cannot be used twice at once: one test server on one port,
one staging host. A run holds its place from the moment it starts until it completes, fails or is
cancelled — **including** while it waits at a gate, in a `wait` step or outside its `window`, so the
shared thing is never touched by two runs, even across a pause. A new run beyond the limit is queued
and starts by itself when one ends (its page says it waits for a slot of this workflow, and which run
holds it); `chief run` in a terminal waits for a slot and says for which run. As with Runs at once, only
a new run waits: resuming a failed run or answering a gate is your own act and is never held back, a
failed run does not hold a place, and a `workflow` step's run is part of a run already going. Settings ›
Runs at once still applies on top. It is **Runs of this workflow at once** on the designer's Workflow tab.

`keep-runs: 5` on a workflow keeps only its five newest finished runs.

## A long process, end to end

Four workflows in `examples/` show the steps above working together, on a process most engineering
teams have: `feature-to-jira` (review one feature's requirements with their author until both sign
them off, then plan it on a Jira board as one epic, its stories and their subtasks, revise with the
team in ticket comments, and estimate), `build-ticket` (implement one ticket in its own copy of the repository and open a pull request),
`review-pr` (review and fix in rounds, wait for approvals, merge, close the ticket, deploy if asked)
and `review-board` (on a schedule, start a review for every ticket waiting for one). They are a
starting point: set `repo.path`, read the prompts, and try each on something small first.

## What a workflow remembers

Say how you want it from now on ("next time, leave out the closed tickets"), on a run, on the workflow's
page or in any conversation. Chief keeps it as a note of that workflow, and the answer shows it with
**Undo**. Every later run is given the workflow's notes: each agent step is told them, and the step's
record shows what it was told. A run that has already started is not told.

The workflow's page lists them under **What it remembers**: edit one in place, remove it, or type a new
one. They belong to that workflow only, follow it when it is renamed, and are not part of its file, so an
exported or copied workflow starts without them. Gists saved in earlier versions are notes now.

**Learning from earlier runs** (20.8). With `learn: true` (**Learn from earlier runs** in the designer's
Workflow tab), Chief also reads each completed run with one short agent call and keeps a takeaway: what
held beyond the run, and feedback you gave more than once. Every agent step is then told what the last
three takeaways say to carry forward, each point once, and records the runs it was given. Takeaways are
written while `chief serve` (or the app) runs, with the model in Settings. Without `learn: true` none is
written. `takeaway: false` or `CHIEF_TAKEAWAYS=off` stops them, and the steps then learn nothing new.

## When a step fails

A step fails when its agent CLI or script fails, when its result does not match its `output-schema`
after a repair, and when the agent says it **could not do the task**. Every agent is told it may
answer `{"status": "blocked", "reason": "…", "needed": "…"}` instead of a result — a tool it needed was
refused, a file is missing, the instructions cannot be carried out — and the step then fails with that
reason, what it needed, and the tools the CLI reports it refused. A loop stops there instead of going
on to another round with nothing, and the steps after it do not run on an empty result. Allow what it
needed in the agent CLI's own settings, or run with full autonomy (see "Tools and permissions"), then
resume.

A failed run can be resumed: completed steps keep their results, and only the failed step and the
steps after it run again. Before resuming you can change the **model** and the **prompt** of any
agent step that has not completed, including steps that have not started yet, for that run only:

- in the web UI, open the step on the run page (steps that have not started are listed under the
  others), pick another model or edit the prompt, then press **Resume**. Prompt edits save
  themselves a moment after you stop typing;
- from the command line, `chief runs set-model <run> <step> <model>` (`default` means the agent
  CLI's default) or `chief runs set-prompt <run> <step> <text or file>`, then `chief resume <run>`.

How a changed step continues:

- a failed step gets a new attempt with the new model and prompt;
- an interrupted step (paused mid-work) continues its session with a new model, but a new prompt
  starts it again from the beginning, because its session was started with the old prompt;
- a step waiting for the answer to its own question: an answer goes into its current session, with
  its current prompt. If the question shows the step cannot do its job as written, change its prompt
  instead of answering ("Change this step instead" in the question box): the question is withdrawn,
  the run is paused, and **Resume** starts the step again with the new prompt.

If you have already fixed the prompt in the designer, the step's editor on the run page offers it:
"Use version N's" copies that version's prompt and model into the run. Editing the workflow alone
does not change a run that has already started.

A new prompt is checked like an edit in the designer, templates included.

This is the way out of a context-window error ("prompt is too long", "maximum context length"):
pick a model with a larger context window instead of running the whole workflow again. The run's
record says what was changed, when, and the old and new values. The workflow itself is not changed;
change it in the designer if new runs should behave the same way.

Steps can be changed only while the run is stopped: failed, paused, interrupted, or waiting at a
gate.

**Taking over a failed step** (20.6). In a run that works in a repository, the failed run's page has
**Open the folder**: it opens the run's copy of the repository in your editor (Settings › Advanced ›
Editor command, default `code`; when that is not installed, what your system opens folders with), or
`chief runs open <run>`. Fix what the step could not, then **Resume**. The step that runs again is told
exactly what you changed there since it failed (the files and the diff), and to build on it rather
than undo it. Chief records the folder when the run fails, so changes the step itself made before
failing are not counted as yours.

## Budgets and cost

**What a workflow usually costs** comes from its own completed runs (19.7): `chief workflow cost <name>`
gives the median and the range per run and per step over its last 20 completed runs, and the designer's
Workflow tab and the run panel say about how many tokens a run takes. A step that has never completed has
no figure; nothing is estimated for it. For a CLI that reports tokens only, there is no dollar figure.

- `budget: { warn-usd: 2, max-usd: 4 }` on the workflow, or `--warn-usd` / `--max-usd` on
  `chief run`, or the `default-budget` setting for all workflows.
- At the warning level an event is logged. At the limit the run stops before the next node and
  opens a gate; approving raises the limit by one more step.
- `chief workflow validate` shows a size estimate for each prompt, and `chief runs show` shows the
  tokens and cost of each node.
- Use `model` on cheap nodes, and keep `max-parallel` low on maps over long lists.
- Only Claude Code and OpenCode report cost. Codex and Antigravity report tokens; Grok Build's cost is read but unverified;
  `max-usd` does not stop steps run by those three.

## Scheduling

In the app, open **Workflows › Schedules**: the same list with each expression in words, its next run, and
buttons to add, disable and remove one. The expression and the inputs are edited **in the list** —
click, change, and it saves when you leave the field — and each row's `#3` is the schedule's number,
which is what you quote to Chief bot ("move #3 to 18:00", "pause #3", "remove #3"). Chief bot writes
schedules too, including the JSON inputs a run needs: *"run daily-slack every weekday at 10am for the
payments team"* is a schedule with `{"team": "payments"}`, checked like one added by hand. Or from a
terminal:

```sh
chief schedule add daily-slack "30 8 * * 1-5"    # weekdays at 08:30, local time
chief serve                                       # schedules fire while this runs
```

Schedules fire while Chief runs. The desktop app keeps running after you close its window, until
you quit it, so a schedule on your laptop works with no window open; a `chief serve` started in a
terminal stops with that terminal.

**A time missed while the Mac slept** (21.1, the default since 21.7). A new schedule has **Catch up if
missed** ticked: if its time passed while the Mac was asleep or Chief was closed, then when Chief is back it
runs **once** for the latest time it missed — however many it missed, and only within the last seven days
and after the schedule was made. Chief notifies you that it is catching up, and the run's record says for
which time. Untick it (or `chief schedule add … --missed skip`, `chief schedule set <id> --missed skip`, or
ask Chief bot) for something only worth doing at its time, such as a reminder at a set hour: a time it
missed then passes. Schedules made before 0.8.0 keep what they had.

A scheduled run stops at its first gate like any other; Chief shows a macOS notification when a
gate is waiting (setting `notify`).

**Notifications anywhere, through a command of your own** (21.3). Settings › Advanced › **Also run a
command** (or `chief settings set notify-command '<command>'`): whenever Chief notifies you — a gate
waiting, a run failed, a long run done — it also runs that command, in the check sandbox, with the event
as JSON on stdin:

```json
{ "event": "gate_waiting", "workflow": "daily-slack", "run_id": 12, "gate_id": 30, "gate_kind": "select",
  "node_id": "choose", "title": "daily-slack run 12: select gate (choose)", "url": "http://127.0.0.1:8080/#/runs/12" }
```

`event` is `gate_waiting`, `run_failed`, `run_completed`, `run_caught_up` (a schedule starting late, for a
time it missed while Chief was not running) or `test`. So Slack, Telegram, email or ntfy is a
script of yours that reads this and sends it; Chief names no channel. `summary` (the gate's question or
the run's error) is added only with `notify-summary` on, because that text goes wherever your script
sends it. The command runs in a folder of its own (`.chief-notify` in the workspace); name your script by
its full path. It has no network and sees no environment variable of yours until you allow them
(`notify-network`, `notify-env`), and then it runs only once you **approve** it (in Settings, or `chief
notify approve`) — an approval tied to the command, the files it names and those settings, so changing any
of them asks again. **Test notification** (or `chief notify test`) sends a `test` event and says what
happened. A command that fails or takes more than 30 seconds is written to the log and to the run's
record, and never holds a run up. The **Notify me** switch turns both off.

**Keeping Chief running without a window** (20.4). `chief service install` starts `chief serve --no-open`
when you log in and starts it again if it stops (a launchd agent),
so schedules, triggers, waits and approvers elsewhere go on with no app or terminal open. Its output goes
to `~/.chief/logs/serve.log`; `chief service status` and `chief service uninstall` do what they say.
Use it or the desktop app, not both: each runs its own server.

A schedule **starts** a run at a time. To make a run that has already started **wait** for something,
use a `wait` step; to start a run for each new piece of work, use a trigger.

## Starting when something new appears

A workflow can start itself (20.1): `trigger` names a command that lists the work waiting, and every
item it has not seen before starts one run.

```yaml
name: review-requested
trigger:
  every: 10m
  command: >-
    gh api 'search/issues?q=is:pr+is:open+review-requested:@me'
    --jq '[.items[] | {key: .number, title, url: .html_url}]'
  sandbox: { network: true }
nodes:
  - id: review
    type: agent
    prompt: Review {{inputs.trigger.url}}.
```

The command prints a JSON list; each item has a `key`, and the item is the run's `{{inputs.trigger}}`.
A key starts one run, ever: when the command lists it again, nothing happens. It is a fixed command
(no placeholders), run on the interval while `chief serve` runs, with no agent call, in the script
sandbox; widening the sandbox needs `chief workflow approve`, as for a script. `chief trigger <workflow>`
checks once by hand and runs what it started. A command that fails or prints something else starts
nothing, and the reason is in the server's output.
