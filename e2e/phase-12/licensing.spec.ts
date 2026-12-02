import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, ROOT_DIR, test } from "../helpers";

/** Task 12.1: Apache-2.0. */

const read = (p: string) => readFileSync(join(ROOT_DIR, p), "utf8");

test("E12.1-1 the license and the release metadata are in place and complete", () => {
  const license = read("LICENSE");
  expect(license).toContain("Apache License");
  expect(license).toContain("Version 2.0, January 2004");
  expect(license).toContain("END OF TERMS AND CONDITIONS");
  expect(license).toContain("Copyright 2026 Chen Cheng");
  expect(license).not.toContain("[yyyy] [name of copyright owner]"); // the placeholder is filled

  for (const pkg of ["package.json", "packages/chief/package.json", "packages/web/package.json"]) {
    expect(JSON.parse(read(pkg)).license, pkg).toBe("Apache-2.0");
  }

  const contributing = read("CONTRIBUTING.md");
  expect(contributing).toContain("Apache-2.0");
  expect(contributing).toMatch(/relicens|other terms/i);
  expect(contributing).toMatch(/perpetual,\s+worldwide,\s+non-exclusive,\s+royalty-free,\s+irrevocable/i);

  const readme = read("README.md");
  // Any label, as long as it links LICENSE.
  expect(readme).toMatch(/\[[^\]]+\]\(LICENSE\)/);
  expect(readme).toContain("THIRD-PARTY-NOTICES");
  // The copyright notice lives only in LICENSE: not in the README, not in the About panel.
  expect(readme).not.toMatch(/Copyright\s+\d{4}/);
  const main = read("packages/desktop/src/main.ts");
  const about = /setAboutPanelOptions\(\{([\s\S]*?)\}\)/.exec(main)?.[1] ?? "";
  expect(about, "an About panel").toContain("applicationName");
  expect(about).not.toMatch(/copyright|©|Chen Cheng/i);

  const terms = read("docs/terms.md");
  for (const claim of [/as is/i, /without warranty/i, /not liable/i, /Apache License, Version 2\.0/]) expect(terms, String(claim)).toMatch(claim);
  // Terms must not add restrictions on top of the licence.
  expect(terms).toMatch(/nothing on this page\s+takes any of it away|does not change that/i);
  expect(readme).toMatch(/\[[^\]]+\]\(docs\/terms\.md\)/);
  // Notices are generated at build time (15.18), not kept in the tree.
  expect(existsSync(join(ROOT_DIR, "THIRD-PARTY-NOTICES.md"))).toBe(false);
  expect(existsSync(join(ROOT_DIR, "NOTICE"))).toBe(false);
});
