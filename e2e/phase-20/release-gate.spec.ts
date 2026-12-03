import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT_DIR, expect, test } from "../helpers";

/** 20.13: on CI a failed case runs once more and is reported as flaky; locally a failure is a failure. */
test("E20.13-1 the suite retries a failed case once on CI only, and the docs say a case that needed it is reported as flaky", () => {
  const retries = (env: Record<string, string | undefined>) => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const c = (await import(${JSON.stringify(join(ROOT_DIR, "playwright.config.ts"))})).default; console.log(JSON.stringify(c.retries));`], { cwd: ROOT_DIR, env: { ...process.env, CI: undefined, ...env } as NodeJS.ProcessEnv, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout.trim().split("\n").at(-1)!);
  };
  expect(retries({ CI: "true" }), "on CI").toBe(1);
  expect(retries({}), "locally").toBe(0);
  const flat = (f: string) => readFileSync(join(ROOT_DIR, f), "utf8").replace(/\s+/g, " ");
  expect(flat("docs/desktop.md")).toContain("the log names it as flaky");
  expect(flat("AGENTS.md")).toContain("a flaky case is a defect to fix, not a pass to ignore");
});
