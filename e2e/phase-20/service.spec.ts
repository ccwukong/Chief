import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CLI, ROOT_DIR, expect, test } from "../helpers";

/** Phase 20.4: Chief keeps running without a window (macOS only since 20.12). */

test("E20.4-1 chief service writes the login item that runs chief serve, reports it and removes it", ({ chief }) => {
  test.skip(process.platform !== "darwin", "launchd only");
  // Never the real LaunchAgents folder, and never launchctl: --no-load.
  const env = { CHIEF_SERVICE_DIR: join(chief.dir, "agents") };
  const file = join(env.CHIEF_SERVICE_DIR, "dev.chief.serve.plist");

  expect(chief.run(["service", "status", "--json"], { env }).json()).toEqual({ file, installed: false });
  const installed = chief.run(["service", "install", "--no-load", "--json"], { env });
  expect(installed.code).toBe(0);
  expect(installed.json()).toEqual({ file, ran: [] });
  const content = readFileSync(file, "utf8");
  for (const part of [process.execPath, CLI, "serve", "--no-open", chief.home]) expect(content, part).toContain(part);
  expect(content).toContain("<key>KeepAlive</key><true/>");
  expect(content).toContain(join(dirname(chief.home), "logs", "serve.log"));
  expect(chief.run(["service", "status"], { env }).stdout).toContain(`installed: ${file}`);

  expect(chief.run(["service", "uninstall", "--no-load", "--json"], { env }).json()).toEqual({ file, removed: true, ran: [] });
  expect(existsSync(file)).toBe(false);
  expect(chief.run(["service", "uninstall", "--no-load"], { env }).stdout).toContain("was not installed");
  const bad = chief.run(["service", "restart"], { env });
  expect(bad.code).not.toBe(0);
  expect(bad.stderr).toContain("install, uninstall or status");
});

test("E20.12-1 on a system other than macOS, sandboxed steps are off and chief service says it runs on macOS only", ({ chief }) => {
  // Chief is built for macOS only (20.12). Another platform is simulated in a child Node, before the modules load.
  const code = `
    Object.defineProperty(process, "platform", { value: "linux" });
    const { sandboxStatus } = await import(${JSON.stringify(join(ROOT_DIR, "packages/chief/src/sandbox/sandbox.ts"))});
    const { servicePlan } = await import(${JSON.stringify(join(ROOT_DIR, "packages/chief/src/service.ts"))});
    let service = null;
    try { servicePlan(); } catch (e) { service = e.message; }
    console.log(JSON.stringify({ sandbox: sandboxStatus(), service }));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: chief.env, encoding: "utf8" });
  expect(r.stderr).toBe("");
  expect(JSON.parse(r.stdout)).toEqual({
    sandbox: { available: false, backend: null, reason: "Chief runs sandboxed steps on macOS only, not on linux" },
    service: "chief service runs on macOS only (a launchd agent), not on linux",
  });
});
