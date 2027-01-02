# Changelog

Every version that ships, newest first, with what changed for the person using Chief. Internal work (a
refactor, a test) is listed only when it changes what the app does or what a run records.

The version is in `packages/desktop/package.json`; the app's About panel reads it from there, and the
landing page and the release notes take it from the same place.

## [Unreleased]

## [0.9.4] — 2027-01-02

### Added

- **An update shows its download.** After **Download and Open**, a small window shows how far it is and how long it will
  take, and can cancel it. The Dock icon shows the progress too.

### Changed

- **When Chief bot corrects a failed run, one button goes on with it.** It is **Resume run #N**, or **Run again from** a
  step when a finished step had to change; the results before it are kept either way. The correction is saved in the
  workflow, instead of being offered as a second one.
- The buttons under a new workflow from Chief bot are now **Run it now** and **Save to my workflows**, and the card says
  what each does.
- **The files a run makes go in the workflow's own folder**, `~/.chief/workspace/<name>` unless you chose another, even
  when a prompt names another place. A project you give a workflow to read is no longer where it saves its drafts. A
  workflow whose work is changing a project still changes it there.

### Fixed

- Scrolling a long run could move the whole app out of its window, leaving an empty page or the logo under the macOS
  window buttons.

## [0.9.3] — 2027-01-02

### Changed

- **A long result is no longer cut off on its way to the next step.** An agent step is given a result over the output
  size limit as a file to read; a step that may not be able to read it, a script, a check and a gate get all of it.

### Fixed

- The prompt and model of a step inside a loop or a wait can be changed on a stopped run, by you or by Chief bot, and
  Resume goes on from that step. Before, Chief answered that the step was not found.

## [0.9.2] — 2027-01-02

### Security

- Updated `zod`, `hono` and `@hono/node-server` past their open advisories. Only the one for `zod` could reach Chief: a
  workflow file made for it could use up memory when imported.

## [0.9.1] — 2027-01-02

### Added

- **Backup model.** Choose one in Settings › General. When a step's model is refused (a usage limit, a plan that
  does not include it, a login), the step moves to the backup by itself and the run says so. A step that may
  already have changed something is never run again: it stops and says why.
- **Ready.** A workflow's page, and a workflow Chief bot proposes, say whether it can run on this machine or name
  the one thing to fix. Run makes the same check first. It asks each model for one word, at most once a day.
- **Links are opened before a run starts.** If your login cannot open a link you typed, the form says so at that field
  and nothing starts. You can skip the check, or start anyway.
- **Chief says when a step would be refused a tool.** With Permissions set to what each CLI already allows, a step that
  needs the web, commands or file changes is named before the run, and one button allows it for that workflow only.
  If a tool is refused during a run, the run says which, and its button allows it and continues from that step.
  Antigravity cannot be allowed web search alone, so there the button says it allows everything for that workflow. A
  failed run also offers Claude Code instead, allowing only what the steps still to run need.
- **A workflow remembers what you tell it.** Say "next time, leave out the closed tickets" on a run or on the workflow's
  page. It is kept for that workflow, with Undo, and every later run is told. The page lists what it remembers.
- **A failed run explains itself** when Chief does not already know the cause. It only reads and changes nothing, and it
  can be switched off in Settings › Advanced.
- **What to do about a failed run**, with one button: choose a backup model, sign in and try again, open the MCP
  servers, or run it with other values.

### Changed

- **The designer's checks are one line**, such as "4 problems on this machine", that opens when you press it. Errors
  that keep a workflow from being saved still open by themselves.
- **Chief bot has no tab and no panel any more.** Ask in the box on Today, on a workflow's page, under its canvas or
  on a run, and the answer appears there. Anywhere else, press ⌘K. Each page keeps its own conversation.
- On the canvas, the box to change a workflow is one line that opens over the canvas only. The settings panel keeps its
  full height, which matters on a laptop screen.
- **Choose a model, not a CLI and then a model.** One list with a search holds the models of every agent CLI you have,
  the recent ones first. Settings › General has one model for everything; **Runs with** beside Run changes it for one
  workflow, and **Use one model for every step** clears the steps' own.
- **Gists is gone**, and so is saving gists after a run. Those you saved are notes of their workflow.
- Chief no longer spends an agent call on a takeaway after every run, only for workflows that learn from earlier runs.
- **Settings is shorter.** General has the model, its backup and permissions. Limits, folders and what Chief may reach
  when you ask it something are under Advanced; the Chief bot section is gone.
- What you ask Chief is answered by that one model, also on a run or workflow that uses another CLI.
- Say what to change on a workflow's page and its steps change there, with Undo. The canvas is not needed.

### Fixed

- On Antigravity, a step that had only read from a server was not moved to the backup model.
- A question asked where you had asked one before could open a second conversation.
- A page your login cannot open was reported as an MCP server that is not available.
- A step with only a model was sent to the default CLI even when that CLI does not have the model. It now runs on the CLI
  that has it.
- Chief bot could ask one agent CLI for a model of another after a change in Settings.

## [0.9.0] — 2026-12-30

### Added

- **Today.** Chief opens on what needs you, what is ready to read and what runs next. Say what you want in the
  box at the top, and Chief finds the workflow or asks Chief bot.
- **Start in one step.** Run starts a workflow at once when it asks for nothing. Otherwise one form opens with
  the defaults filled in, and **Same as last time** puts back what you typed before.
- **Chief bot offers runs.** Ask for something in your own words and the answer has a **Start** button with the
  values filled in. Nothing runs until you press it.
- **Run it once.** A workflow Chief bot puts together can be run without adding it to your list. Keep it
  afterwards if it was good.
- **Schedule from a result.** A finished run can be put on a schedule in days and a time, without cron.

### Changed

- A run opens on its question or its result. The steps and the diagram are under **How it ran**.
- Workflows has an **Overview** that describes each workflow in words. The canvas is the **Advanced** tab.
- Chief bot designs workflows that ask for a name and look up the ids and links themselves.
- An MCP server added in Settings is added for every folder, not only the one it was added from.

### Fixed

- Text typed in the designer while a workflow was still opening was lost. The panel now waits for the workflow.
- With the largest text on a narrow window, the workflow tabs ran off the side. They wrap now.

## [0.8.2] — 2026-12-04

### Added

- **Gists.** A finished run suggests gists you might keep. Tick the ones you want, write your own, and
  press **Save gists**. The card says how many were saved. The Gists page lists what you saved, for one
  workflow or for all of them. Nothing is stored until you save it.

## [0.8.1] — 2026-12-04

### Added

- **Knowledge.** The Library is now Knowledge: a short list of ideas that outlive a run, grouped by
  workflow. The same idea from a later run joins the one already there. Open an idea for why it holds,
  the runs it came from, and a correction of your own. The full takeaway stays on the run.
- **Explain a failure with Chief bot.** On a failed run, **Explain with Chief bot** sends the errors,
  and **Fix with Chief bot** on a failed step sends that step. The answer is in plain language. When
  the fix is a new prompt (or a model, if that was the failure), Chief writes it onto this run; press
  Resume to run the step again. Undo puts the old prompt back. The workflow in the designer is not changed.
- **Chief bot can read Chief's directory and query its database.** With the default read-only tools it
  may read `~/.chief` (the database, logs, workspace and the app's files) and run one read-only query,
  `chief db`. It still cannot read credentials or the agent CLIs' own folders, and it cannot write.

### Changed

- **The workflow menu stays in the top bar** on Design, Runs and Schedules. It shows what each workflow
  is for, and a mark when its latest run failed. Runs no longer has a workflow column. A new schedule
  uses the workflow chosen there. A block's panel opens on the one field that defines it.

## [0.8.0] — 2026-12-03

### Added

- **Keep computer awake.** Settings › General, off by default, in the app and in the browser alike: while
  Chief runs, your Mac does not go to sleep when idle, so schedules start on time and long runs finish. The
  screen can still turn off, and closing a laptop's lid still puts it to sleep; a schedule with **Catch up
  if missed** then runs once when it wakes.
- **Chief tells you when a schedule catches up.** A run that starts late, for a time missed while the Mac
  slept or Chief was closed, shows a notification saying so, and your notify command gets a `run_caught_up`
  event.

### Changed

- **A new schedule catches up if missed, by default.** **Catch up if missed** starts ticked in Schedules,
  and `chief schedule add`, the API and Chief bot do the same unless told `skip`. Untick it for something
  only worth running on time, such as a reminder at a set hour. Schedules you already have keep what they
  had.

## [0.7.0] — 2026-12-03

### Added

- **A schedule missed while the Mac slept can run once when Chief is back.** Tick **Catch up if missed** in
  Schedules (or `--missed catch-up`, or ask Chief bot): the schedule runs once for the latest time it
  missed, within seven days. The default still lets a missed time pass.
- **A workflow can allow only so many runs at once.** `max-concurrent` (Runs of this workflow at once, on
  the designer's Workflow tab): another run waits its turn, and a run waiting at a gate keeps its place,
  so runs that share one test server or staging host never overlap. `chief run` waits for a slot too.
- **Notifications through a command of your own.** Settings › General › Also run a command: when Chief
  notifies you, it runs your command in the sandbox with the event as JSON, so Slack, Telegram, email or
  ntfy is your script. Network or environment variables need your approval first; **Test notification**
  and `chief notify test` try it.
- **Recommended MCP servers.** Settings › MCP servers › Show them: Brave Search, Chrome DevTools, GitHub
  and Fetch, added in one step through the agent CLI's own command, with the key in a masked field and
  the exact command shown first. Chief keeps no copy of the key. `chief mcp presets` prints them.

### Removed

- **Hermes.** Chief no longer supports Hermes as an agent CLI. Its adapter had only ever been tested
  against a stand-in, it could not limit its tools or report a cost, and Chief is for the agent
  subscriptions you already pay for. A workflow that still names `agent: hermes` says so and asks
  for another agent CLI.

### Fixed

- **The notification bell no longer shows a count it has already moved past.** A slow reply could arrive
  after a newer one and put back gates already answered; only a newer reply is applied now.
- **The designer's buttons stay in the window with Chief bot open.** With the bot's panel beside it, the bar
  ran past the right edge of a 1440 px window; it now moves to its own row whenever the top row is too
  narrow for it, and back when there is room.
- **Editing a workflow in the designer no longer drops a top-level field it has no control for.** Any
  field the designer did not know, such as a new one, was lost the next time the workflow was saved there.

## [0.6.0] — 2026-12-03

This release also carries the changes listed under 0.5.2 in CHANGELOG.md, which was not released on
its own: steps that cannot work fail, tools belong to the agent CLI, and a release waits for its tests.

### Added

- **Check steps.** `type: check` runs one command (`npm test`) in the step's folder, in a
  sandbox, and its exit code is the result: `passed`, `exit_code`, `output`. A failing command is a
  result a loop or a gate can read, not a failed step. A Check block in the designer.
- **The repository may come from an input**: `repo: { path: "{{inputs.repo}}" }`, so one workflow works
  on whichever repository a run names.
- **Files a step makes are kept** as the run's outputs: listed on the step, downloadable on the run
  page, named to the steps after it, and kept after the run's folder is gone.
- **`{{last-run…}}`**: a step can read the previous completed run of its workflow, to say what changed.
- **An approve gate in a repository run shows the run's changes**: the files and the diff.
- **What a workflow costs, from its own runs**: `chief workflow cost <name>`, and an estimate in the
  designer and the run panel. Nothing is invented for a step that has never run.
- **Two examples**: `watchlist` and `stack-evaluation`.
- **A workflow step may name its workflow with a placeholder**, such as `{{item.workflow}}`, resolved
  when the step runs.
- **A workflow can start itself when something new appears.** `trigger: { command, every }`: a command
  that lists the work waiting (`gh api …`), run on an interval with no agent call, in the script sandbox;
  each new item starts one run, as `{{inputs.trigger}}`, and never twice. `chief trigger <workflow>`
  checks once.
- **An approve gate can wait for a named person elsewhere**, and checks their answer itself:
  `approver:` and `via: github-review` (their GitHub review of the pull request) or `via: command` (your
  own command, for email, Slack, Teams or a ticket). Only a listed approver counts. `chief gate check`.
- **A step can be held to a time window**: `window: { days: mon-fri, hours: "09:00-17:00" }`. Outside it
  the run waits and the step starts when the window opens; a person may run it now or stop.
- **Chief keeps running without a window**: `chief service install` starts `chief serve` at login, as
  a launchd agent.
- **A Claude Code session can become a workflow**: `chief workflow from-session <session.jsonl>`. Only
  what the work was is sent to Chief bot, not tool output or command arguments.
- **Take over a failed step**: **Open the folder** opens a failed run's copy of the repository in your
  editor (Settings › General › Editor command), or `chief runs open <id>`; on Resume the step is told
  what you changed there.
- **Files can be linked in Chief bot**: **Link a file** under the question; the bot may read that file
  for the rest of the conversation. Keys, tokens and Chief's own data are refused.
- **Learning from earlier runs**: `learn: true` gives a workflow's agent steps what the takeaways of its
  last three completed runs say to carry forward.
- **Settings shows each agent CLI's tools** as the CLI reported them when a step started, with its
  permission mode, read-only, and where to change them.

### Changed

- **A script is run by a check.** The designer's Script block is gone: a Check step runs your script
  (`command: python3 scripts/sort.py`), and the JSON it prints is its result's `value`, with any
  `side_effects` it reports kept as before. A widened check's approval now covers the content of every
  file its command names, so changing the script asks again. Workflows with `type: script` steps still
  load, run and edit; only new ones are no longer offered. The doctor says "check steps" where it said
  "script nodes".

### Fixed

- **A new Chief bot conversation no longer continues the previous one's session.** When nothing in
  Chief had changed in between, New chat resumed the last conversation's agent session.
- **Nothing is called empty while it is still loading.** A step no longer says its agent CLI has no MCP
  servers while the list is on its way, and the same goes for Chief bot's past conversations, the workflow
  picker in Schedules, the workflow column on Runs, a run's record and the designer's canvas: each says it
  is loading, and says "none" only once the answer is in.
- **The designer's buttons stay in the window when it is narrow.** Below 1280 px the bar no longer
  sits in the top row, where at 1024 px its buttons wrapped out of the window and could not be pressed.

## [0.5.2] — 2026-12-02

Not released on its own: these changes ship in 0.6.0.

### Added

- **A step that cannot do its task fails, and says why.** Every agent may now answer that it is
  blocked — a tool it needed was refused, a file is missing, the instructions cannot be carried out —
  and the step fails with its reason, what it needed and the tools the CLI refused. Before, such a step
  was recorded as completed, and a loop went on to round after round with nothing done.
- **Use my Claude Code user settings in steps**, a switch in Settings › Agent CLIs › Claude Code. Off,
  your own hooks, permission rules and environment from `~/.claude/settings.json` do not run inside
  steps or Chief bot, so a step behaves the same on any machine. On by default.
- **A release runs the e2e suite first.** The push that raises the version runs the whole suite on
  macOS, and nothing is tagged, built or published unless it passes. An ordinary push still runs only
  the quick check.
- **One switch per step turns its tools off.** `tools: none`, or **Turn off the agent's built-in tools
  for this step** in the designer: the step gets no files, commands or web, whatever Agent permissions
  says, while its MCP servers still follow `mcp:`. Fully off on Claude Code; read only on Antigravity,
  Codex and OpenCode; nothing approved on Grok Build; Hermes keeps the toolsets set up in its own config.
  The designer says which for the step's CLI.
- **A study kit**: `docs/task-study-log.csv` to fill in, and `node scripts/task-study.mjs <logs>` to
  turn everyone's logs into each role's numbers.
- **`docs/task-study.md`**: how to measure the share of each role's work Chief can carry, and the four
  measures the work is judged by.

### Changed

- **Chief bot's read-only tools read only its own folder.** On Claude Code, reading and searching are
  held to the folder the bot works in, and protected paths inside it are denied. Before, read-only
  meant any file on the machine.
- **`chief gate answer` takes an approve gate's answer as `{"approved": true}`** — the shape the gate
  returns — as well as `{"decision": "approve"}`.
- **A step's tools and permissions are the agent CLI's own, and steps run with full autonomy by
  default.** A step no longer has `tools`, `allowed-tools`, `disallowed-tools` or `permission-mode`
  (a file that has them still loads, with a warning that they do nothing). Set the tools up in the CLI
  itself. **Settings › Agent CLIs › Agent permissions** decides how Chief runs every step: full autonomy
  (the default) passes the CLI's own approve-everything flag — Claude Code and Antigravity
  `--dangerously-skip-permissions`, OpenCode `--auto`, Hermes `--yolo`, Codex
  `--dangerously-bypass-approvals-and-sandbox`, Grok Build `--always-approve` — and the agent's own
  rules passes none, so the CLI's configuration decides. **This widens what a step can do by default:**
  before, a step had none of the CLI's built-in tools unless it asked for them. Chief bot keeps its own
  limits. The designer's Tools dropdown is now a line saying the tools are the CLI's own.
- The daily examples no longer carry `compensate` blocks, which nothing runs since revert was removed.

### Fixed

- **A step that had to write or run a command no longer has every call refused.** `tools: default` on
  Claude Code used to leave each tool to a permission prompt nobody can answer in a run; steps now run
  with full autonomy (above), and Chief bot's "all of the CLI's own" tools are given up front.
- **`chief workflow validate` catches a placeholder that reads a field a loop, a wait or a workflow step
  never returns**, and warns when `last.<step>` is followed by a field that step's output schema does not
  name — such as `.output`, which `last.<step>` already is. Before, the run failed there, after the
  steps before it had been paid for.
- **Cancelling a run removes its copy of the repository before `chief cancel` returns.** A run cancelled
  while it waited at a gate could leave its worktree behind.
- **`review-board` no longer starts the same review twice.** Its once-only key was the pull request
  link as the agent wrote it, which can differ between runs; it is now the ticket. It takes a
  `repository` input, keeps one open pull request per ticket in that repository, and reads its branch
  with `gh pr view` (found by running it against a real Jira project).
- **The command line's output is complete when it goes to a pipe.** `chief runs show <id> --json | …`
  was cut at 64 KiB for a long run, because the program exited before the pipe had taken everything.
- The help for a new input data set no longer says its fields hold the workflow's values: a new set
  starts empty. The README no longer documents revert.

## [0.5.1] — 2026-12-01

### Added

- **Patterns across runs.** The Library now opens with *Across your runs*: ideas that came up in more
  than one run, changes those runs suggest to a workflow, and workflows worth making, each linked to
  the runs it rests on.
- **Wait for something outside Chief.** A new *Wait* step holds a run until something has happened
  elsewhere — a reply on a page or a ticket, a status that changed, a pull request that got its
  approvals — by running one check on a timer. Between checks the run is parked and costs nothing, and
  it is not shown as waiting for you. After the deadline you set, Chief asks whether to keep waiting,
  go on or stop.
- **Workflows inside workflows.** A new *Workflow* step runs another workflow as a run of its own, so a
  long process can be a few small workflows, and *For each* can give every item several steps, a loop
  and gates of its own. A step can also start a workflow without waiting for it, once per piece of
  work — which is how a scheduled workflow picks up new work.
- **Optional steps.** Any step can have *Only run when*: it is skipped unless a value is true.
- **A run's own copy of a repository.** A workflow that changes code names its repository, and every
  run works in its own git worktree on its own branch, so several can run at once.
- **Runs at once.** Chief drives four runs at a time by default (Settings); more wait their turn.
- **You hear when a run is over.** A notification when a run fails, and when a long one completes.
- **Start Chief at Login** in the Mac app's menu.
- **Four example workflows** for one long process: a feature's requirements reviewed with their
  author and planned in Jira with the team (`feature-to-jira`), then a ticket built, reviewed, merged
  and closed.

- **Results you can read.** A step's output opens as something to read — text as text, a list of
  like things as a table, links as links — instead of a tree of JSON, with the JSON still one click
  away. A finished run opens on its **Result**, and on its last step rather than its first. At an
  approve gate you read what you are approving; editing it is a button. You can find text in a result
  and download it as Markdown.
- **Loops.** A new *Loop* step repeats a few steps until the result is good: a draft you send back
  until you approve it, a fix a reviewing agent sends back until it has nothing left to say. At a gate
  inside a loop there is a third answer, **Ask for changes** — what you write goes to the next round,
  and the agent that revises keeps its conversation. After five rounds (you choose the number) Chief
  asks whether to continue, accept what is there, or stop. See "Loops" in the workflow guide.
- **Takeaways and the Library.** When a run completes, Chief reads its record and writes the few
  things worth keeping: the outcome, up to five points with a link to the step each came from, what
  you decided, what to remember. There is a box for your own note. The new **Library** page collects
  them, and keeps them if you delete the run. For a loop it also lists feedback you gave more than
  once, with a button that adds it to that step's prompt. Switch it off in Settings, or with
  `takeaway: false` in a workflow. The run's own record is never changed by it.

### Changed

- **The Runs tab opens on the runs**, not on the input data.
- **Import lists the templates.** The Import dialog shows every template in the templates repository,
  by category, to pick from, in place of a box to type a folder into.
- Dialogs close with a cross; the Design, Runs and Schedules tabs are in the top bar.
- **A takeaway teaches.** It now leads with what to take from the run — the idea behind a finding, why
  it holds, where the run showed it and when you will need it again — and one or two questions to
  check yourself, before what happened. A run that has no takeaway shows a card that says what you
  would get, with **Write the takeaway**.
- **Workflows is one page.** Designer is now **Workflows**, and Runs and Schedules are tabs of it,
  beside **Design**. Every address is the one it was.

- **Map is now For each.** The step that runs once per item of a list is called *For each* and written
  `type: for-each`. A workflow that says `map` still runs and is saved back with the new word.
- **Runs comes first on the Runs page.** The two tabs read *Runs · Input data*. The page still opens on
  your input data, and in that table **Start** now sits level with the bin beside it.
- **Cursor is now Grok Build.** The agent is called **Grok Build** everywhere in the app, it is written
  `agent: grok-build` in a workflow, and Chief starts xAI's `grok` program for it instead of
  `cursor-agent`. Its MCP servers are read from `~/.grok/config.toml` (and `.grok/config.toml` in the
  workflow's folder), and sign-in is `grok login`. **If you used Cursor:** install and sign in to `grok`,
  and change `agent: cursor` to `agent: grok-build` — a workflow that still says `cursor` does not run
  and says so. A path you had set for `cursor-agent` is forgotten, and a default agent of Cursor becomes
  Grok Build. Settings no longer offers *Log in* beside this agent's MCP servers: `grok` has no command
  for it. The adapter is written from xAI's documentation and has not been run against the real CLI.

## [0.5.0] — 2026-11-29

### Changed

- **The Mac app is Chief.app.** The menu bar, the Dock, Finder, Launchpad and Spotlight now say
  **Chief**: macOS reads the app's name from its bundle, which was still `chief.app`. The installer
  window says *Chief — drag to Applications*. It is the same app to macOS, so dragging it into
  Applications replaces the old `chief.app`, and the install script replaces either name. The download
  keeps its name, `chief-<version>-apple-silicon.dmg`. If you allowed the app from the Terminal, the line
  is now `xattr -dr com.apple.quarantine /Applications/Chief.app`.

## [0.4.6] — 2026-11-29

### Changed

- **Import has two tabs.** **From templates** opens first: the templates repository's address is filled
  in, so you type only a template's folder, such as `Education/study-plan`, and load it onto the canvas.
  **YAML** is an editor with syntax colours, line numbers and indenting for a workflow you paste or
  write. The file picker and the free link field are gone from the dialog; `chief workflow import`
  still takes a file or a link.

## [0.4.5] — 2026-11-29

0.4.4 was withdrawn the day it shipped; everything in it is here.

### Added

- **Workflow templates.** Ready-made workflows now live in a public repository,
  [chief-workflow-templates](https://github.com/ccwukong/chief-workflow-templates), sorted into
  Productivity, Engineering, Education, Lifestyle and Research. Anyone can submit one through a pull
  request, which a maintainer reviews. Templates are made by the community: read one before you run
  it; using it is your own responsibility.
- **Import a workflow from a link.** The designer's Import dialog takes a link to a workflow file
  (paste a template's link and press **Fetch**) as well as a file from your computer or pasted text,
  and the CLI does the same: `chief workflow import <link>`. A GitHub page link to a file works too.
  The workflow is shown on the canvas before anything is saved.
- **The Runs list names each run's input data set.** A new **Input data** column shows the set a run
  was started from, as it was named then, so renaming or deleting the set later does not change it.
  A run started without a set shows a dash.

### Changed

- **The product is written "Chief".** The app, Chief bot, the macOS menu bar and the documentation
  use the capitalised name. The command is still `chief`, and file names and folders are unchanged.

### Fixed

- **The run panel's buttons work in the macOS app.** The ↑/↓ arrows, *Open full page* and × at the
  top of the run panel did nothing when clicked, because the window's title-bar drag area sat under
  them. Side panels, dialogs and their backgrounds now take clicks wherever they cover it.

## [0.4.3] — 2026-11-27

### Removed

- **Revert a run.** The run page no longer has a Revert card, and `chief revert` and
  `POST /api/runs/:id/revert` are gone. A step's compensation prompt and script are no longer
  asked for in the designer. Side effects stay in the run's record, and a step marked irreversible
  still asks before it runs. A workflow file that already has a `compensate` block still loads.

### Fixed

- **An input data set is ready only when its own fields are filled.** A workflow's default values
  no longer mark an empty set as ready, and starting a run from a set is refused until every field
  has a value in that set.
- **Workflow names in the Runs column wrap.** The set count sits under the name, so a long name is
  no longer cut off.

## [0.4.2] — 2026-11-25

### Changed

- **Frameless macOS titlebar (`hiddenInset`) and live theme sync.** Removed the separate native macOS
  titlebar strip so the app extends flush to the top edge with traffic lights centred inside the 72 px
  left rail, draggable top header/rail strips, and live `nativeTheme` syncing whenever the theme is
  changed in **Settings → Appearance**.

## [0.4.0] — 2026-11-25

### Added

- **Declared run inputs (`input-fields`) and a Form | JSON switch.** Workflows can describe their inputs
  with labels, types (`text`, `long-text`, `number`, `choose-one`, `choose-many`, `yes-no`), descriptions
  and required flags in the designer's Workflow tab (and YAML). Runs and schedules ask for inputs as a
  labelled form with a **Form | JSON** switch over the same value, and the run page renders inputs in the
  same readable form.
- **Reusable workflow input data sets on the Runs page.** The Runs page now has a collapsible
  **Workflows** column on the left and two tabs: **Input data** (default) and **Runs**. Named input data
  sets can be prepared over time in a right side-panel — new forms save explicitly with **Save data set**,
  while edits to existing sets save themselves and start runs with **Start run**.
- **First-run starter workflow (`trip-planner`) and sample input data set.** On a fresh install, chief
  seeds a zero-MCP, 3-step sample workflow (`brainstorm` → interactive `ask` gate → `itinerary`) with
  declared input fields and a ready-to-run sample input data set so new users can explore Runs, the
  Form | JSON side-panel, human gates, and the Designer immediately. Seeded once; deleting it never
  brings it back.
- **Horizontally resizable right side-panels on every page.** The input data set panel, the designer's
  new workflow panel, the run detail panel, and the designer's side panel all support dragging the left
  edge, arrow-key resizing, double-click reset, and width persistence across reloads.

### Fixed

- **Dark mode and cross-page design-system consistency.** Replaced hardcoded light-mode surfaces on the
  run detail panel (`bg-page`) and workflow cards (`bg-surface`), fixed the collapsed workflow strip at
  tablet widths (`768–1023 px`), removed double horizontal padding on Schedules, unified the New workflow
  panel's close button, and converted inline text-link buttons to `variant="link"`, backed by a new
  `docs/design-system.md` standard and automated guardrail.

## [0.3.1] — 2026-11-23

### Fixed

- **Closing the window from fullscreen no longer leaves a black screen.** On macOS a window in native
  fullscreen has a Space of its own, and hiding it there left the Space behind with nothing drawn in it —
  permanently, until Quit. Closing now gives up the Space first and hides once the transition is done.
  Closing is still not quitting: runs and schedules carry on.

## [0.3.0] — 2026-11-22

### Added

- **A step refused for its model says so, and one model can be set for every step that needs one.** A step
  left on **"CLI default"** passes no model at all, so the CLI uses whatever its own configuration names —
  and that model can need an account this machine is not signed in to. Every step of a run can fail that
  way, one after another, because a failure stops the run and leaves the rest pending. The page now says
  the model or account was refused (rather than "this step failed") and names what it ran on; and once you
  pick a model for one step, **Use it for them too** gives the same model to every agent step of that run
  that has none, in one go.
- **Schedules you can edit and quote.** The `when` and the `inputs` are fields in the row, saved when you
  leave them — no Save button — and each row shows its number (`#3`), which is what you quote to chief bot:
  "move #3 to 18:00", "pause #3", "remove #3".
- **chief bot removes schedules**, and writes the JSON inputs a run needs from the sentence — *"every
  weekday at 10am for the payments team"* is a schedule with `{"team": "payments"}`, checked like one added
  by hand.
- **A long conversation with chief bot is compacted, not cut off.** Past a budget (Settings › chief bot,
  100k tokens by default) chief has the conversation summarised and starts a fresh session with those
  notes, and says on that answer that it compacted. Nothing is lost.
- **Past conversations are a dropdown, and one can be deleted.** The clock in the bot's header opens a menu
  over the thread; each row has a bin that deletes that conversation and its messages, after asking.

### Changed

- **Removing anything is the same small bin.** A run, a schedule, a step, a connection, a workflow and a
  conversation all go with a grey bin glyph that turns red on hover, with the weight in the confirmation.
  The filled red bars are gone.
- **A run's steps are tabs**, one step's prompt and result at a time, with its status on the tab; the step
  waiting for an answer is the tab that is open, and a line above says where a question is if you are
  reading another.
- **A run's page has one record.** The replay and the event log were the same facts twice; the log is gone
  and each entry says what the event reported.

### Fixed

- **A suggestion in chief bot wraps** instead of running under the column beside the panel.
- **"Your changes were restored" is gone**, with the Discard button that threw the working copy away
  without asking. The draft itself is still kept exactly as before.
- **The "Not started" tab opens while a step is waiting**, and the waiting banner reads "answer in: ask".
- **The landing page tells the truth about installing.** The app cannot clear its own quarantine flag on an
  unsigned build — Gatekeeper decides before any of its code runs — so the page now leads with System
  Settings → **Open Anyway**, offers the `curl` installer that leaves no flag to set, and keeps `xattr` as
  the shortcut. Its cards also keep their text inside them.

## [0.2.9] — 2026-11-22

### Fixed

- **The Refine button's icon sits beside its label.** `AsyncButton` hides its contents while it spins by
  wrapping them in a span; that span was not a flex container, so the sparkle stacked above the text and
  the button was 42 px tall for one short line. The wrapper now passes the button's layout through, which
  fixes every async button with an icon.
- **chief bot's tooltip is a tooltip.** It opened three sections — a paragraph over a thousand characters,
  a use case and an example — taller than half the window. It is two sentences and the examples now.
- **A labelled way back to the workflow on the canvas.** Pan the canvas far away and it was an empty grid
  with nothing to say the workflow was still there — the fit control existed, as a pair of unlabelled
  brackets. It is chief's own **Fit the whole workflow in the canvas** button now, and the library's
  duplicate is switched off.
- **Thin scrollbars.** They were the platform's ~15 px ones, which took a sixth of the designer's block
  column. Every scrolling box in the app — the block column, the run record, JSON, the assistant — now gets
  a thin, translucent, rounded bar with a transparent track. Whether it appears only while you scroll is
  your macOS setting, not something the app chooses.
- **The Refine button looks like what it does.** It carries a sparkle, the shape every other AI feature
  uses, so it reads as "an agent writes this" rather than as another save-or-send button.
- **The step's Id explains itself under the field, and its hint obeys its own rule.** It said "lower-case
  kebab-case" and nothing else; it now says the rule and how other steps read the result, with the field's
  own id in the example. Its `?` is gone, like the workflow name's.
- **The collapsed panel is a tab, not a sliver.** It was a bare `«`, then a pale labelled button; at 26 px
  wide it still looked like the window's edge. It is now a bordered handle on a tinted strip, with a drawn
  chevron and its label, that fills with blue on hover.
- **Five things the designer did without saying so.** Each group of MCP servers now has a caret that turns
  as it folds — and stays folded: with `open` as a fixed prop, a group you closed was reopened by the next
  refresh. The four building blocks share **one** tooltip on the column's heading instead of four `?` in a
  224 px column. The workflow's name drops its `?` — the example is in the box and the rule is under it.
  **New workflow** sits beside the workflow picker with a plus, not fourth in a row of five. And the step's
  four fields are one word each (Context, Agent CLI, Model, Tools), so they line up instead of wrapping.
- **Two "?" removed from Settings that only repeated the line under the field.** The default agent CLI and
  the output size limit already explain themselves in their own hint; the tooltip was the same sentence a
  second time. The fields that need more than a line keep theirs.
- **The designer says what it has before you find it by accident.** With the side panel folded, the only
  trace of it was a bare `«` — it read as decoration, and you could not tell a panel existed until you
  dropped a block and it opened by itself. The strip is a labelled **Panel** button now. And each agent
  CLI's MCP server group folds, so one CLI reporting ten (or thirty) servers no longer pushes the others
  out of reach; the closed header still shows the name and the count.
- **chief bot answers the question you asked.** In the designer it used to decline anything that was not
  about the workflow on the canvas — a general question, some research, an explanation — because its
  instructions said that was its job. Ask it a question and it answers; ask it to change the workflow and
  it does that. It is also given chief's recent runs and waiting gates while you design, so "which runs
  failed?" works from there too.
- **The model list says how to sign a CLI in, and recovers when you do.** A Cursor CLI that is installed
  but not signed in printed its own flags in the chat box, and the failure was cached for ten minutes. It
  now says *"Cursor is installed but not signed in — `cursor-agent login`"* with a **Check again** button,
  and a failure is never cached.
- **chief bot follows the default agent CLI.** Change it in Settings and the open panel switches to it and
  lists that CLI's models; a model chosen for the previous CLI is dropped rather than sent to the new one.
- **It is called chief bot in the UI**, not "Assistant".

### Added

- **A schedule can be edited where it is listed, and it has a number.** The `when` and the `inputs` were
  text you could only change by removing the schedule and adding it again; they are fields in the row
  now, saved when you leave them (Enter saves, Escape puts back what is stored). Each row shows its
  `#3`, which is what you quote to chief bot — "move #3 to 18:00", "pause #3", "remove #3".
- **chief bot removes schedules.** It could add and change one; "remove #3" works now too, and the answer
  says what went and the expression to write if it was a mistake. It also writes the JSON inputs a run
  needs from the sentence ("every weekday at 10am for the payments team"), and refuses a schedule whose
  inputs are missing with the same message the Schedules form gives.
- **A long conversation with chief bot is compacted, not cut off.** chief does not keep an agent running:
  each question is one CLI process and a follow-up resumes the CLI's session, so the context belongs to
  the CLI. Past a budget (**Settings › chief bot**, 100k tokens by default, measured from what the CLI
  says it read), chief has the conversation summarised, starts a fresh session with those notes, and says
  on that answer that it compacted. Nothing is lost.
- **Past conversations are a dropdown, and one can be deleted.** The clock in the bot's header opens a menu
  over the thread: pick a conversation to carry on, and each row has a bin that deletes it and its messages
  after asking. It used to be a strip above the conversation that pushed it down, with a × that only
  appeared on hover.
- **`chief` tells you when a step's prompt ends and its own instructions begin.** Every agent step is given
  an output contract; the record now says where the author's text stops, so "why is this in my prompt?" has
  an answer on the page.

### Added

- **`chief` is a command you can install.** `npm run build && npm run install:cli` writes
  `~/.local/bin/chief`, which runs the bundle from anywhere — `chief runs list`, `chief serve`, and so
  on. Before this there was no such command: `npm install` put nothing on the `PATH`, and the README
  used `chief` while parenthesising that you could write a wrapper yourself. From a checkout without it,
  `npm run chief <command>` still works.

### Changed

- **The landing page has its own home: <https://runchief.dev>.** It moved out of this repository into
  [ccwukong/chief-site](https://github.com/ccwukong/chief-site), which builds it from this one — the
  version, the newest `.dmg`, the logos and the screenshots — and deploys it to Cloudflare Pages on
  every push there, once a day, and on demand. Nothing about the app changes; the README and the
  changelog now point at the new address, and the old `ccwukong.github.io/chief` URL is retired.

### Fixed

- **A schedule's ids and inputs are visible.** The bot's instructions had used `#id` all along; the page
  showed none, so there was nothing to quote.
- **Deleting is one control everywhere.** A run, a schedule, a step, a connection, a workflow and a
  conversation all go with the same small bin, grey until hovered, with the weight in the confirmation.
  The filled red bars — the loudest thing on a page about reading it — are gone.
- **A run's page has one record, not two.** The replay and the event log were the same facts twice; the
  log is gone and the record says what each event reported.
- **A suggestion in chief bot wraps.** It was a row of `whitespace-nowrap` pills, so a whole sentence ran
  under the column beside the panel.
- **"Your changes were restored" is gone.** It announced something visible — the workflow was on the
  canvas — and came with a Discard button that threw away the working copy with no confirmation. The draft
  itself is kept exactly as before.
- **The "Not started" tab opens while a step is waiting**, and the waiting banner reads "answer in: ask",
  with its space.

## [0.2.8] — 2026-11-21

### Fixed

- **A tooltip you can read.** The building blocks' one `?` said everything about all four kinds in a single
  1,249-character paragraph, and the step panel's `?` did the same for the context, the output schema, the
  gate and the MCP servers. Each is now a few short lines, one idea per line, with the example kept — and a
  tooltip can no longer grow back into prose.
- **The run's diagram is a canvas again.** It could not be moved or zoomed, so a workflow wider than the box
  was stuck at whatever scale fitted it and there was no way back after panning. It pans, zooms, has the same
  labelled **fit** control as the designer, and the view you choose is left alone when the run updates.
- **A run page can reach its workflow.** **Edit workflow** opens it in the designer — the run itself keeps
  the version it started with.
- **The Start run card is laid out as one thought.** A JSON box was its centrepiece even for a workflow that
  uses no inputs, with the button under a narrow select. It is now a heading, the workflow and its button on
  one line, and an inputs editor below — only when the workflow uses inputs.

## [0.2.7] — 2026-11-21

### Changed

- **GitHub is in the landing page's nav bar**, with the other links, instead of a button in the hero.
- **Every CLI now shows its vendor's mark**, Codex included: OpenAI publishes its kit from
  [openai.com/brand](https://openai.com/brand/) and its terms permit showing the mark where it relates to
  OpenAI's services, used exactly as provided — so the kit's own black and white files are shipped
  unmodified, one per theme.
- **The landing page no longer ends on a list of caveats.** Nothing was made untrue: the unsigned app is
  explained where macOS warns about it, and the unverified adapters are in the README's "Limits worth
  knowing".

## [0.2.6] — 2026-11-21

### Added

- **Antigravity's logo**, from [its press kit](https://antigravity.google/press/) — the assets published for
  exactly this, saying which products work with it. (Codex had no mark in this version; it has one from
  0.2.7.)

### Changed

- **GitHub is in the landing page's nav bar**, with the other links, instead of a button in the hero.

## [0.2.5] — 2026-11-21

### Added

- **Hermes Agent is the sixth agent CLI.** `agent: hermes` runs a step with
  `hermes chat -q "<prompt>" --format stream-json`; sessions are resumed with `--resume`, tokens are
  recorded, and exit 75 is reported as a provider rate-limit worth retrying. Its MCP servers come
  from `mcp_servers:` in `~/.hermes/config.yaml`. Written from the vendor's documentation and tested
  against a fake CLI only, so it is listed with Codex and Cursor as unverified; Hermes also cannot be
  told per run to use no built-in tools (its toolsets come from its own config), which the README
  says in "Limits worth knowing".
- **The CLI logos**, on the landing page and in the README: Claude Code, Cursor, OpenCode and Hermes with
  their vendors' own marks, and Codex and Antigravity named without one rather than given an invented logo.

### Changed

- **The landing page opens in the dark theme**, and its top-right button shows a sun while the page is dark
  and a moon while it is light — it says what pressing it gives you. Your choice is remembered.
- **The supported CLIs have a row of their own** under the hero, in a line, instead of wrapping inside the
  hero's text column.
- The page asks for its stylesheet with the version in the URL, so a new page never renders over a cached
  older one.

## [0.2.4] — 2026-11-21

### Changed

- **The About panel no longer shows a copyright line or a personal name.** The notice that has to travel
  with a copy of chief is in the app's own licence file (`Chief.app/Contents/Resources/server/LICENSE`),
  which is where the Apache licence asks for it; a menu repeating it added nothing.
- **There are terms, in plain words.** [docs/terms.md](docs/terms.md), and the same page on the site at
  <https://runchief.dev/terms>: chief comes as it is, with no warranty, and nobody is
  liable if using it loses you data, work or time. Nothing in them narrows what the Apache-2.0 licence
  grants you — a terms page cannot, and saying so is the point.

## [0.2.3] — 2026-11-21

### Added

- **chief tells you when there is a newer version.** On launch it asks GitHub for the newest release
  and, when yours is older, offers **Download and Open**: the installer lands in Downloads and opens, so
  updating is the same drag onto Applications as the first install. **Check for Updates…** in the chief
  menu asks again whenever you want, and `CHIEF_NO_UPDATE_CHECK=1` stops the launch check.

  It does not replace itself silently. macOS only lets an app update itself when it is signed with a
  Developer ID and notarized, and chief is neither — so it fetches the installer rather than pretending
  to have installed it. That is also why the landing page no longer says there are no update pings: it
  says what the one request is and how to switch it off.

### Fixed

- **The assistant's cards are readable in the dark theme.** Its answer puts a tinted panel under the
  workflow change (purple) and the schedule (teal), and in the dark theme the purple panel's text was
  near-black on a near-black card — 1.16:1, invisible — because the palette turned the tints dark at one
  end but never defined the `950` step the text used. The schedule card had no dark values at all. Both
  are themed now, and a case fails if any colour the app reaches for is missing from the dark ramp.
- **The landing page's download button is readable in the dark theme.** "Apple silicon · v0.2.2" was mint
  on a lightened mint, 1.1:1.
- **The landing page's nav is on one line.** The links, the Download pill and the theme button now share a
  vertical centre; the pill is taller than a line of text and the links used to sit on its top edge.
- **The quarantine step says what the warning is.** It names the dialog — *"chief" cannot be opened
  because the developer cannot be verified* — and the only button it offers, so someone who has just seen
  it knows which step in the list they are on.

## [0.2.2] — 2026-11-20

### Added

- **Ask chief bot for a schedule.** In the designer, "run this every weekday at 9am" adds one, "pause it"
  pauses the one you just made, and "make it 6pm instead" changes it — and it is listed on the Schedules
  page like any other. chief checks the expression and the workflow's inputs exactly as the form does, so
  a schedule it wrote behaves like one added by hand, and an expression it cannot accept is asked for again
  once and, if it is still wrong, not written at all.

### Fixed

- **The bot no longer loses its reason when a change is refused twice.** When it was asked to correct
  something and its second answer did not contain the correction, the panel said only that nothing had been
  sent; it now shows what was actually wrong with the first one.

## [0.2.1] — 2026-11-20

### Added

- **The `.dmg` installs the way an installer should.** It opens as a window named **chief — drag to
  Applications**, with **chief** on the left and an **Applications** shortcut on the right, and the
  sentence and an arrow drawn behind them at the window's own size. Drag chief onto the shortcut and it
  is installed. The window's name says it even on a machine where macOS cannot arrange the icons.

### Changed

- **The download page keeps up with a release by itself.** The landing page's button and its stated size
  come from the newest release, and the page is now published when the desktop build finishes rather than
  waiting for someone to run it or for the next day's schedule.

### Fixed

- **The `.dmg` build no longer fails on a busy image.** `hdiutil convert` could answer *Resource
  temporarily unavailable* right after the volume was detached, and only on a machine where Finder had
  written the window layout; a release built from such a machine failed with nothing to act on. The
  detach now waits until the image itself is released, not just its mount point, and that one transient
  answer is retried.

## [0.2.0] — 2026-11-20

### Added

- **A landing page**, published at <https://ccwukong.github.io/chief/>, with the screenshots, the
  features and a direct download of the app.
- **A public `.dmg`** on a release, so a download needs no GitHub account.
- **One release per version, named for it**, published automatically when the version in
  `packages/desktop/package.json` goes up: the file is `chief-<version>-apple-silicon.dmg` with its
  `.sha256` beside it, so a download says which version it is and which Mac it is for.
- **Schedules**: a page listing every cron schedule with its expression in words, when it last fired and
  when it fires next, a switch per schedule, and a paginated list.
- **Providers as cards** in Settings: every agent CLI chief can use, whether it was found, its version,
  its path filled in automatically, and a switch. A switched-off CLI is offered nowhere, and a workflow
  that still names one is refused before it starts.
- **One workflow, several agent CLIs**: a step can choose its own CLI, so a personal subscription and a
  work one can share a workflow. The step says so on the canvas.
- **Appearance**: Light, Dark or System, and one text scale for the whole app from Small to Extra large.
- **A warning when chief cannot run anything**: a bar and a notification when no agent CLI is installed,
  or every installed one is switched off, with the way to fix it.
- **chief bot**: say what a workflow should do and watch the steps, prompts and arrows appear on the
  canvas; or open a run that went wrong and ask what happened. It authors workflows before a run and
  reads a run's own record after one, with no tools of its own.
- **Two ways to run chief**, both on the landing page and in the README: the macOS app (a window that
  keeps running after you close it) and the web UI (`npm run chief serve`, then `127.0.0.1:8080`).
- **`npm run dev:desktop`**: the app with live reload — Vite with hot reload, the server under
  `node --watch`, and the app relaunched when the main process changes.
- Desktop app: **closing the window keeps it running**, so runs finish and schedules fire until you quit
  (⌘Q asks first if a run is in flight).
- Desktop app: the menu bar and the Dock say **chief** with chief's icon in a development run too, and the
  menu is a production one (About, Settings…, Services, the Hide items, Hide Others, Show All, Quit;
  File, Edit, View, Window, Help with Copy Diagnostics).

### Changed

- **The download count is now a ledger that cannot go down.** `downloads.json` in the repository records
  the highest number of downloads each version ever had, so the total on the landing page survives an old
  release being pruned — before, pruning an old release lowered the count it was read from. It is a file
  in git, not a database and not a service, and it is refreshed daily and when a release is published.
- **The version in `packages/desktop/package.json` decides when an app is built.** Every push to `main`
  compares it with the newest `v*` tag: higher, and the tag, the build and the release happen by
  themselves; not higher, and nothing is built and no macOS runner is spent. Raising the version is the
  approval, so the *Waiting for review* gate is gone — a change to the plans, the README or the landing
  page ships no new download either way.
- **The download is named in words**: `chief-<version>-apple-silicon.dmg`, never `arm64`, and never
  `-latest`. A versioned name means the landing page resolves the newest release's asset when it builds.
- **Cost and budget figures are hidden** in the app while their usefulness is decided: the run list's
  Cost column, a run's dollars, each step's cost, the assistant's per-answer cost and the budget fields in
  Settings and the designer. They are still recorded and still returned by the API.
- The product is described for **agent CLIs**, not only coding agents: a general assistant with a
  command-line interface can be an adapter.
- Third-party notices are **generated by the build** into `dist/` instead of being a tracked file, and
  they ship inside the app. `NOTICE` is gone: under Apache-2.0 it is optional, and the copyright line in
  `LICENSE` is the attribution that travels.
- Every CLI's own tooltip names **its own program**, instead of all five quoting Claude Code's path.
- The three commands in a run's record are the agent's own: the prompt is **not** put on the command line.

### Fixed

- A stored agent path is **re-detected when it stops existing**, so an upgrade that moves the program does
  not leave chief pointing at nothing.
- A CLI given by `CHIEF_<ADAPTER>_BIN` is no longer written into the settings, where it stayed after the
  variable was gone.
- A typed path is **saved as it is typed**, not only when the field loses focus.
- The designer's canvas no longer shows React Flow's attribution badge; the credit is in the generated
  notices.
- Node 22's `node:sqlite` experimental warning no longer lands on every command's stderr.
- The API answers `Cache-Control: no-store`, so a page cannot read a setting from before it changed.
- The macOS suite runs on macOS: the script sandbox has no Linux backend, so the Linux run reported 51
  unrelated failures.
- **Cancel no longer leaves its spinner spinning.** The button is released when the request is answered
  rather than when the run's whole record has been read again, it reads *Cancelling…* while the cancel is
  in flight, and a run that is still going is polled as well — so a cancelled run shows as cancelled
  without closing and reopening the panel. A page load no longer reads a run's entire transcript.

## [0.1.0] — 2026-11-20

The first public version: the desktop app, the web UI, and the CLI over one local server.

### Added

- **The designer**: drag Agent, Gate, Script and Map blocks onto a canvas, connect them with arrows,
  and write each step's prompt. Autosave — there is no Save button — and a new workflow version only
  once the current one has been run.
- **Runs**: the run list with status and cost, a run's steps over its own diagram, each step's prompt,
  result and cost on it, pause, resume, cancel and **Run again**.
- **Gates**: a run stops where you asked for a say. A gate built from a plain-language instruction (an
  agent writes the form from the earlier results), or a fixed one: pick several, pick one, approve, type.
- **Replay**: every prompt as sent, every reply, tool call and result, stdin, stdout, stderr, exit code,
  gate questions and answers, status changes and errors — recorded as the run happens and never
  re-executed.
- **The assistant**: asks and answers from the record — "what went wrong, and what should I do next?" on
  a run, "which runs failed?" elsewhere. In the designer it builds the workflow with you. It runs
  nothing.
- **Scripts** in Python, shell or Node, always in a macOS sandbox: no network, writes only where you
  grant them, an allowlist for environment variables, protected paths that can never be granted.
- **Saga / revert**: each step reports the side effects it caused, so a run can be undone in reverse
  order; what is irreversible is gated first and listed for you afterwards.
- **Budgets and cost**: a warning level and a hard limit per run, and what each step cost, as the agent
  CLI reports it.
- **Schedules**: cron entries that start a run while chief is running.
- **Five agent CLIs**: Claude Code, Codex, Cursor, Antigravity and OpenCode. MCP servers are whatever
  the CLI is connected to; chief configures none.
- **The desktop app** for macOS: the same server in an Electron window, with your login shell's
  environment so the agent CLIs are found when it is opened from the Finder.
- **The CLI** for scripting and recovery: every operation with `--json`, including `runs replay`,
  `runs ask` and `revert`.
- State in `~/.chief`: `state/chief.db`, `workspace/`, `logs/` and `desktop/` (Electron's profile).
  Nothing is written into the checkout, and no page requires a cloud account.

[Unreleased]: https://github.com/ccwukong/chief/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/ccwukong/chief/releases/tag/v0.2.0
[0.1.0]: https://github.com/ccwukong/chief/releases/tag/v0.1.0
