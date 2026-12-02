import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CLI, ROOT_DIR, expect, test } from "../helpers";

/** Phase 20.4: Chief keeps running without a window, and the script sandbox on Linux. */

test("E20.4-1 chief service writes the login item that runs chief serve, reports it and removes it", ({ chief }) => {
  test.skip(process.platform !== "darwin" && process.platform !== "linux", "launchd or systemd only");
  // Never the real LaunchAgents or systemd folder, and never launchctl/systemctl: --no-load.
  const env = { CHIEF_SERVICE_DIR: join(chief.dir, "agents") };
  const file = join(env.CHIEF_SERVICE_DIR, process.platform === "darwin" ? "dev.chief.serve.plist" : "chief.service");

  expect(chief.run(["service", "status", "--json"], { env }).json()).toEqual({ file, installed: false });
  const installed = chief.run(["service", "install", "--no-load", "--json"], { env });
  expect(installed.code).toBe(0);
  expect(installed.json()).toEqual({ file, ran: [] });
  const content = readFileSync(file, "utf8");
  for (const part of [process.execPath, CLI, "serve", "--no-open", chief.home]) expect(content, part).toContain(part);
  if (process.platform === "darwin") {
    expect(content).toContain("<key>KeepAlive</key><true/>");
    expect(content).toContain(join(dirname(chief.home), "logs", "serve.log"));
  } else expect(content).toContain("Restart=on-failure");
  expect(chief.run(["service", "status"], { env }).stdout).toContain(`installed: ${file}`);

  expect(chief.run(["service", "uninstall", "--no-load", "--json"], { env }).json()).toEqual({ file, removed: true, ran: [] });
  expect(existsSync(file)).toBe(false);
  expect(chief.run(["service", "uninstall", "--no-load"], { env }).stdout).toContain("was not installed");
  const bad = chief.run(["service", "restart"], { env });
  expect(bad.code).not.toBe(0);
  expect(bad.stderr).toContain("install, uninstall or status");
});

test("E20.4-2 the Linux sandbox cuts the network, binds only the working folders, hides secrets and keeps hooks read-only", ({ chief }) => {
  // bwrap itself is not on this machine; the argument list it would be given is what Chief decides, so that is checked.
  const fakeHome = join(chief.dir, "h");
  const code = `
    const { bwrapArgv } = await import(${JSON.stringify(join(ROOT_DIR, "packages/chief/src/sandbox/sandbox.ts"))});
    const sb = { cwd: "${fakeHome}/proj", write: ["${fakeHome}/out"], network: false, env: [] };
    const exists = (p) => [".ssh", ".netrc", ".zshrc", ".config/systemd"].some((s) => p === "${fakeHome}/" + s) || p === process.env.CHIEF_HOME;
    const isDir = (p) => !p.endsWith(".netrc") && !p.endsWith(".zshrc");
    const off = bwrapArgv(["/bin/sh", "-c", "echo hi"], sb, process.env.CHIEF_HOME + "/runs/1/2", exists, isDir);
    const on = bwrapArgv(["true"], { ...sb, network: true }, "/s", () => false, () => false);
    console.log(JSON.stringify({ off, on }));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...chief.env, HOME: fakeHome }, encoding: "utf8" });
  expect(r.stderr).toBe("");
  const { off, on } = JSON.parse(r.stdout);
  const joined = off.join(" ");
  expect(off.slice(1, 5)).toEqual(["--ro-bind", "/", "/", "--dev"]);
  expect(off).toContain("--unshare-net");
  expect(on, "network granted").not.toContain("--unshare-net");
  expect(joined).toContain(`--bind ${fakeHome}/proj ${fakeHome}/proj`);
  expect(joined).toContain(`--bind ${fakeHome}/out ${fakeHome}/out`);
  expect(joined).toContain(`--tmpfs ${fakeHome}/.ssh`);
  expect(joined).toContain(`--ro-bind /dev/null ${fakeHome}/.netrc`);
  expect(joined).toContain(`--tmpfs ${chief.home}`);
  expect(joined).toContain(`--ro-bind ${fakeHome}/.zshrc ${fakeHome}/.zshrc`);
  expect(joined, "a login item cannot be added from a script").toContain(`--ro-bind ${fakeHome}/.config/systemd`);
  // Chief's home is hidden, and the scratch folder inside it is bound after, so the script can still write there.
  const scratch = `${chief.home}/runs/1/2`;
  expect(off.lastIndexOf(scratch)).toBeGreaterThan(off.indexOf(chief.home));
  expect(off.slice(-6)).toEqual(["--chdir", `${fakeHome}/proj`, "--", "/bin/sh", "-c", "echo hi"]);
});
