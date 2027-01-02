# Chief bot: how it is designed

Chief bot has no page of its own: it is the box on Today, on a workflow's page, under its canvas and on a run,
and ⌘K opens it anywhere else. It answers questions about Chief and about a
run, it builds and changes the workflow on the designer's canvas, and it adds, changes and removes schedules.
This document is the design: what it is made of, what it is given, what it may return, what is recorded, and
what it deliberately does not have.

The one sentence that explains most of the design: **Chief has no model of its own.** Every answer is one run
of an agent CLI the person already has installed, and Chief decides what that CLI is told and what it is
allowed to do. That is why Chief needs no key of its own, why the bot costs nothing beyond the CLI's own
plan, and why the prompt is the programme.

## The shape of it

```
  page (its box)              server                        agent CLI                  model
  ─────────────────           ──────                        ─────────                  ─────
  question ──── HTTP ────▶    ask.ts: build the prompt  ──▶  one process per question ──▶ provider
                              check what comes back         its own session store
  answer   ◀─── HTTP ────     write it down
                                   │
                                   ▼
                             chief.db  (assistant__messages, assistant__threads)
```

Three parts, and the boundaries between them are the design:

| Part | What it owns | What it never does |
|---|---|---|
| `packages/web/src/assistant.tsx` | The box, wherever it is: the question, the answer, the change it applied, Undo, the history dropdown | Talk to a CLI, or decide what the agent is told |
| `packages/chief/src/ask.ts` | Assembling the prompt, choosing the CLI, sessions, compaction, checking and writing what comes back | Call a model, hold an API key, or know what a workflow is *for* |
| the agent CLI | The model, its own authentication, the tool loop, and the session that is continued | Persist anything Chief needs; Chief keeps its own record |

`assistant-design.ts` holds the words — the system prompts and the blocks the agent may return — and the
checks on a proposed change. It is separate from `ask.ts` because two conversation modes share it: the
designer's canvas and everywhere else.

## One question, one process

Chief bot is **not a running agent**. There is no daemon, no open socket to a model, and nothing that happens
between questions. Each question is one spawn of the CLI (`adapter.run` in `packages/chief/src/ask.ts`),
with a five-minute ceiling, and the answer is that process's last text.

Continuity comes from the CLI's **session**, not from a process Chief keeps alive: the CLI reports a
`session_id` with every answer, and a follow-up is a new process given `resumeSessionId`. So the process is
ad-hoc while the conversation is continuous — the CLI's own store is where the context lives. That has two
consequences that matter elsewhere in this document:

- Chief cannot see into a resumed session or trim it, which is why compaction is Chief's own mechanism
  (see [Sessions, memory and compaction](#sessions-memory-and-compaction)).
- A follow-up is only resumed when it is the same conversation, from the same page, against unchanged
  material. The check is a **fingerprint**, and it is deliberately strict:

| What the page is | What must be unchanged to continue the session |
|---|---|
| The designer | The canvas, compared canonically — layout and written-out defaults do not count as a change (`canonical()`) |
| A run's page | The run's record size, the last event id, and the number of runs |
| Anywhere else | The last event id and the number of runs |

A session is also not continued when the answer before it wrote a schedule (the new `#id` is something the
conversation has never seen, so the next prompt must list it) or when it has been retired by a compaction.
When any of that fails, the next question is a **fresh** session given the context again plus the last ten
exchanges.

Each conversation takes one question at a time — while an answer is in flight the box is locked and the button is
**Stop** — and Stop is a signal to the CLI's process group, the same way a paused run stops
(`cancelAssistantAnswer`). A stopped answer is not a failure: the page says so, and nothing recorded is lost.

## What it is given

The page is the context. The same code answers in three situations, and each one is handed different
material.

| Asked | It is given | Assembled by |
|---|---|---|
| On a workflow's page or its canvas | The workflow **on the canvas** exactly as it is now, valid or not: steps, prompts, schemas, edges, inputs, budget, the workflow's validity errors, the MCP servers the CLI reports for its folder, its schedules with their `#id`s, and the workflow names already taken | `describeCanvas()` |
| On a run's page | That run described in full: the steps as drawn, each attempt with its status, the prompt it was sent, its result, the text it wrote besides the result, tool calls, gate questions and answers, side effects, and the events of note | `describeRun()` |
| Anywhere else | Chief as a whole: every workflow with its description, its steps, the inputs it asks for and its saved data sets, every schedule with its `#id`, the newest 20 runs with status and error, and the gates waiting for the person | `describeOverview()` |

On a run's page and in the designer it is also given **Chief as a whole** (`describeOverview`), so a question
asked while designing ("which runs failed?") is answered about this machine instead of refused. That was a
real report: it declined a question it could have answered, because it had the run's record and
nothing else.

Two smaller rules keep the prompt honest:

- **What is cut is labelled.** A long prompt, result or reply is clipped with a marker saying how much was
  left out (`…[cut: 1,204 more characters not shown]`), so the agent knows it is not seeing everything. The
  whole run description is capped as well.
- **The reach is described from the same source as the reach itself.** `reachInstructions()` and
  `assistantTooling()` are two readings of one setting, so the prompt cannot say "you have tools" while the
  CLI was given none. That mismatch was a real bug: the bot refused work it could do.

On a fresh session the conversation is also given its own past: the last ten exchanges, and — if it has been
compacted — the thread's memory, before those exchanges.

## What it can return

The agent's answer is text, and in that text it may put fenced blocks. Each block's *language tag* is its name,
and its body is one JSON object:

````text
```chief-workflow   the complete workflow
```chief-schedule   one schedule to create, change or delete
```chief-remember   one thing a workflow should remember, change or forget
```chief-fix        one step on the open run: a new prompt, and a model only when that is the failure
```chief-options    two to six choices to offer the person
````

A `chief-schedule` block carries `cron`, `inputs`, `enabled` and, since 21.1, `missed` (`"skip"` or
`"catch-up"`). Since 21.7 a new schedule catches up unless it says `"skip"`, and the bot is told to say so for
something only worth running on time, such as a reminder at a set hour. Its workflow format includes `max-concurrent` (21.2) for runs that must not overlap.

The last block of each kind wins, and the blocks are removed from the prose the person reads. There are six
outcomes. Prose, the choices and an offered run change nothing; a workflow, a schedule and a step correction do.

| In the reply | Means | Checked by | Written by |
|---|---|---|---|
| prose | An answer, an explanation, a question back | — | nowhere |
| a `chief-workflow` block | The **complete** workflow | `checkProposal()` | the page, through the canvas, then the designer's autosave |
| a `chief-schedule` block | One schedule to create, change or delete | `checkScheduleReply()`, `checkSchedule()`, the cron parser | the server, immediately, through the same functions the Schedules page uses |
| a `chief-remember` block | One note of a workflow: new, changed by its `id`, or forgotten | `remember()` in `workflow-notes.ts`: the workflow exists, the note is one of its own | the server, immediately; Undo is in the answer |
| a `chief-run` block (25.3) | A run to **offer**: a workflow and the values the person gave | `readRunBlock()`, then `checkRunReply()`: the workflow exists and is not archived, and it asks for every value given | nobody, until the person presses **Start** on the card. A value still needed opens the start form with the rest filled in. One card starts one run |
| a `chief-options` block | Two to six short choices to offer the person | `readReply()` (truncated to six) | the page, as buttons |
| a `chief-fix` block | A new prompt (and, only when the failure is the model, a model) for one agent step of the **open, stopped** run | `readFixBlock()`, then the same checks as changing the step on the run page | the server, immediately, through `changeStep`. The workflow in the designer is not changed, and the run does not start: the person presses **Resume run #N** on the card, or Resume on the page. The card's **Undo** puts the previous prompt and model back |

**In the designer**, a workflow block is a change to the canvas. chief checks it, notes what differs
(`summarizeChange` → "Added: …", "Renamed to …"), and hands it to the page, which puts it on the canvas only
if the canvas has not been edited by hand in the meantime. The designer's own autosave then stores it, so
there is one way a workflow is written. Each change is listed under the answer with **Undo**.

**Outside the designer**, the same block is a **proposal**: a new workflow, checked against an empty
definition, offered in a card with one sentence per step. **Run it now** (25.4) starts it and keeps it off the
list of workflows; its run has **Keep this workflow**. **Save to my workflows** stores it on the list.
Nothing exists until the person presses one of them. This is the half that was missing until 2026-11-23, when
asking for a workflow from the run list got "chief hasn't given me a format for workflow changes in this
conversation" — true, and useless.

**On a stopped run**, a workflow block that is that run's workflow (its name, or at least half of its steps) is a
**correction** of it (26.16, `repair.ts`), checked against the run's own definition and given its name and the
person's models. Chief compares it with what the run has done. When no completed step changes, the card has
**Resume run #N**: the correction is written onto the run and into the workflow, and the run goes on. When a
completed step has to change, it has **Run again from** that step: a new run that keeps the results before it. If
the workflow has been edited since the run started, only the run is corrected, and a correction that can no longer
be applied is refused with the reason.

**Where files go** (26.18): the bot is told to write relative paths, so that what a run makes lands in the
workflow's own folder, and that a project or document it is given is only read.

**A schedule is not a draft.** It is written by the server inside the same answer, with the workflow's own
inputs checked, so a schedule chief bot writes is exactly one added by hand — and one that would be refused
is refused with the reason, before anything is written. A `delete` carries only an `id`; a schedule is not
recoverable in place, so the answer records what went and what to write to bring it back.

**One correction, not a loop.** If a block is not acceptable, chief sends the reasons back to the same
session and asks for that block again — once. If the corrected block does not come, the reasons are still
kept and shown to the person (`change_error`, `proposal_error`, `schedule_error`, `run_offer_error`), because "nothing was
changed" without a reason is a dead end.

### What a change may not touch

A person chooses three things in the designer from lists the agent CLI owns, and chief bot may not set them,
however it is asked. This is enforced in `checkProposal()`, not only asked for in the prompt:

- `model` — chosen from the CLI's own list;
- `agent` — the agent CLI that runs the step;
- `sandbox` — a check's network, write paths and environment, which the person grants and approves.

A workflow block that introduces any of them as a *new* value is refused with the step named. Writing them
back exactly as they were is allowed. The same rule applies to a proposed new workflow, which is why it can
never create a step with a model already set.

The format between steps is also the agent's job: a placeholder that reads a field its producer's
`output-schema` does not name is refused, so "design the data contract" cannot silently ship a broken
connection.

## What it may reach

chief bot is an **agent**, not a prompt form: it has the CLI's own tools and, optionally, its MCP servers.
What it gets is a setting, and **Answered by …** under the box says which one is in force ("read-only tools in its folder and in Chief's directory, no
MCP servers") beside the folder it works in.

| Setting | Default | Meaning |
|---|---|---|
| `assistant-tools` | `read-only` | `none`; `read-only` (read and search **its folder and Chief's directory**, and query the databases there); `default` (everything the CLI offers, including writing and a shell, anywhere) |
| `assistant-mcp` | `none` | `none`, or `all` — every server the chosen CLI is connected to in that folder |

These are the bot's own limits, and they stay when workflow steps run with the agent CLI's own tools
and full autonomy (18.11): the bot is a part of Chief that reads run records and rewrites workflows, not
a step a person designed, so Chief keeps choosing what it may reach.

The defaults are conservative on purpose. The bot can rewrite the canvas, and a write-capable agent reading
an untrusted file is how a workflow gets rewritten by something it was asked to read. The folder is the
canvas's `base_dir`, else the run's, else chief's workspace.

**Read-only means two places** (18.9, widened for Chief's own directory in 22.2). Before 18.9 it meant
every file on the machine: with its default tools the bot read a file outside its folder and confirmed
that `~/.ssh/config` exists. A run's page hands the bot that run's record, which can hold text other
people wrote in Slack or Jira, so a bot that can read anywhere is one instruction away from reading a
secret into a change it proposes. On Claude Code the reads are held to the folder it is working in
**and** to Chief's directory (`~/.chief`: the database, the logs, the workspace and the desktop app's
files) by path rules. The protected paths of the script sandbox (credentials, the CLIs' own folders)
are still denied where they lie inside an allowed folder. Chief's own state is not: the bot may read
it, which a check or script step still cannot. See
[the adapter notes](adapters/claude-code.md#built-in-tools). The other CLIs cannot limit reading by
path, so for them read-only is what their own read-only mode allows, and Settings says so.

**Querying the database** is one shell command and no others (22.2). Claude Code is allowed
`Bash(<this program> db:*)` — the same program that is serving, subcommand `db` — and `Bash` itself is
not denied, because a deny would outrank the one command. An unmatched shell command is still refused
under `--permission-prompts none`. `chief db "<sql>" [<database>]` opens the file read-only and accepts
one SELECT, WITH, EXPLAIN or describing PRAGMA. The database must be inside Chief's directory; with no
path it is `chief.db`. A statement that writes, attaches another file, or runs a second statement is
refused. The prompt and the allow rule are built from the same command, so they cannot disagree.

**Files the person links** (20.7) are the one exception to "its folder only". **Link a file** under the
question, or `files: [paths]` on `POST /api/assistant`, links files by path to the conversation: each is
resolved (symlinks followed), must be a file of at most 5 MB, at most ten to a question, and is refused in a
protected place (the sandbox's secret paths, shell start-up files and other login items). A file inside
Chief's directory is not one of those places: the bot can already read it. The
prompt names each with its size and says to read it when the question needs it; nothing is copied in. On
Claude Code the read-only scope gains `Read(//<file>)` for exactly those files; the other CLIs read where
their read-only mode lets them and are only told the paths. A link lasts for the conversation: every
question re-reads the conversation's links, leaving out a file that has gone, and their hashes are part of
the session's fingerprint, so a file changed since the last answer starts a fresh session that is told
about it again. Linking is refused when `assistant-tools` is `none`.

**A Claude Code session can become a workflow** (20.5): `chief workflow from-session <session.jsonl>` sends
the bot a condensed session (the person's requests, tool and service names, the first plain words of each
command, the files changed, the closing answer; never tool output or command arguments) in a conversation
of its own, and prints the proposal, which is checked like any other. `--import` imports it unless the name
is taken.

Chief never speaks MCP itself and holds no MCP configuration: the server list is read from the CLI before a
run, and the CLI's own settings decide what it may call.

**Every tool call is recorded**, because a conversation with tools is a run and a run is recorded in full:
the tool's name and input, and its result (capped at 4,000 characters), as `tool` rows in the thread. The
box shows them beside the answer (`assistantActions`), so the bot's actions are visible rather than implied.

## Sessions, memory and compaction

A long conversation must not end because a CLI's context filled up, and the fix cannot be left to the CLI:
Claude Code compacts its own session, but not every CLI does: `cursor-agent`, where this was found, refused
outright once it was full, and nothing says Grok Build (which took its place) behaves otherwise. So chief
measures what it can see and takes over.

**What it measures.** Every answer reports the tokens the CLI read — `input_tokens`, plus the cache reads and
writes, which are input the session carried. The thread's most recent figure is the conversation's size as
the CLI experienced it — not a guess at a model's window, which chief does not know.

**The budget.** `assistant-context-budget`, 100,000 tokens by default (never below 10,000). It is a setting
because the right number depends on the CLI, and a person can move it without a release.

**What happens at the budget**, before the next answer:

1. A separate call, with **no tools and no session**, is given the last 40 exchanges (each clipped) and asked
   for notes to a successor: what the person is doing, what was decided, the facts and identifiers that
   matter, what is still open, what did not work. At most 700 words.
2. The notes are stored on the thread (`assistant__threads.memory`), with the id of the last message they
   cover (`compacted_through`) and when (`compacted_at`).
3. That id is what **retires the session**: a session whose newest message is at or before it is never
   resumed again. A session begun after a compaction resumes normally, which is why this is an id and not a
   flag.
4. The next answer comes from a **fresh** session seeded with the notes, and the answer says so: "Context
   compacted · started from notes (N tokens)". A reply that suddenly comes from a fresh session looks like it
   forgot things unless it says why.

**A session belongs to its conversation.** The answer a question may resume is the last one in the same
thread, so New chat starts a fresh session even when nothing in Chief changed since the last answer
(before 20.5 it could continue the previous conversation's session).

Nothing is thrown away: the messages stay, the notes stay, and the compaction itself is recorded as a `tool`
row with `call: "compaction"` — it was a real invocation with a prompt of its own, and every invocation is
recorded — without being shown as a conversation turn.

**A failed compaction is not a failed answer.** If the notes cannot be written, the question still goes
through on the session it would have used: losing the conversation is worse than a large prompt.

## Threads and the record

The conversation lives in its own `assistant` schema, never in browser storage.

| Table | Holds |
|---|---|
| `assistant__messages` | Every row of every conversation: `user`, `prompt`, `assistant`, `tool` — the question, the exact prompt and command line, each tool call and result, and the answer with its adapter, model, session, usage, cost, whether it continued, the fingerprint, and what it changed |
| `assistant__threads` | One row per conversation: a title taken from its first question (set once, at most 120 characters), the place it belongs to, when it was created and last used, which one is current, and the memory and compaction columns above |

**Each place has its own conversation.** `place` is `today`, `chief` (⌘K), `workflow:<name>` or `run:<id>`. A
run's conversation stays with the run. Anywhere else, one left alone for six hours is over, and the place starts
clean; the old one is in the history.

**A failed run explains itself.** When a run fails for a reason Chief does not know, opening it asks once what went wrong.
That question only reads, with no MCP server, whatever the bot is set to, and nothing in the answer is applied. It can be switched off in Settings › Advanced
(`explain-failures`).

**History is a dropdown.** The clock under the box lists past conversations: pick one to carry on where you left
off (one about a run or a workflow opens on its page), or use its bin to delete that conversation and
everything in it — which asks first, because it cannot be undone. **Start over** starts a fresh thread and keeps the
old one. The typed question is a draft, like every other text field: a reload does not lose it.

**Refine rewrites the question before it is sent.** The sparkle button in the composer sends the typed text
to `POST /api/prompts/refine` with the bot's own CLI and model, and puts the rewritten prompt in the box; the
original is kept behind "Back to my text", also as a draft, so a rewrite is never a loss. It is a separate
call from the answer, and the bot never sees the original unless the person sends it.

The box reaches the rest of chief over HTTP only; it imports no engine code.

| Endpoint | Purpose |
|---|---|
| `GET /api/assistant?place=&run_id=&workflow=` | The conversation, the CLI and model that will answer *this page*, what it may reach, the folder, and the actions taken |
| `POST /api/assistant` | Ask. `{ question, place?, model?, run_id?, workflow?, auto? }` — `workflow` is the workflow on the page; `auto` is a question Chief asked itself, and its answer changes nothing |
| `DELETE /api/assistant/pending?place=` | Stop the answer in flight |
| `GET /api/assistant/threads` | Past conversations |
| `POST /api/assistant/threads` | Start a new one |
| `POST /api/assistant/threads/:id/use` | Continue that one |
| `DELETE /api/assistant/threads/:id` | Delete it and everything in it |

`DELETE /api/assistant` clears everything, and is what an older client's "clear" meant. The command line has
its own path for a run: `chief runs ask <id> "<question>"` (`POST /api/runs/:id/ask`) answers from the run's
record and writes the exchange into **the run's** record, not into a conversation — the same idea, filed
where a run's reader looks for it.

## Which CLI answers

One function answers that question everywhere (`assistantAdapterFor`), so the line under the box cannot name
one CLI while another answers. In order:

1. `assistant-adapter`, when it names a CLI — a decision about the assistant itself wins everywhere;
2. else chief's default (`default-model`, Settings › General), but only if chief may use its CLI — a default that
   names a CLI since switched off fails every question otherwise, so the first enabled CLI is the honest fallback.

The page does not change it (26.6): asking about a run or a workflow is answered by the same model as asking on Today.
The model is `assistant-model` beside its CLI, else the default's own. A step's model is never reused for the bot.

## Failure, and what the person is told

Errors are the CLI's words plus chief's reading of them (`explainAgentError`), because "usage limit" and
"model not in your plan" need different actions:

| What happened | What the answer says |
|---|---|
| A plan or quota refused the request | That it is not something chief can retry; the CLI's own message names the limit, which model is excluded, or when it resets. Choose another model in Settings |
| The model is not on this plan | That the model is not included, and to choose another in Settings |
| The context is too long | To start a fresh chat: the old one stays in the history, and a fresh session gets the last few exchanges |
| The CLI's session no longer exists | Silent recovery: the question is re-asked in a fresh session with the whole context |
| The person pressed Stop | "stopped" — not an error, and the conversation stays |
| The agent returned nothing | "the agent returned nothing" |
| A schedule or workflow was refused | The reason, kept on the answer even when the correction never arrives |

## What it deliberately does not do

- **No model of its own, and no API key.** chief calls no model, which is also why Mastra was considered and
  rejected: it needs a model provider, and giving it one over a CLI would put a second tool loop on top of an
  invisible first one.
- **No background agent.** Nothing runs between questions; closing the page or the browser ends
  nothing that was running, because nothing was.
- **No autonomous change.** A workflow changes only through a block chief checked and the page applied, and
  a schedule only through a block chief checked. The bot cannot edit the database, the files or the CLI's
  configuration.
- **No run of its own.** It offers a run; the button that starts it is the person's (decision 12, 25.3).
- **No MCP configuration.** The servers are the CLI's; chief reads them and holds none of its own.
- **No script files.** It can put a check that runs a script in a workflow, but it cannot create the script. It no longer proposes `script` steps (20.10); it leaves existing ones as they are.
- **No use-case logic.** Nothing in `ask.ts` or `assistant-design.ts` knows what a workflow is for; the
  workflow language, the data contract and the schedule rules are the whole of its domain knowledge.
- **No secrets.** The CLI's authentication stays in the CLI; chief never sees or stores a token.

## Where the code is

| File | What it does |
|---|---|
| `packages/chief/src/ask.ts` | One answer end to end: context, prompt, CLI choice, session and resume, compaction, checking the reply, writing a schedule, the record |
| `packages/chief/src/assistant-design.ts` | The prompts and the three blocks; the canvas description; `checkProposal` and `summarizeChange` |
| `packages/chief/src/server/app.ts` | The `/api/assistant` endpoints, `/api/runs/:id/ask`, and the settings the page reads |
| `packages/web/src/assistant.tsx` | The box and the ⌘K dialog: turns, actions, changes with Undo, proposals, history, Stop, the Refine button |
| `packages/web/src/pages/settings.tsx` | Settings › Advanced › When you ask Chief: model, reach, MCP, compaction budget |
| `packages/chief/src/store/store.ts` | The `assistant` schema's reads and writes, including the thread memory and its token figure |
| `packages/chief/src/store/migrations/005-assistant.sql`, `006-assistant-threads.sql`, `009-assistant-memory.sql`, `021-assistant-place.sql` | The tables, the threads, the compaction columns, the place |

## Reading further

- [README › chief bot](../README.md#chief-bot) — what it is like to use, in a page.
- [docs/workflow-guide.md](workflow-guide.md) — the workflow language and the data contract it writes against.
- [AGENTS.md](../AGENTS.md) — the rules every part of chief keeps, including "every run is recorded in full".
- The development plan's reasoning, task by task: 9.62 (answer about a run), 9.64 (the panel), 9.65 (builds
  the canvas), 9.66 (the data contract), 15.32 and 15.106 (schedules), 15.69 (an agent, not a prompt form),
  15.87 (configured in Settings), 15.98 (compaction), 15.115 (a workflow from anywhere, and a thin request
  gets questions).
