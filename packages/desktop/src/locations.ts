import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
/**
 * The wrapper's log and Electron profile live beside the server's state under `~/.chief` (dev plan §3);
 * `CHIEF_HOME` moves them all together, matching how the server derives its workspace.
 */
export function chiefRoot(env: NodeJS.ProcessEnv = process.env): string {
  const home = resolve(env.CHIEF_HOME || join(homedir(), ".chief", "state"));
  return dirname(home);
}
export const logDir = (root: string) => join(root, "logs");
export const logFile = (root: string) => join(logDir(root), "chief.log");
export const profileDir = (root: string) => join(root, "desktop");
