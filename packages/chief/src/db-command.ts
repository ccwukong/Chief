import { resolve } from "node:path";

/**
 * The read-only query command Chief bot may run. Claude Code is allowed `Bash(<this>:*)` and nothing else
 * in the shell: the text is this process's own program and entry point, so `db` is the same binary that is serving.
 */
export function chiefDbInvocation(): string {
  const script = process.argv[1] ? resolve(process.argv[1]) : "";
  return script ? `${process.execPath} ${script} db` : "";
}
