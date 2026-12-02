import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { chiefHome, expandDir } from "./paths.ts";
import { runProcess } from "./util/proc.ts";

/** A run's own git worktree on its own branch (17.4), so concurrent runs never share a folder. */
export interface Worktree { repo: string; dir: string; branch: string }

/** Beside the home, not in it: a script may never write the home. */
export const worktreeRoot = () => join(dirname(chiefHome()), "worktrees");

async function git(repo: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const r = await runProcess({ argv: ["git", "-C", repo, ...args], timeoutMs: 120_000, env: process.env as Record<string, string> });
  return { ok: !r.spawnError && r.code === 0, out: r.stdout.trim(), err: (r.spawnError ?? r.stderr.trim()) || `git exited with code ${r.code}` };
}

/** Branch: the local one if it exists, else tracked from `origin`, else created from `base` (or HEAD). */
export async function createWorktree(spec: { path: string; branch?: string; base?: string }, baseDir: string, runId: number): Promise<Worktree> {
  const repo = expandDir(spec.path, baseDir);
  if (!existsSync(repo)) throw new Error(`repo: ${repo} does not exist`);
  const top = await git(repo, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) throw new Error(`repo: ${repo} is not a git repository`);
  const branch = spec.branch ?? `chief/run-${runId}`;
  if (!(await git(repo, ["check-ref-format", "--branch", branch])).ok) throw new Error(`repo: "${branch}" is not a valid branch name`);
  const dir = join(worktreeRoot(), `run-${runId}`);
  mkdirSync(worktreeRoot(), { recursive: true });
  // Best effort: no remote or offline still works.
  await git(repo, ["fetch", "--quiet", "origin"]);
  const has = async (ref: string) => (await git(repo, ["rev-parse", "--verify", "--quiet", ref])).ok;
  let made;
  if (await has(`refs/heads/${branch}`)) made = await git(repo, ["worktree", "add", dir, branch]);
  else if (await has(`refs/remotes/origin/${branch}`)) made = await git(repo, ["worktree", "add", "--track", "-b", branch, dir, `origin/${branch}`]);
  else {
    const base = spec.base ? ((await has(`refs/remotes/origin/${spec.base}`)) ? `origin/${spec.base}` : spec.base) : "HEAD";
    made = await git(repo, ["worktree", "add", "-b", branch, dir, base]);
  }
  if (!made.ok) throw new Error(`repo: could not make a copy of ${repo} on branch "${branch}": ${made.err.slice(0, 400)}`);
  return { repo, dir, branch };
}

/** The branch and its commits stay; only uncommitted files go. */
export async function removeWorktree(wt: Worktree): Promise<void> {
  if (!existsSync(wt.dir)) return;
  await git(wt.repo, ["worktree", "remove", "--force", wt.dir]);
  await git(wt.repo, ["worktree", "prune"]);
}
