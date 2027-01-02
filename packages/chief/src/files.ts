import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import YAML from "yaml";
import { chiefHome } from "./paths.ts";

/**
 * 19.5: files a step makes are kept as the run's outputs. A snapshot of the step's folder before it runs is compared
 * with the folder after it completes; what is new or changed is copied into chief's home (the folder itself may be a
 * worktree that goes away when the run ends) and listed on the step.
 */

const SKIP = new Set([".git", "node_modules", ".venv", "__pycache__", ".DS_Store"]);
const MAX_ENTRIES = 20_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_KEPT = 50;

export type Snapshot = Map<string, { mtimeMs: number; size: number }> | null;
export interface KeptFile { path: string; size: number; sha256: string }

/** `null` when the folder is too big to watch (a home directory, a monorepo): nothing is kept for such a step. */
export function snapshot(dir: string): Snapshot {
  const out = new Map<string, { mtimeMs: number; size: number }>();
  if (!existsSync(dir)) return out;
  const walk = (d: string): boolean => {
    let names: string[];
    try { names = readdirSync(d); } catch { return true; }
    for (const name of names) {
      if (SKIP.has(name)) continue;
      const p = join(d, name);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (!walk(p)) return false; }
      else if (st.isFile()) {
        out.set(relative(dir, p), { mtimeMs: st.mtimeMs, size: st.size });
        if (out.size > MAX_ENTRIES) return false;
      }
    }
    return true;
  };
  return walk(dir) ? out : null;
}

/** The folder a run's kept files live in. */
export const keptDir = (runId: number, nodeRunId: number) => join(chiefHome(), "runs", String(runId), "files", String(nodeRunId));

/**
 * 26.13: a value too large for a step's prompt, as a file the step reads; returns its path. Objects are YAML, not JSON:
 * JSON puts a long text on one line, and the CLIs' file readers cut long lines.
 */
export function keepInput(runId: number, nodeRunId: number, ref: string, value: unknown): string {
  const dir = join(chiefHome(), "runs", String(runId), "inputs", String(nodeRunId));
  mkdirSync(dir, { recursive: true });
  const name = `${ref.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|-+$/g, "").slice(0, 80)}-${createHash("sha256").update(ref).digest("hex").slice(0, 8)}`;
  const path = join(dir, `${name}.${typeof value === "string" ? "txt" : "yaml"}`);
  writeFileSync(path, typeof value === "string" ? value : YAML.stringify(value, { lineWidth: 0, blockQuote: "literal", aliasDuplicateObjects: false }));
  return path;
}

/** Copy what changed since `before` into chief's home and say what it was. */
export function keepChanged(dir: string, before: Snapshot, runId: number, nodeRunId: number): { files: KeptFile[]; skipped: string[] } {
  if (!before) return { files: [], skipped: [] };
  const after = snapshot(dir);
  if (!after) return { files: [], skipped: [] };
  const changed = [...after].filter(([p, s]) => { const b = before.get(p); return !b || b.mtimeMs !== s.mtimeMs || b.size !== s.size; }).map(([p]) => p).sort();
  const files: KeptFile[] = [], skipped: string[] = [];
  for (const p of changed) {
    const size = after.get(p)!.size;
    if (size > MAX_FILE_BYTES || files.length >= MAX_KEPT) { skipped.push(p); continue; }
    const target = join(keptDir(runId, nodeRunId), p);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(dir, p), target);
    files.push({ path: p, size, sha256: createHash("sha256").update(readFileSync(target)).digest("hex") });
  }
  return { files, skipped };
}

/** A kept file's absolute path, or `null` when the path is not one that was kept (or tries to leave the folder). */
export function keptFile(runId: number, nodeRunId: number, path: string, kept: KeptFile[] | undefined): string | null {
  if (!kept?.some((f) => f.path === path)) return null;
  const root = keptDir(runId, nodeRunId);
  const full = resolve(root, path);
  if (!full.startsWith(root + sep) || !existsSync(full)) return null;
  return full;
}
