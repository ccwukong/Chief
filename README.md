<p align="center">
  <img src="packages/web/public/logo.svg" alt="Chief logo" width="96" height="96">
</p>

# Chief

[![ci](https://github.com/ccwukong/chief/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ccwukong/chief/actions/workflows/ci.yml) [![desktop](https://github.com/ccwukong/chief/actions/workflows/desktop.yml/badge.svg?branch=main)](https://github.com/ccwukong/chief/actions/workflows/desktop.yml) [![downloads](https://github.com/ccwukong/chief/actions/workflows/downloads.yml/badge.svg)](https://github.com/ccwukong/chief/actions/workflows/downloads.yml)

**Automate any workflow with your own AI agents.**

Stop repeating the same prompts every day. **Chief** turns the AI agent subscriptions you already
pay for — **Claude Code**, **Codex**, **Grok Build**, **Antigravity** or **OpenCode** —
into repeatable, scheduled workflows that run locally on your machine and pause at human-in-the-loop
gates for your approval before acting. No cloud account, no extra API keys, no telemetry.

<p align="center">
  <sub><b>WORKS WITH</b></sub><br>
  <img src="docs/logos/claude.svg" width="18" height="18" alt="Claude Code"> <b>Claude Code</b>
  &nbsp;·&nbsp; <picture><source media="(prefers-color-scheme: dark)" srcset="docs/logos/openai-white.svg"><img src="docs/logos/openai-black.svg" width="18" height="18" alt="OpenAI, which makes Codex"></picture> <b>Codex</b>
  &nbsp;·&nbsp; <b>Grok Build</b>
  &nbsp;·&nbsp; <img src="docs/logos/antigravity.svg" width="18" height="18" alt="Antigravity"> <b>Antigravity</b>
  &nbsp;·&nbsp; <img src="docs/logos/opencode.svg" width="18" height="18" alt="OpenCode"> <b>OpenCode</b>
</p>

The marks above are the vendors' own, shown to say which CLIs Chief drives — see
[docs/logos](docs/logos/readme.md) for where each came from, and why Codex and Antigravity have none.

![Chief demo: ask for this week's update in one sentence, start the run Chief bot offers, answer its Human-in-the-Loop Gate, read the result and put it on a schedule](docs/screenshots/chief-demo.gif)

### What you can automate

Anything you normally do in a multi-step back-and-forth with an AI agent can be wired into a
workflow, run on a schedule, and paused for your say before anything leaves your machine:

- **Daily Slack & inbox triage** — Every morning at 9am, scan unread Slack threads or emails, pause at a gate so you pick which ones deserve a reply, then draft responses ready to send.
- **Release notes & PR summaries** — Collect merged pull requests since the last tag, run local checks, draft the changelog, and ask for your sign-off before publishing.
- **Multi-agent research & specs** — Mix and match subscriptions in one pipeline: let one agent gather codebase context or docs, another draft a spec or weekly brief, and review before saving.
- **Issue triage & bug investigation** — Pull new GitHub or Jira tickets on a schedule, inspect each one in parallel against your local repo, and queue proposed fixes for your approval.

Describe the workflow to **Chief bot** or draw it as a graph of steps. Chief runs each step with the
agent CLI you already use (Claude Code, Antigravity or OpenCode; Codex and Grok Build
experimentally), waits at the points where you want a say, records everything that was sent and
received, and tracks what each step cost. A step is whatever agent CLI
you point it at: the five adapters today are coding agents, and another adapter
needs nothing in the engine.

- **Chief owns** the workflow, the run, a full record of every run, the questions to you (gates),
  token and cost accounting, and pause, resume and cancel.
- **The agent CLI owns** model access, connections to other services through MCP servers (Slack,
  GitHub, Jira, Google Drive, …), its built-in tools and the rules about them. Chief has no MCP or tool
  configuration of its own: it uses what your CLI is set up with, tells the CLI which MCP servers a step
  may use, and runs it with full autonomy or with the CLI's own rules (Settings › General).
- **Everything is local.** One process and one SQLite file. No cloud service, no account.

| Today | A workflow in plain words |
|---|---|
| [![Today: a box to say what you want done, a question waiting for an answer, results ready to read, and what runs next](docs/screenshots/today.png)](docs/screenshots/today.png) | [![A workflow's page: what it does step by step in sentences, what it asks for, how it went last time and when it runs next](docs/screenshots/workflow.png)](docs/screenshots/workflow.png) |

| Design a workflow | Answer a gate while it runs |
|---|---|
| [![The designer: building blocks on the left, the workflow as a graph, the selected step's settings on the right, and the agent CLI a step chose on its corner](docs/screenshots/designer.png)](docs/screenshots/designer.png) | [![A run waiting at a gate: the form to pick tasks is at the top of the page](docs/screenshots/run-gate.png)](docs/screenshots/run-gate.png) |
| **Schedules** | **Settings** |
| [![The schedules: a workflow, its cron expression in words, when it last and next runs, and a switch](docs/screenshots/schedules.png)](docs/screenshots/schedules.png) | [![Settings: the agent CLIs as cards with a switch each, and their paths found for you](docs/screenshots/settings.png)](docs/screenshots/settings.png) |
| **Import a template** | **What a workflow remembers** |
| [![The Import dialog: the workflow templates listed by category, each with what it does, and a button to load the chosen one onto the canvas](docs/screenshots/templates.png)](docs/screenshots/templates.png) | [![A workflow's page: what it does, a box to change it, and the notes every run is given](docs/screenshots/remembers.png)](docs/screenshots/remembers.png) |

## Contents

- [Quick start](#quick-start)
- [The desktop app (macOS)](#the-desktop-app-macos)
- [Chief bot](#chief-bot)
- [How a workflow is built](#how-a-workflow-is-built)
- [Workflow templates](#workflow-templates)
- [The web UI](#the-web-ui)
- [The command line (in progress)](#the-command-line-in-progress)
- [Where Chief keeps things](#where-chief-keeps-things)
- [MCP servers](#mcp-servers)
- [Troubleshooting a run](#troubleshooting-a-run)
- [Safety model](#safety-model)
- [Limits worth knowing](#limits-worth-knowing)
- [Development](#development)
- [Changelog](#changelog)
- [License](#license)

## Quick start

You need:

- macOS. Chief is built for macOS only: check steps run in macOS's own sandbox.
- [Node](https://nodejs.org) 22.18 or newer (Chief runs TypeScript directly and uses the built-in `node:sqlite`).
- At least one agent CLI, logged in, with the MCP servers you want to use: Claude Code 2.1.300 or
  newer (the default), Antigravity (`agy`), OpenCode, Codex or Grok Build
  (`grok`). Pick the
  model everything runs on in Settings › General; **Runs with** beside a workflow's Run button, or a
  single step, can choose another.

```sh
npm install
npm run build:web            # builds the web UI once
npm run chief doctor         # checks the agent CLIs, the database and the sandbox
npm run chief serve          # the web UI on http://127.0.0.1:8080, opened in your browser
```

`npm run chief <command>` runs the CLI from this checkout. To get a `chief` command of your own, build
the bundle once and install it:

```sh
npm run build                # dist/chief.mjs, the web UI inside it
npm run install:cli          # writes ~/.local/bin/chief, and says if that is not on your PATH
```

Then `chief <command>` works from any directory — `chief runs list`, `chief serve`, and so on. The
rest of this page writes `chief` for that installed command; from a checkout without it, use
`npm run chief <command>` instead. `npm run install:cli -- --dir ~/bin` installs it somewhere else.

Open <http://127.0.0.1:8080>: on a fresh install, Chief seeds a ready-to-run sample workflow
(`trip-planner`, with a pre-filled sample input data set and zero MCP setup required) so you can try
a full run — including an interactive human gate — right away, or delete it anytime. To build your
own, go to **Workflows**, press **New workflow** and give it a name, then drag an **Agent** block
onto the canvas and type what it should do. Add a **Gate** after it if you want to be asked
something, connect the blocks, and press **Run**.

To start from an example instead:

```sh
npm run chief workflow import examples/daily-slack.yaml
npm run chief run daily-slack
```

`npm run build` makes one bundle at `dist/chief.mjs`, with the web UI inside it and the SQL migrations
beside it in `dist/migrations/`. Run it with `node dist/chief.mjs <command>`, or run
`npm run install:cli` once to get a `chief` command (see **Quick start**). The bundle is the thing that
gets installed — not the TypeScript source, which only runs because this project's Node erases types in
place.

## The desktop app (macOS)

There is a one-page site with the screenshots and the download:
**<https://runchief.dev>**. It lives in its own repository,
[ccwukong/chief-site](https://github.com/ccwukong/chief-site), which builds it from this one — the
version, the newest `.dmg`, the logos and the screenshots here — and deploys it to Cloudflare Pages.

The same Chief in a window of its own, for people who would rather not open a terminal. It is not a
second implementation: the app starts the same server `chief serve` runs, on the Node that comes with
Electron, and shows the web UI in a window. You do not need Node installed to use it (a check that runs
a JavaScript or TypeScript script still calls `node` from your PATH).

**Install.** Download the newest `chief-<version>-apple-silicon.dmg` from the
[releases page](https://github.com/ccwukong/chief/releases) (Apple silicon), with its `.sha256` beside
it. Each release is one version, named for it — `chief-0.2.0-apple-silicon.dmg` — and it is published
automatically when the version in `packages/desktop/package.json` goes up on `main`; raising the
version is the decision to ship, so a README fix or a refactor ships no new build. Open the file: the
installer window says **Chief — drag to Applications**, shows **Chief** on the left and an **Applications**
shortcut on the right, and draws the sentence and an arrow behind them — drag Chief onto the shortcut.
The app is **not signed or notarized** (that needs an Apple
Developer account, backlog B.8), so the first time macOS blocks it with *"Apple could not verify 'Chief'
is free of malware that may harm your Mac"*. That warning is expected: it says Apple has not checked
the app, not that anything is wrong with it. Allow it once, without a terminal:

1. Open the app and let it be blocked, then click **Done**.
2. **System Settings → Privacy & Security**, scroll to **Security**, and click **Open Anyway** beside
   Chief. The button is there for about an hour after the attempt, and macOS then remembers this copy
   of the app.
3. Confirm with your password or Touch ID, then **Open**.

On macOS 15 and later, right-clicking the app and choosing **Open** no longer bypasses this — the
Settings step above is the only way through. If you would rather use a terminal, it is one line:

```sh
xattr -dr com.apple.quarantine /Applications/Chief.app
```

Or skip both: the installer script downloads the release with `curl` and copies it into place, which
leaves no quarantine flag to clear (the flag is only ever set by the app that downloads a file, and
`curl` does not set it):

```sh
curl -fsSL https://raw.githubusercontent.com/ccwukong/chief/main/scripts/install-app.sh | sh
```

An app you build yourself (below) does not carry the flag and opens at once.

- **The same data as the command line.** It reads `~/.chief`, so `chief serve` in a terminal and the
  app show the same workflows and runs. Run one of them at a time if you use schedules: each has its own
  scheduler. Its own log is `~/.chief/logs/chief.log` (menu
  **Help → Reveal Log in Finder**), and **Help → Copy Diagnostics** puts the versions, the paths and
  the page on show on the clipboard for a bug report.
- **Your agent CLIs are found for you.** Settings › Agent CLIs shows each one as a card: whether
  Chief found it, its version, and a switch. The path is filled in when Chief finds the program, so
  there is nothing to type; the field is only there to correct a path or to point at a CLI that was
  not found. A switch that is off removes the CLI from every picker, so a company CLI on a personal
  machine is never offered by accident. (The app also asks your login shell for its environment once,
  so a CLI installed through your shell profile is found when the app is opened from the Finder.)
- **Schedules fire while Chief runs, and Chief keeps running.** Closing the window does not quit: the
  app stays in the Dock with its server, its schedules and its runs alive until you quit it (⌘Q, or
  right-click the Dock icon). A run in progress keeps going with no window open; reopening from the
  Dock shows the same page. Quitting asks first when a run is in flight.
- **The web version is unchanged.** `chief serve` and the browser work exactly as before. A run belongs
  to the server, not to the tab: closing the tab never stops one, and while `chief serve` runs the
  server notifies you when a gate is waiting.
- **It tells you when there is a newer version.** On launch the app asks GitHub for the newest release
  — the one request it makes on its own — and offers it: **Download and Open** fetches the `.dmg` into
  Downloads and opens the installer, so updating is the same drag onto Applications as the first
  install. There is no silent self-replacement: macOS only lets a signed, notarized app update itself,
  and Chief is neither. **Check for Updates…** in the Chief menu asks again at any time, and
  `CHIEF_NO_UPDATE_CHECK=1` stops the launch check. Your workflows, runs and settings are in
  `~/.chief` and are untouched by an update.

To build the app and the `.dmg` yourself:

```sh
npm install
npm run build:desktop     # dist/Chief.app and dist/chief.dmg
```

See [docs/desktop.md](docs/desktop.md) for what the build does.

## Chief bot

**Talk to it and a workflow appears.** There is no Chief bot page to go to: the box on Today, on a
workflow's page and on a run is where you ask, and the answer comes back right there. Anywhere else, press ⌘K.
Say what the workflow should do — "collect what shipped this week, draft a
review, let me approve it before it goes out" — and it answers and builds it: the steps, their prompts
and the arrows appear as you talk, so there is nothing to drag around. When a choice is
open it offers a few options to pick from, and you can always type your own instead.

**A failed run says what went wrong.** When Chief cannot tell by itself, the run's page explains it without being
asked, and **Fix it for me** corrects it. On a run's page, "what went wrong, and what should I do next?" is answered
from that run's own record: the step, the error, the cause in a few lines, and the next move. Elsewhere
it knows your workflows, the recent runs and the gates waiting for you ("which runs failed, and why?",
"what is waiting for me?"). Also on the command line: `chief runs ask <id> "<question>"`.

Ask for something one of your workflows does and it offers that run, with the values you gave filled in and a **Start**
button. Ask for something new and it puts a workflow together, which you can run once and keep only if it was good.

It **starts nothing by itself and changes nothing during a run**: it writes workflows and their schedules before a run
and reads records after one. It can look at the code too — read and search by default, and optionally the
CLI's MCP servers, both in Settings › Advanced — because "why is this step failing?" is a question about
the repository the step runs in. Every change it makes to a workflow is listed under its answer with Undo.

The design — one CLI process per question, what it is given, the blocks it may return, how a long
conversation is compacted, and what it deliberately does not have — is in
[docs/chief-bot.md](docs/chief-bot.md).

**A long conversation does not run out of room.** Chief does not keep an agent running — each question is
one CLI process, and a follow-up continues the CLI's session — so the conversation's context belongs to the
CLI. Past a budget (Settings › Advanced, 100k tokens by default, measured from the tokens the CLI reports
reading), Chief has the conversation written down as notes, starts a fresh session with them, and says on
that answer that it compacted. Nothing is lost: the notes stay with the conversation.

**Files can be linked.** **Link a file** under the question box takes a path; the bot may read that file
for the rest of the conversation (Claude Code gets a read rule for exactly that file) and is told it is
there. Keys, tokens, shell start-up files and Chief's own data are refused. A Claude Code session can
also become a workflow: `chief workflow from-session <session.jsonl>`.

**Its conversations are kept, and one can be thrown away.** Each page keeps its own conversation. The clock under the box lists past
ones: pick one to carry on where you left off, and each row has
a bin that deletes that conversation and everything in it, after asking. **Start over** starts a fresh one and
keeps the old.

A schedule is part of authoring too, and it needs no form: "run this every weekday at 9am" adds one,
"pause it" or "make it 6pm instead" changes it, and "remove #3" deletes it — quote the number the
Schedules page shows and it knows which one you mean. The JSON inputs a run needs are part of the
sentence: "every weekday at 10am for the payments team" writes `{"team": "payments"}` with the
schedule. Chief checks the expression and the workflow's inputs with the same check the Schedules form
gets, and writes it the same way, so a schedule it wrote behaves exactly like one added by hand — and
one that would be refused is refused with the reason, before anything is written.

![Chief bot building a workflow: the conversation under the canvas, the steps it made above it](docs/screenshots/chief-bot.png)

## How a workflow is built

| Concept | What it is |
|---|---|
| **Workflow** | Steps (nodes) and the arrows between them: a graph without cycles. Stored as YAML or JSON |
| **Inputs** | Values a workflow is given when it runs, used in prompts as `{{inputs.params.prlink}}` (any depth). A workflow can hold defaults (`inputs`) and declare labelled fields (`input-fields`) so the UI asks for them as a form alongside JSON. Reusable **input data sets** can be prepared ahead of time on the Runs page |
| **Agent step** | Runs the agent CLI with your prompt. Each step is its own session; it is given the results of the steps before it |
| **Check step** | Runs one command, or a script of yours, in a sandbox; its exit code is the result (`passed`) and JSON it prints is `value`, so a fact decides — tests pass, a build works |
| **Gate** | The run waits for you. Either describe in plain words what you want to be asked (`ask`: a form is worked out from your instruction and the earlier results), or use a fixed form: pick from a list, approve, or type feedback |
| **For each** | Repeats a step for every item of a list (it was called `map`, which still works) |
| **Loop** | Repeats a few steps until a result is good: a draft you send back until you approve it |
| **Wait** | Holds the run until something has happened outside Chief, by checking on a timer: a reply, a status, an approval. The run costs nothing in between |
| **Workflow step** | Runs another workflow as one step, as a run of its own. A long process is a few small workflows |
| **Trigger** | A command the workflow runs on an interval that lists new work; each new item starts a run |
| **Window** | The days and hours a step may start; outside them the run waits |
| **Run** | One execution of a workflow. It can be paused, resumed and cancelled |
| **Side effect** | A write a step reports (a comment posted, a document created), kept in the run's record |
| **Run record** | Everything a run sent and received, in order. Kept for every run |

Three things that are easy to get wrong:

- **A step cannot ask you anything while it works.** Only a gate can. If you want to choose
  between options, put an `ask` gate after the step that produces them.
- **A step knows only the results of the steps directly before it**, unless you set it to know all
  earlier steps. A gate's result is your answer.
- **There is no task database to set up.** Chief stores every step's result and passes it on.

Writing workflows is covered in [docs/workflow-guide.md](docs/workflow-guide.md). Two examples show steps
that are not about code: `watchlist` (what changed since the previous run, with `{{last-run…}}`) and
`stack-evaluation` (a decision record kept as files, then a check that it is complete). Examples ship in
[examples/](examples/). Three are a daily triage and differ only in where they start (Slack, GitHub,
Jira). Four more are one long process cut into workflows — one feature's requirements reviewed with
their author until signed off, then planned on a Jira board as an epic, stories and subtasks, revised
with the team and estimated (`feature-to-jira`, also in the
[templates repository](https://github.com/ccwukong/chief-workflow-templates)); a ticket built into a
pull request in its own copy of the repository (`build-ticket`); a pull request reviewed and fixed in
rounds, merged and closed (`review-pr`); and a scheduled workflow that picks up whatever is waiting
for review (`review-board`). They use only general steps (loop, wait, workflow, `when`, `repo`), so the same
shape fits other processes. Against real services so far: the three daily triages and
`feature-to-jira` (as templates, up to the gate before their first write), and `review-board` (against
a real Jira project, with a stand-in for the reviews it starts, which found and fixed its once-only
key). `build-ticket` and `review-pr` write to a Jira ticket and have not run for real yet, so read the
prompts and set `repo.path` before trusting them.

## Workflow templates

Ready-made workflows are in a public repository,
**[chief-workflow-templates](https://github.com/ccwukong/chief-workflow-templates)**, in folders by
category: Productivity, Engineering, Education, Lifestyle and Research. Each template has its workflow
file, a README that says what it does, what it needs and who supports it, and a changelog.

To use one, in **Workflows › Advanced** choose **Import**: the dialog opens on **From templates** and lists every
template in the repository by category, with what each does. Pick one and choose **Load onto the
canvas**. The workflow is shown on the canvas before anything is saved. The
**YAML** tab is the other way in: an editor with syntax colours, for a workflow you paste or write. From
the command line: `chief workflow import <link-or-file>`, where a GitHub page link to the file works as
well as its raw link.

Anyone can add a template by pull request, and each one is reviewed before it is merged; the
repository's [CONTRIBUTING.md](https://github.com/ccwukong/chief-workflow-templates/blob/main/CONTRIBUTING.md)
has the standard. Templates are made by the community: read one before you run it — its prompts, the
services each step may use, any script — because using it is your own responsibility
([disclaimer](https://github.com/ccwukong/chief-workflow-templates/blob/main/DISCLAIMER.md)).

## The web UI

`chief serve` starts it on <http://127.0.0.1:8080> (`--port n` for another port) and opens that page in your default browser (`--no-open` to skip; `CHIEF_BROWSER=<command>` to open it with another program).

- **Today** is the page Chief opens on. Say what you want in the box: a workflow that matches is offered as you
  type, with **Run**, and Enter asks Chief bot, which offers a run or puts a workflow together. Under it are the
  questions waiting for you, the newest results, what runs next, and your workflows.
- **Run** starts a workflow that asks for nothing at once. Otherwise one form opens with the defaults filled in.
- **A run** opens on its question or its result. The inputs, the diagram, the steps and the replay are under
  **How it ran**. A finished run can be put on a schedule there, in days and a time.
- **Workflows** is one page with four views, as tabs: **Overview**, **Runs**, **Schedules** and **Advanced**.
- **Overview** describes each workflow in words: what it does step by step, what it asks you for, how it went last
  time and when it runs next.
- **Advanced** is the canvas. The bar at the top picks an existing workflow, runs it (**Run**), imports or exports
  it as YAML, makes a new one (**New workflow** opens a resizable panel from the right) or copies the open one
  (**Clone**). The panel on the right (also horizontally resizable) has two tabs: the open workflow's settings and its declared input fields (plus a JSON view of defaults), and
  the selected step. On a laptop-sized window the designer makes room for the canvas by itself: the
  sidebar and the blocks shrink to slim rails and the panel appears when a step is selected. Drag blocks onto the
  canvas and connect them. Arrows show the order. The model and
  the MCP servers of a step are picked from what your agent CLI offers. **Refine** under a prompt
  asks the CLI to rewrite what you typed more clearly; you can go back to your own text. **Clone**
  copies the open workflow under a new name, so a small variation needs no dragging: rename the copy
  by typing a name, then change what differs. When a workflow is finished, the foot of its settings
  tab has **Archive** and **Delete**: archive hides it from every list and stops its schedules while
  keeping its runs, and it waits under **Archived** in the workflow picker; delete is offered only for
  a workflow nothing has run from, because a run is the record of what happened. Its runs, schedules and script approvals are not
  copied. A step can also use a different agent CLI from the rest of the workflow (personal
  subscription for one step, work for the next); it then shows that CLI on the canvas. See
  ["One workflow, several agent CLIs"](docs/workflow-guide.md#one-workflow-several-agent-clis).
- **Runs.** A collapsible **Workflows** column on the left filters the page by workflow (with counts
  and quick links to open a workflow in the designer or create a new one). The page has two tabs:
  **Runs** (the default) and **Input data**. Under **Input data**, you prepare named **input data
  sets** for a workflow over time in a horizontally resizable right side-panel with a **Form | JSON**
  switch: a new set starts empty and stores nothing until you press **Save data set**, after which
  edits save themselves and the action becomes **Start run**, available once every field has a value in
  the set (the workflow's own default does not count). Under **Runs**, click a run in the list and it opens in a horizontally resizable panel
  beside the list, so the list stays: another row or the arrow keys change the run, Escape closes it,
  and **Open full page** shows the run alone. **Run again** on a run starts a new run of the same
  workflow with the same inputs, for the next round of something like a pull request review. The run
  page shows the run on the workflow's diagram, each step coloured by its status and the step in
  progress pulsing; click a step to open it. Below, the steps are **tabs**: one step's prompt, result
  and anything else it wrote at a time, with its status on the tab, so a ten-step workflow is a row of
  tabs rather than a page of scrolling. The step that is waiting for an answer is the tab that is open,
  and if you are reading another one, a line above says where the question is and takes you to it. A
  gate is answered inside the step that waits. One **record** follows the steps: every message and
  every event Chief itself reported, in one list you can step through. Finished runs can be deleted
  with the bin in their header, and each row of the list has one too.
- **When a step fails**, for example because what it read did not fit in the model's context
  window, open it, pick another model or rewrite its prompt, and press **Resume**. Completed steps
  keep their results: only that step and the ones after it run again. Steps that have not started
  yet are listed under the others and can be changed the same way. Changes apply to that run only.
  If you fix the step in the designer instead, the run page says so and **Resume** uses the fixed
  version for the steps that have not completed.
  A step that stops to ask you something it cannot resolve can be changed the same way instead of
  answered, and a prompt you already fixed in the designer can be pulled into the run.
- **Chief bot.** On the page you are on, or ⌘K: see [Chief bot](#chief-bot) above.
- **Schedules.** Every cron schedule with the workflow it starts, what its expression means, when it
  last fired and when it fires next, and its inputs. The expression and the inputs are **edited in
  place**: click either, change it, and it saves when you leave the field (Enter saves, Escape puts
  back what is stored) — no Save button, as everywhere. Each row carries its **number** (`#3`), which
  is what you quote when you ask Chief bot to change it: "move #3 to 18:00", "pause #3", "remove #3".
  A pause/play glyph switches one on and off, and a bin removes it after asking. Above the form the
  page says you can do all of this in a sentence, with **Say it in words** to do it.
  Schedules fire while Chief is running (see the desktop app above; with the CLI it is `chief serve`).
- **Replay.** Every message of a run, in order, for finding out what happened.
- **Settings.** **General** has the model everything runs on, chosen by name from all your agent CLIs,
  what takes over when it is refused, and what steps may do. The rest can stay as it is:
  **Appearance**, **Agent CLIs** (each with a switch, and its path found for you), **MCP servers**, and
  **Advanced** (what Chief may reach when you ask it something, limits, folders). Everything saves itself — there is no Save button anywhere in the app.
- **Notifications.** The bell in the top right corner shows how many gates are waiting for you and
  lists them; each one opens its run.

![The run list: start a run, see every run with its status, delete finished ones](docs/screenshots/runs.png)

**Removing something is always the same bin.** A run, a schedule, a step, a connection, a workflow,
a conversation: a small bin glyph, grey until you hover it, with the weight in the confirmation that
names what goes. A filled red bar is never how Chief asks to delete — the control that removes
something should not be the loudest thing on a page about reading it.

A run open in the panel over the list, in the dark theme:

![A run opened in a panel over the run list, in the dark theme: the diagram above the steps](docs/screenshots/run-dark.png)

The screenshots use made-up data. `node e2e/tools/take-screenshots.mjs` takes them again from a
throw-away Chief with the example workflow and stand-in agent CLIs.

Every edit to an existing workflow, setting, schedule or input data set saves itself — there are no
Save buttons for edits (the one deliberate exception is creating a brand-new input data set, which
uses **Save data set** so an unsaved form is not stored until you choose to save it). Anything you are
typing survives a page refresh. In the designer a change is stored at once and becomes the workflow as
soon as what is on the canvas is valid; until then the last valid version is the one that runs.

While the server runs it prints a log in its terminal: requests that change something or fail,
runs and steps as they start, finish or fail, gates waiting for you, and each time it reads the
MCP servers. `CHIEF_LOG=debug chief serve` also shows every request the page makes.

## The command line (in progress)

The examples below use `chief` as an installed command (`npm run install:cli`, see **Quick start**).
From a checkout without it, every one works as `npm run chief <command>` — `npm run chief runs show 1`.

```sh
chief doctor                                   # checks the CLIs, the database and the sandbox
chief mcp list                                 # the MCP servers your agent CLI has in this folder
chief workflow import examples/daily-slack.yaml
chief run daily-slack                          # runs until the first gate
chief gate list                                # what is waiting for you
chief gate show 1
chief gate answer 1 '{"mode":"one-by-one","selected":[0,2]}'
chief gate answer 2 '{"approved":true}'          # an approve gate; or chief gate approve 2
chief runs show 1                              # steps, tokens, cost, side effects
chief runs replay 1                            # everything that was sent and received, in order
```

| Command | Purpose |
|---|---|
| `chief doctor` | Check agent CLIs, database, sandbox |
| `chief mcp list [--workflow <name>] [--cached]` | The MCP servers your agent CLI has right now, in this folder or a workflow's |
| `chief workflow import` / `export` / `validate` / `list` / `approve` / `rm` | Manage workflow definitions; `import` takes a file or an `https` link (a [template](#workflow-templates)) |
| `chief workflow cost <name>` | What it costs per run and per step: the median and range of its own completed runs |
| `chief workflow clone <name> [<new-name>]` | Copy a workflow under a new name (default `<name>-copy`), without its runs, schedules or script approvals |
| `chief workflow from-session <session.jsonl> [--import]` | Chief bot proposes a workflow from a Claude Code session; printed, imported only with `--import` |
| `chief trigger <workflow>` | Check a workflow's trigger once and start a run for each new item |
| `chief run <workflow>` | Start a run (`--input k=v`, `--input a.b=v` for a nested value, `--inputs-json`, `--warn-usd`, `--max-usd`) |
| `chief runs list [--workflow <name>] [--limit n] [--offset n]` / `show <id>` / `tail <id> [--follow]` | Inspect runs and their event log |
| `chief runs replay <id> [--node <id>] [--full]` | Play back the full record of a run (nothing is executed again) |
| `chief runs rerun <id>` | Run a run again: a new run of its workflow with the inputs that run ran with |
| `chief runs rm <id...>` | Delete finished runs and everything recorded for them |
| `chief runs open <id>` | Open a run's copy of the repository in your editor, to fix what a failed step could not before `chief resume` |
| `chief runs set-model <run> <step> <model\|default>` | Change a step's model for this run while it is stopped, then `chief resume` |
| `chief runs set-prompt <run> <step> <text\|file>` | Change a step's prompt for this run while it is stopped, then `chief resume` |
| `chief models [--adapter a]` | The models the agent CLI offers |
| `chief pause` / `resume` / `cancel <id>` | Control a run. Resuming a failed run tries its failed steps again |
| `chief gate list` / `show` / `answer` / `approve` / `reject` | Answer gates |
| `chief gate check <id>` | Look once for the answer of an approver elsewhere (a GitHub review, or your own command) |
| `chief schedule add` / `list` / `set` / `rm` / `enable` / `disable` | Cron schedules, without the app (the **Schedules** page does the same; they fire while `chief serve` runs). A new schedule runs once for a time missed while the Mac slept (`--missed skip` lets it pass) |
| `chief settings get` / `set` | Settings such as `default-budget`, `claude-code.path`, `notify`, `notify-command` |
| `chief notify` / `approve` / `test` | The notification command: its state, its approval once read, a test event |
| `chief mcp presets [--adapter <cli>]` | Recommended MCP servers: each one's command or config snippet, printed for you to run |
| `chief serve [--port n] [--no-open]` | HTTP API, web UI and scheduler on 127.0.0.1 (port 8080 by default); opens the web UI in the browser unless `--no-open` |
| `chief service install` / `uninstall` / `status` | Start `chief serve` at login and keep it running (a launchd agent), for schedules, triggers and waits with no window open |

Add `--json` to any command for machine-readable output. Exit codes of `chief run`, `chief resume`
and `chief gate answer`: 0 when the run completed or is waiting, 1 when it failed, 2 when it was
cancelled.

## Where Chief keeps things

Everything Chief persists is in `~/.chief/`, outside any code checkout — the same idea as `~/.claude` or
`~/.codex`.

```
~/.chief/
  state/chief.db            all state: workflows, runs, the full record, gates, settings, drafts
  state/runs/               scratch folders of script steps
  workspace/<workflow>/     the folder each workflow's steps run in
  logs/chief.log            the desktop app's log of its server (the app only)
  desktop/                  Electron's own profile: cache and cookies (the app only)
```

- Cloning, moving or deleting the checkout never touches your workflows. Nothing a run writes can end
  up inside the repository.
- The desktop application uses the same folder, so it lists the same workflows and runs as `chief serve`.
- `CHIEF_HOME` points Chief at another state folder; its workflow folders are then next to it.
- A workflow can name its own working directory, and the Workspace directory setting changes where new
  workflows get theirs.
- **Back it up if you care about the history.** Nothing else holds it, and deleting `~/.chief` deletes
  every workflow and run. `chief doctor` prints the path in use.
- The database has one schema per feature (workflow, run, input_set, agent, assistant, system, draft).

## MCP servers

Chief does not configure MCP servers. Add them, remove them and sign in to them in the agent CLI
itself (Claude Code: `claude mcp` or the connector settings of your claude.ai account; Antigravity:
`agy mcp`; OpenCode: `opencode mcp` or its `opencode.json`; Codex: its `config.toml`; Grok Build:
`grok mcp` or `~/.grok/config.toml`).

- **Recommended servers** (21.4): Settings › MCP servers › **Show them** lists a few common ones —
  Brave Search, Chrome DevTools, GitHub, Fetch — from the
  [templates repository](https://github.com/ccwukong/chief-workflow-templates), so the list changes without
  a Chief release. Pick one and a side panel asks only for what it needs (an API key in a masked field),
  shows the exact command that will run, with the key as dots, and **Add** runs the CLI's own `mcp add`.
  The key goes into that command and nowhere else: Chief keeps no copy. A CLI with no `mcp add` gets the
  snippet for its own file instead. `chief mcp presets [--adapter <cli>]` prints the same commands and
  snippets for you to run, and runs nothing.
- Before every run and every resume, Chief asks the CLI which servers it has and whether each is
  connected. For Claude Code this takes about two seconds.
- **The servers depend on the folder the agent runs in**: the workflow's working directory, or a
  step's own `cwd`. Claude Code's local-scope servers apply only to the exact folder they were added
  in, and a `.mcp.json` applies to its folder and those below it. Chief asks the CLI in that folder,
  so a server you add for a workflow's folder (`cd <folder> && claude mcp add …`) is offered for that
  workflow only. A server added in Chief's Settings is added with `--scope user`, so every workflow can use it. The designer says which folder its list is for.
- By default an agent step may use every server the CLI is connected to, and the agent decides
  which ones a task needs. There is nothing to set up.
- A step can be restricted with `mcp:` to some servers (by the short name `chief mcp list` shows,
  such as `slack`, a unique prefix of it, or the CLI's own name) or to none (`mcp: []`). Do that
  for steps that must not be able to touch certain services, or to lower cost.
- If the CLI does not have a server a step names, or is not connected to it, the run does not
  start and you get that as the error, for example
  `claude-code is not connected to MCP server "claude.ai Notion": it needs authentication`.
- If a server stops working while a step runs, the step fails with the error the agent got. Fix
  the connection, then resume the run.

## Troubleshooting a run

Every run is recorded in full, as it happens: the exact prompt and command line sent to the agent
CLI, every reply, every tool call with its input and result, the stdin, stdout, stderr and exit
code of scripts, gate questions and your answers, status changes and errors.

- `chief runs replay <id>`, or the Replay section of a run in the web UI, plays that record back
  in order.
- On the run page, open a step to read its full prompt and result. Markdown is shown formatted,
  with a switch to the raw text. JSON results are shown parsed (field names beside values, text with
  its real line breaks, links clickable), with a switch to the JSON text.
- The terminal of `chief serve` shows steps failing as they fail, with the error.

The record contains whatever the agents read (for example Slack messages). It stays in
`~/.chief/state/chief.db` on your machine.

## Safety model

- **A step runs with full autonomy by default.** Its built-in tools and permission rules are the agent
  CLI's own, set up in that CLI, and Chief passes the CLI's approve-everything flag, so a step can edit
  files, run commands and use the web with nobody asked. **Settings › General › Permissions**
  switches every step to the CLI's own rules instead, where anything that would ask is refused.
  A workflow's page names a step that would be refused, and one button allows it for that workflow only.
- **One switch turns a step's tools off.** `tools: none` (a checkbox in the designer) gives that step no
  files, commands or web, whatever Permissions says: use it for a step that reads text you do not
  control (Slack, pull requests, web pages). It is fully off on Claude Code, read only on Antigravity,
  Codex and OpenCode, nothing approved on Grok Build.
- **MCP servers can be scoped per step.** By default a step may use all MCP servers the agent CLI is
  connected to; listing servers in its `mcp:` field hides every other one from it (Grok Build
  and Antigravity can only be told which ones to use, see "Limits worth knowing").
- **Agents ask before writing** when the prompt tells them to: the agent returns a question, Chief
  opens a gate, and your answer resumes the same agent session.
- **A step that cannot do its task fails.** An agent whose tools were refused, or that cannot carry out
  its instructions, answers `blocked` with the reason; the step fails with it and the refused tools, and
  nothing after it runs on an empty result.
- **Chief bot reads its folder and Chief's directory.** With its default read-only tools on Claude Code,
  reading and searching are limited to the folder it works in and to `~/.chief` (the database, logs,
  workspace and the app's files). It can query those databases, read-only (`chief db`). Credentials and
  the CLIs' own folders stay closed. A check or script step still cannot read Chief's state. The other
  CLIs cannot limit reading by path.
- **Steps marked `irreversible`** need your confirmation before they run.
- **Check steps always run in a sandbox.** No network, and file operations only in the step's
  working directory and a scratch directory, unless the step widens this and you approve it.
  Credentials, Chief's own data, shell start-up files, git hooks and login items are never writable. There is no
  switch to turn the sandbox off. It is macOS's own sandbox; on other systems check steps are disabled.
- **Budgets.** A workflow or a run can have a warning level and a hard limit in USD. At the limit
  the run stops and asks whether to continue.
- **The web server** listens on 127.0.0.1 only, has no login, and rejects requests whose `Host` or
  `Origin` is not its own address.

## Limits worth knowing

- **Codex and Grok Build adapters are unverified.** They were written from the vendors'
  documentation and tested against stand-in CLIs only. See [docs/adapters/](docs/adapters/).
- **Grok Build and Antigravity scope MCP servers by instruction only.** Their CLIs cannot hide a
  configured server for one run, so the step is told which servers it may use.
  Claude Code, Codex and OpenCode hide the other servers.
- **With the agent's own rules, each CLI decides what it does with a question it cannot ask.** Claude
  Code refuses it; how OpenCode, Antigravity, Codex and Grok Build behave headless without their
  approve-everything flag has not been checked by Chief. Full autonomy, the default, does not depend
  on it.
- **Writes are recorded, not undone.** Every write a step reports is kept in the run's record as a side
  effect, and a step marked `irreversible` asks before it runs; Chief has no revert (it was removed in
  0.4.3), so undoing a write is yours to do from that record.
- **Cost is what the CLI reports.** Claude Code and OpenCode report cost per call. Codex and
  Antigravity report tokens only, so budgets do not limit those two. Grok Build's stream
  is read for tokens and cost, but that adapter is unverified: do not rely on a budget to stop it.
- **Waiting needs Chief running too.** A `wait` step's next check, a trigger, an approver's answer
  elsewhere, a step's window and a queued run's start all happen inside `chief serve`. The desktop app
  has **Start Chief at Login** in its menu; without the app, `chief service install` does the same.
- **A check by an agent spends tokens each time.** A `wait` that asks an agent every few minutes for a
  week is thousands of small calls. Use a long gap and a cheap model.
- **Schedules need Chief running.** The scheduler is inside `chief serve`; the desktop app keeps it
  running after you close the window (until Quit), and closing a terminal that started `chief serve`
  stops it.
- **A sleeping Mac runs nothing.** Settings › General › **Keep computer awake** (off by default) stops
  idle sleep while Chief runs. Closing a laptop's lid still sleeps it; a schedule with **Catch up if
  missed** then runs once when it wakes.

## Development

See [AGENTS.md](AGENTS.md) for the development standard, [docs/dev-plan.md](docs/dev-plan.md) for
the plan and status, and [docs/e2e-test-plan.md](docs/e2e-test-plan.md) for the test cases. What to
build next is decided by measuring how much of each role's work Chief can carry:
[docs/task-study.md](docs/task-study.md) is the method and the measures the work is judged by.

```sh
npm run dev          # the server, restarted when its source changes (rebuild the UI with npm run build:web)
npm run dev:desktop  # the desktop app with live reload: Vite HMR, the server on --watch, the app relaunched
npm run e2e          # Playwright e2e suite (uses a fake agent CLI; no tokens spent)
npm run typecheck
npm run lint
npm run build:desktop # the macOS app and its .dmg in dist/
npm run site         # the landing page, assembled into site/dist (npm run site:serve to look at it)
```

## Changelog

[CHANGELOG.md](CHANGELOG.md) lists every version, newest first, and what changed for the person using
Chief. It is updated with the work, not afterwards: a version is written there in the change that
releases it.

## License

Chief is licensed under the [Apache License, Version 2.0](LICENSE). The terms and the copyright notice
are in that file; nothing here repeats them.

**Nothing is guaranteed, and nothing is your fault but your own.** [TERMS.md](docs/terms.md) says that in
plain words: Chief is provided as it is, with no warranty, and the author and contributors are not liable
for loss arising from using it — lost data, lost work, lost time. It also says what the licence already
says: nothing in those terms takes away a right Apache-2.0 grants you. The same page is on the site at
[runchief.dev/terms](https://runchief.dev/terms).

In plain words: use it, change it, run it at work, redistribute it, sell support around it. If you
redistribute it or a modified version, keep the license and the copyright notice, ship the notices of
the third-party packages it contains, and say what you changed. The Apache license also gives you a
patent grant from contributors, and it does not grant you the right to use the name "Chief" or its logo.

The third-party notices are **generated by the build**, not kept in the repository: `npm run build`
writes `THIRD-PARTY-NOTICES.md` from `package-lock.json` next to the bundle, and the desktop app ships
it inside the app (`Contents/Resources/server/`). So a distributed copy carries the notices its licenses
require, and adding or removing a dependency needs no edit to any list.

**Contributions** are welcome under the same license, with one extra grant so the project keeps its
options open — please read the three points in [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull
request.
