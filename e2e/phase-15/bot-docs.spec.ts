import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, ROOT_DIR, test } from "../helpers";

const read = (p: string) => readFileSync(join(ROOT_DIR, p), "utf8");
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("E15.118-1 the chief bot design document names only things that exist, and the README points at it", () => {
  const doc = read("docs/chief-bot.md");
  const readme = read("README.md");

  const section = readme.slice(readme.indexOf("## Chief bot"), readme.indexOf("## How a workflow is built"));
  expect(section).toContain("[docs/chief-bot.md](docs/chief-bot.md)");

  const paths = new Set([...doc.matchAll(/(?:^|[\s(`[])((?:packages|docs|e2e|scripts)\/[A-Za-z0-9_./-]+)/gm)].map((m) => m[1].replace(/[.,;:]+$/, "")));
  expect(paths.size, "the document names the code it describes").toBeGreaterThan(6);
  for (const p of paths) expect(existsSync(join(ROOT_DIR, p)), `${p} is named in docs/chief-bot.md but does not exist`).toBe(true);

  const docSettings = new Set([...doc.matchAll(/`(assistant-[a-z-]+)`/g)].map((m) => m[1]));
  const source = code("packages/chief/src/ask.ts") + code("packages/web/src/pages/settings.tsx") + code("packages/chief/src/server/app.ts");
  const readSettings = new Set([...source.matchAll(/"(assistant-[a-z-]+)"/g)].map((m) => m[1]));
  expect([...docSettings].sort()).toEqual([...readSettings].sort());

  expect(doc).toContain("| `assistant-tools` | `read-only` |");
  expect(doc).toContain("| `assistant-mcp` | `none` |");
  const budget = Number(/const DEFAULT_CONTEXT_BUDGET = ([\d_]+)/.exec(code("packages/chief/src/ask.ts"))![1].replace(/_/g, ""));
  expect(budget).toBe(100_000);
  expect(doc).toContain("100,000 tokens by default");
  expect(code("packages/chief/src/ask.ts")).toContain("n >= 10_000");
  expect(doc).toContain("never below 10,000");

  const design = read("packages/chief/src/assistant-design.ts");
  for (const block of ["chief-workflow", "chief-options", "chief-schedule"]) {
    expect(doc, `the document describes ${block}`).toContain("```" + block);
    expect(design, `${block} is a block the reader implements`).toContain(`BLOCK("${block}")`);
  }

  // The regex stops at `?`: a query string in the doc is not part of the registered path.
  const app = read("packages/chief/src/server/app.ts");
  const endpoints = [...doc.matchAll(/`(?:GET|POST|DELETE) (\/api\/[^`\s?]+)/g)].map((m) => m[1]);
  expect(endpoints.length, "the document lists the assistant's endpoints").toBeGreaterThan(5);
  for (const route of endpoints) {
    expect(app, `${route} is documented but not routed`).toContain(`"${route}"`);
  }

  // The doc is hand-wrapped, so the line break may fall anywhere in the phrase.
  expect(doc).toMatch(/one run\s+of an agent CLI/);
  expect(code("packages/chief/src/ask.ts")).toContain("resumeSessionId");
  for (const condition of ["fingerprint", "canonical(", "lastEventId", "countRuns", "retired"]) {
    expect(code("packages/chief/src/ask.ts"), `the resume rule ${condition}`).toContain(condition);
  }
});
