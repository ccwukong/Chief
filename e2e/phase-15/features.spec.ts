import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, ROOT_DIR, test } from "../helpers";

// Task 15.24: cost figures and budgets are hidden behind flags, not removed.
const read = (p: string) => readFileSync(join(ROOT_DIR, p), "utf8");

test("E15.24-1 the cost figures and budgets are hidden behind two flags, and the data is still recorded", () => {
  const flags = read("packages/web/src/features.ts");
  expect(flags).toContain("export const SHOW_COST = false");
  expect(flags).toContain("export const SHOW_BUDGETS = false");

  const gated = {
    "packages/web/src/pages/runs.tsx": ["SHOW_COST"],
    "packages/web/src/pages/run-detail.tsx": ["SHOW_COST", "SHOW_BUDGETS"],
    "packages/web/src/pages/designer.tsx": ["SHOW_BUDGETS"],
    "packages/web/src/pages/settings.tsx": ["SHOW_BUDGETS"],
    "packages/web/src/designer/panel.tsx": ["SHOW_COST"],
    "packages/web/src/assistant.tsx": ["SHOW_COST"],
  };
  for (const [file, needed] of Object.entries(gated)) {
    const text = read(file);
    for (const flag of needed) expect(text, `${file} uses ${flag}`).toContain(flag);
  }

  expect(read("packages/web/src/pages/runs.tsx")).toMatch(/\{SHOW_COST && <TableHead[^>]*>Cost<\/TableHead>\}/);
  expect(read("packages/web/src/pages/run-detail.tsx")).toContain("{SHOW_COST ? ` · ${usd(run.cost_usd)}` : \"\"}");
  expect(read("packages/web/src/pages/settings.tsx")).toContain("{SHOW_BUDGETS && (");
  expect(read("packages/web/src/pages/designer.tsx")).toContain("{SHOW_BUDGETS && <>");

  expect(read("packages/chief/src/engine/context.ts")).toContain("cost_usd");
  expect(read("packages/chief/src/ops.ts")).toMatch(/budget:/);
  // Hiding the field must not stop Settings sending the stored budget back.
  expect(read("packages/web/src/pages/settings.tsx")).toContain('"default-budget": budget');
});
