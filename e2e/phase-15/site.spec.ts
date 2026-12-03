import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, ROOT_DIR, test } from "../helpers";

/** Tasks 15.20, 15.36, 15.27: the landing page lives in ccwukong/chief-site and is built from this repo's assets. */

const read = (p: string) => readFileSync(join(ROOT_DIR, p), "utf8");

test("E15.20-1 this repository still supplies everything the landing page is built from, and says where it lives", () => {
// chief-site's `scripts/build.mjs` fetches these paths by name.
  expect(existsSync(join(ROOT_DIR, "packages/desktop/package.json")), "the version the button states").toBe(true);
  expect(existsSync(join(ROOT_DIR, "packages/web/public/logo.svg")), "the logo").toBe(true);
  const logos = readdirSync(join(ROOT_DIR, "docs/logos")).filter((n) => /\.(svg|png)$/.test(n));
  // Claude, OpenAI (dark and light), Antigravity, OpenCode: Hermes's mark went with its adapter (21.5).
  expect(logos.length, "the vendor marks").toBeGreaterThanOrEqual(5);
  const shots = readdirSync(join(ROOT_DIR, "docs/screenshots")).filter((n) => n.endsWith(".png"));
  expect(shots.length, "the screenshots").toBeGreaterThanOrEqual(6);
  const sources = read("docs/logos/readme.md");
  for (const file of logos) expect(sources, `the source of ${file}`).toContain(file);

  const readme = read("README.md");
  expect(readme).toContain("https://runchief.dev");
  expect(readme).not.toContain("ccwukong.github.io/chief");
});

test("E15.36-1 the page lives in its own repository, deployed to Cloudflare Pages, and nothing here builds it", () => {
  expect(existsSync(join(ROOT_DIR, "site")), "no site/ folder in this repository").toBe(false);
  expect(existsSync(join(ROOT_DIR, "scripts/build-site.mjs")), "no site builder here").toBe(false);
  expect(existsSync(join(ROOT_DIR, ".github/workflows/pages.yml")), "no Pages workflow here").toBe(false);

  const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  expect(Object.keys(pkg.scripts).filter((k) => k.startsWith("site"))).toEqual([]);

// No spec still reads `site/` or runs the old builder.
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== ".tmp") walk(p); continue; }
      if (!p.endsWith(".spec.ts")) continue;
// This file names the removed paths only to assert they are gone.
      if (p.endsWith(join("phase-15", "site.spec.ts"))) continue;
      const text = readFileSync(p, "utf8");
      if (/readFileSync\(\s*join\(ROOT_DIR,\s*["'`]site\/|["'`]scripts\/build-site\.mjs["'`]|execFileSync\([^)]*build-site/.test(text)) {
        offenders.push(p.slice(ROOT_DIR.length + 1));
      }
    }
  };
  walk(join(ROOT_DIR, "e2e"));
  expect(offenders, "cases that still read the removed site").toEqual([]);

  const plan = read("docs/dev-plan.md");
  expect(plan).toContain("ccwukong/chief-site");
  expect(plan).toContain("runchief.dev");
});

test("E15.27-1 chief bot's screenshot comes from a real exchange in the designer", () => {
  const script = read("e2e/tools/take-screenshots.mjs");
  expect(script).toContain('shot("chief-bot.png")');
  expect(script).toContain('[data-testid="nav-assistant"]');
  expect(script).toContain('[data-testid="assistant-question"]');
  expect(script).toContain('[data-testid="assistant-send"]');
  expect(script).toContain('[data-testid="flow-node-collect"]');
  expect(script).toContain("chief-workflow");
  expect(script).toContain("Build a weekly review");
  expect(existsSync(join(ROOT_DIR, "docs/screenshots/chief-bot.png"))).toBe(true);
});
