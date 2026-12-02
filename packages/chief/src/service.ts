import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { chiefHome } from "./paths.ts";
import { runProcess } from "./util/proc.ts";

/**
 * 20.4: Chief keeps running without a window open — `chief serve --no-open` started at login and restarted if it stops,
 * so schedules, triggers, waits and routed gates go on. macOS: a launchd agent; Linux: a systemd user unit. Run one
 * Chief server per home: not this and the desktop app's own server at the same time.
 *
 * `CHIEF_SERVICE_DIR` puts the file elsewhere and `--no-load` leaves launchctl/systemctl alone (tests only).
 */
const LABEL = "dev.chief.serve";

export interface ServicePlan { platform: "darwin" | "linux"; file: string; content: string; load: string[][]; unload: string[][] }

/** The program to run: this Node and this CLI (the installed bundle, or a checkout's cli.ts). */
function program(): string[] {
  const cli = realpathSync(process.argv[1]);
  return [process.execPath, cli, "serve", "--no-open"];
}

export function servicePlan(): ServicePlan {
  const argv = program();
  const logs = join(dirname(chiefHome()), "logs");
  const env = { CHIEF_HOME: process.env.CHIEF_HOME ?? "", PATH: process.env.PATH ?? "/usr/bin:/bin" };
  if (process.platform === "darwin") {
    const dir = process.env.CHIEF_SERVICE_DIR || join(homedir(), "Library", "LaunchAgents");
    const file = join(dir, `${LABEL}.plist`);
    const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).filter(([, v]) => v).map(([k, v]) => `    <key>${k}</key><string>${xml(v)}</string>`).join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(join(logs, "serve.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(logs, "serve.log"))}</string>
</dict>
</plist>
`;
    const uid = process.getuid?.() ?? 501;
    return { platform: "darwin", file, content, load: [["launchctl", "bootstrap", `gui/${uid}`, file]], unload: [["launchctl", "bootout", `gui/${uid}/${LABEL}`]] };
  }
  if (process.platform === "linux") {
    const dir = process.env.CHIEF_SERVICE_DIR || join(homedir(), ".config", "systemd", "user");
    const file = join(dir, "chief.service");
    const quote = (a: string) => (/[\s"\\]/.test(a) ? `"${a.replace(/["\\]/g, "\\$&")}"` : a);
    const content = `[Unit]
Description=Chief: workflows on your agent CLIs (chief serve)

[Service]
ExecStart=${argv.map(quote).join(" ")}
${Object.entries(env).filter(([, v]) => v).map(([k, v]) => `Environment=${quote(`${k}=${v}`)}`).join("\n")}
Restart=on-failure

[Install]
WantedBy=default.target
`;
    // `restart`, not `--now`: a reinstall must run the new unit, and `enable --now` leaves a running one as it is.
    return { platform: "linux", file, content, load: [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "chief.service"], ["systemctl", "--user", "restart", "chief.service"]], unload: [["systemctl", "--user", "disable", "--now", "chief.service"]] };
  }
  throw new Error(`no service recipe for ${process.platform}`);
}

async function runAll(cmds: string[][]): Promise<string[]> {
  const out: string[] = [];
  for (const argv of cmds) {
    const r = await runProcess({ argv, cwd: homedir(), env: process.env as Record<string, string>, timeoutMs: 30_000 });
    out.push(`${argv.join(" ")}: ${r.code === 0 ? "ok" : `exit ${r.code} ${(r.spawnError ?? r.stderr).trim().slice(0, 200)}`}`);
  }
  return out;
}

export async function installService(opts: { load: boolean }): Promise<{ file: string; ran: string[] }> {
  const plan = servicePlan();
  mkdirSync(dirname(plan.file), { recursive: true });
  mkdirSync(join(dirname(chiefHome()), "logs"), { recursive: true });
  // A reinstall replaces what is running: launchd refuses to load a label it already has, so it is unloaded first.
  const again = existsSync(plan.file) && plan.platform === "darwin";
  writeFileSync(plan.file, plan.content);
  if (!opts.load) return { file: plan.file, ran: [] };
  if (again) await runAll(plan.unload);
  return { file: plan.file, ran: await runAll(plan.load) };
}

export async function uninstallService(opts: { load: boolean }): Promise<{ file: string; removed: boolean; ran: string[] }> {
  const plan = servicePlan();
  const ran = opts.load ? await runAll(plan.unload) : [];
  const removed = existsSync(plan.file);
  // Only the one file this command writes; nothing else is touched.
  if (removed) rmSync(plan.file);
  return { file: plan.file, removed, ran };
}

export function serviceStatus(): { file: string; installed: boolean } {
  const plan = servicePlan();
  return { file: plan.file, installed: existsSync(plan.file) };
}
