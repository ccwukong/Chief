// The made-up workflow and answers behind the README's pictures and the demo (scripts/record-demo.mjs,
// e2e/tools/take-screenshots.mjs), so both show the same thing.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const WEEKLY_UPDATE = `name: weekly-update
description: Collects what a project shipped this week, lets you pick what to mention, and writes the update.
inputs: { update: { length: half a page } }
input-fields:
  - { path: update.project, label: Project, type: text, required: true, description: "Its name, as you would say it" }
  - { path: update.length, label: Length, type: text }
nodes:
  - id: collect
    type: agent
    mcp: []
    prompt: "Find what was finished this week, in the repository and in the team's notes. Project: {{inputs.update.project}}"
    output-schema: { items: [{ title: string, kind: string }] }
  - id: choose
    type: gate
    kind: select
    message: Which of these should the update mention?
    from: "{{nodes.collect.output.items}}"
    modes: [one-by-one]
  - id: write
    type: agent
    mcp: []
    prompt: "Write the update from what was picked. Length: {{inputs.update.length}}. Picked: {{nodes.choose.output.selected}}"
    output-schema: { update: string }
edges: ["collect -> choose", "choose -> write"]
`;

export const TOPIC_BRIEF = `name: topic-brief
description: Researches a topic and gives you a one-page brief with its sources.
input-fields:
  - { path: brief.topic, label: Topic, type: text, required: true }
nodes:
  - { id: search, type: agent, mcp: [], prompt: "Search for what is known about {{inputs.brief.topic}}. Keep the sources." }
  - { id: brief, type: agent, mcp: [], prompt: "Write a one-page brief from {{nodes.search.output}}", output-schema: { brief: string } }
edges: ["search -> brief"]
`;

const SHIPPED = [
  { title: "Exports of 50,000 rows finish in seconds", kind: "feature" },
  { title: "Dates follow the reader's time zone", kind: "fix" },
  { title: "Scheduled exports arrive by email", kind: "feature" },
  { title: "Renamed two internal tables", kind: "chore" },
];
const UPDATE = "## Export project, this week\n\nLarge exports are fast now, and they can arrive on their own.\n\n- **Faster exports.** 50,000 rows finish in seconds instead of minutes.\n- **Scheduled exports.** Pick a day, and the file arrives by email.\n\n**Next week:** the same for the monthly report.";
const BRIEF = "Heat pumps move heat instead of making it, so one unit of electricity gives about three units of heat.\n\n- **Cost:** most homes break even in six to ten years.\n- **Cold weather:** current models work well below freezing.";

/** Scripted answers for the fake agent CLI. `slow` leaves time to see a step running, for the recording. */
export const demoRules = (slow = false) => {
  const turn = (output, ms, tokens) => ({ ...(slow ? { sleep_ms: ms } : {}), output, tokens });
  return [
    // First, and over_directive: Chief bot is given the workflows' own prompts, which the rules below would match.
    { match: "Write this week's update for the export project", over_directive: true, turns: [{ ...(slow ? { sleep_ms: 1200 } : {}), text: "I can run **weekly-update** for the export project. It asks you what to mention before it writes.\n\n```chief-run\n" + JSON.stringify({ workflow: "weekly-update", inputs: { update: { project: "export" } } }) + "\n```", tokens: { in: 3900, out: 90 } }] },
    { match: "Find what was finished this week", turns: [turn({ items: SHIPPED }, 1500, { in: 8200, out: 310 })] },
    { match: "Write the update from what was picked", turns: [turn({ update: UPDATE }, 1500, { in: 2100, out: 240 })] },
    { match: "Search for what is known about", turns: [turn({ found: 6 }, 0, { in: 9400, out: 520 })] },
    { match: "Write a one-page brief", turns: [turn({ brief: BRIEF }, 0, { in: 2600, out: 330 })] },
  ];
};

/** Writes the demo workflows' files and returns their paths, for `chief workflow import`. */
export function demoWorkflows(dir) {
  return [["topic-brief", TOPIC_BRIEF], ["weekly-update", WEEKLY_UPDATE]].map(([name, text]) => {
    const file = join(dir, `${name}.yaml`);
    writeFileSync(file, text);
    return file;
  });
}
