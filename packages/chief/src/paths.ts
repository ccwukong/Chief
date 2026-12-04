import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/** `~/.chief/state`, or `CHIEF_HOME` (each e2e case sets its own). Never inside a checkout. */
export function chiefHome(): string {
  const dir = resolve(process.env.CHIEF_HOME || join(homedir(), ".chief", "state"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * `~/.chief`: state, workspace, logs and the desktop profile live here.
 * `CHIEF_HOME` is the state folder, so this is its parent (the same layout the desktop app uses).
 */
export function chiefRoot(): string {
  return dirname(chiefHome());
}

/** Folder for workflows with no directory of their own: beside the home, never in it (scripts may not touch the home). */
export function defaultWorkspace(): string {
  const home = chiefHome();
  return join(dirname(home), basename(home) === "workspace" ? "workspace-workspace" : "workspace");
}

export const dbPath = () => join(chiefHome(), "chief.db");

/** `~/x`, absolute, or relative to the workflow's folder. */
export const expandDir = (p: string, base: string) => (p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : isAbsolute(p) ? p : resolve(base, p));

/** An agent step's `cwd`, or the workflow's folder; its MCP servers are that folder's. */
export const agentFolder = (node: { cwd?: string } | null | undefined, baseDir: string) => resolve(node?.cwd ? expandDir(node.cwd, baseDir) : baseDir);

/** Per-node-run scratch directory, the only place a sandboxed script may always write. */
export function scratchDir(runId: number, nodeRunId: number): string {
  const dir = join(chiefHome(), "runs", String(runId), String(nodeRunId));
  mkdirSync(dir, { recursive: true });
  return dir;
}
