import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, ROOT_DIR, test } from "../helpers";

/** Task 15.10: product copy says "agent CLIs", not "coding-agent CLIs". */
const read = (file: string) => readFileSync(join(ROOT_DIR, file), "utf8");

test("E15.10-1 the product is described for agent CLIs, not only coding agents", async ({ chief }) => {
  const help = chief.run(["--help"]);
  expect(help.code).toBe(0);
  const first = help.stdout.split("\n")[0];
  expect(first).toContain("agent CLIs");
  expect(first).not.toContain("coding-agent");

  const main = read("packages/desktop/src/main.ts");
  const credits = main.match(/credits: "([^"]+)"/)?.[1] ?? "";
  expect(credits).toContain("agent CLIs");
  expect(credits).not.toContain("coding-agent");

  const readme = read("README.md");
  // The product is called Chief since 0.4.5 (18.6).
  const opening = readme.slice(readme.indexOf("\n# Chief\n"));
  expect(readme.indexOf("\n# Chief\n"), "the README opens with the name").toBeGreaterThanOrEqual(0);
  // The badge line sits under the title and is longer than the window this used to measure.
  const prose = opening.split("\n").filter((line) => line.trim() && !line.startsWith("[![")).join("\n");
  expect(prose.slice(0, 400)).toContain("AI agents");
  expect(prose.slice(0, 400)).not.toContain("coding agents");

  const helptexts = read("packages/web/src/help.ts");
  expect(helptexts).not.toContain("coding-agent");

  const plan = read("docs/dev-plan.md");
  const what = plan.slice(plan.indexOf("## 1. What chief is"));
  const paragraph = what.slice(0, what.indexOf("- **chief owns**"));
  expect(paragraph).toContain("agent CLIs");
  expect(paragraph).toContain("Claude Code");
  expect(paragraph).toContain("OpenCode");
  expect(paragraph).not.toContain("drives coding-agent CLIs");
});
