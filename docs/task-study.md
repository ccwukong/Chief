# Task study: how much of a role's work Chief can carry

What to build next for Chief is decided by measuring, not by guessing (task 18.1). This page is the
method: a one-week log kept by the people Chief is for, the three labels every task gets, how the
share Chief can carry is read from it, and the four measures the work is judged by.

## Why

The review that started Phase 18 estimated, for the work where an agent could help, that a workflow
tool can carry about **35–40%** of an engineer's, **60–65%** of an engineering manager's and
**50–55%** of a product owner's. Those numbers were judgement. The study replaces them with a count,
and shows which kind of work is missing for each role, so the next phase builds for the largest gap.

## Who and how long

- **Three to five people per role**: software engineers, engineering managers, product owners. One
  or two people whose work is research or analysis (an analyst, someone evaluating a technology) are
  worth adding: their work is not code, and Chief is not only for code.
- **Five working days in a row**, an ordinary week: not a release week, not a week of leave.
- Each person keeps their own log. Nothing is collected automatically: Chief has no telemetry, and
  the study does not add any.

## What to log

One row per task where an agent helped, or could have. Leave out what no agent could help with
(a 1:1, an interview, a hiring decision): the study measures the share of the work an agent can help
with, not the share of the day.

| Column | What to write |
|---|---|
| Date | The day |
| Person | A name or a nickname, the same all week: it counts people per role, and is never published |
| Role | engineer, engineering manager, product owner, research |
| Task | One line, with nothing confidential: "review a teammate's pull request", "turn a PRD into Jira stories" |
| Label | *ask*, *do with me* or *do for me* (below) |
| How often | once, per ticket or pull request, daily, weekly, monthly |
| Tools it touched | The services and programs: GitHub, Jira, Slack, the repository, a browser, a spreadsheet… |
| Minutes | Roughly, the person's own time |
| Could Chief run it today? | yes, partly or no, and in a few words why not |

Start from [task-study-log.csv](task-study-log.csv): it has the columns and two sample rows (their
person starts with `example`, so they are left out of the numbers). A spreadsheet works too; export it
as CSV with the same column names:

```csv
date,person,role,task,label,how_often,tools,minutes,chief_today,why_not
2026-12-07,dana,engineering manager,morning triage of Slack and Jira,do for me,daily,"Slack, Jira",25,partly,needs my approval in Slack not in Chief
```

Write the *why not* in a few plain words, the same words for the same reason, so they group.

## The three labels

| Label | What it is | Examples |
|---|---|---|
| **ask** | A question answered now, from what you have | "What is blocking this epic?", "Summarise this thread", "What did customers say about calendar sync?" |
| **do with me** | Work you steer as it happens, minute by minute | Debugging, exploring a codebase, writing a document together, a design spike |
| **do for me** | Work you could hand over and approve at the end, or at a few points | A review-and-fix loop on a pull request, the morning triage, release notes, turning a PRD into stories, a weekly status report |

When a task is two of these, label it by the part that took most of the time.

## How the share is read

Put everyone's CSV files in one folder and run:

```sh
node scripts/task-study.mjs study-logs/            # a Markdown table, for docs/task-study-results.md
node scripts/task-study.mjs study-logs/ --json     # every number
```

It reads only the files it is given, leaves out the sample rows, and lists any row it cannot read
instead of guessing. For each role, over everyone in it, it computes:

1. **The do-for-me share** = minutes of *do for me* tasks ÷ minutes of all logged tasks. This is the
   ceiling for a workflow tool: the part of the work that has the shape of a workflow.
2. **Chief's share today** = minutes of *do for me* tasks marked *yes* + half the minutes of those
   marked *partly*, ÷ minutes of all logged tasks.
3. **The gaps** = the *why not* answers of the *partly* and *no* rows, grouped. The largest group is
   the next thing to build.

Compare each role's two numbers with the estimates above. A role whose do-for-me share is far below
its estimate is not where Chief should invest; a role whose share today is far below its do-for-me
share is where the gaps are.

## What success means

The work of Stage 1 and after is judged by four measures:

| Measure | Target | How it is checked |
|---|---|---|
| **No silent failure** | Zero: a step that could not do its task never ends as completed | E18.2-1 (a blocked agent fails its step), run with the whole suite before every release (18.5) |
| **Templates are proven** | Every published template ran against real services in the last 30 days | The `## Verified` section of each template's README in the templates repository (date, versions, what it ran against, cost), required by its validator; its weekly `verified` workflow fails, naming the template, when a date is older than 30 days. First recorded 2026-12-02: all 8 |
| **The measured share** | Each role's share today approaches its do-for-me share | This study, repeated after each phase that targets a gap |
| **People rely on it** | People running three or more scheduled or triggered workflows a week | Asked at the end of the study week (Chief counts nothing on its own) |

## When the study has run

The result goes in `docs/task-study-results.md`: the table the script prints, the date, how many
people took part per role, and what the result means for the next phase. Task 18.14 is done when that
file exists.
