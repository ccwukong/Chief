import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { chiefHome, expandDir } from "./paths.ts";
import { runProcess } from "./util/proc.ts";

/**
 * A run's own copy of a repository (task 17.4): a git worktree on its own branch, so two runs of a workflow that
 * changes code never write into the same folder. Nothing here knows what the run is for — it is `git worktree`, with
 * the three cases a branch name can be in.
 */
export interface Worktree { repo: string; dir: string; branch: string }

/** Where the copies live: beside the home, like the default workspace, because a script may never write the home. */
export const worktreeRoot = () => join(dirname(chiefHome()), "worktrees");

async function git(repo: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const r = await runProcess({ argv: ["git", "-C", repo, ...args], timeoutMs: 120_000, env: process.env as Record<string, string> });
  return { ok: !r.spawnError && r.code === 0, out: r.stdout.trim(), err: (r.spawnError ?? r.stderr.trim()) || `git exited with code ${r.code}` };
}

/**
 * Make the copy. The branch is used as it is when it exists here, taken from `origin` when it exists only there (a
 * pull request someone else opened), and otherwise made from `base` — or from where the repository stands now.
 */
export async function createWorktree(spec: { path: string; branch?: string; base?: string }, baseDir: string, runId: number): Promise<Worktree> {
  const repo = expandDir(spec.path, baseDir);
  if (!existsSync(repo)) throw new Error(`repo: ${repo} does not exist`);
  const top = await git(repo, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) throw new Error(`repo: ${repo} is not a git repository`);
  const branch = spec.branch ?? `chief/run-${runId}`;
  if (!(await git(repo, ["check-ref-format", "--branch", branch])).ok) throw new Error(`repo: "${branch}" is not a valid branch name`);
  const dir = join(worktreeRoot(), `run-${runId}`);
  mkdirSync(worktreeRoot(), { recursive: true });
  // Best effort: a repository without a remote, or a machine that is offline, still gets its copy.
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

/** Remove the copy. The branch stays in the repository, with every commit made on it; only uncommitted files go. */
export async function removeWorktree(wt: Worktree): Promise<void> {
  if (!existsSync(wt.dir)) return;
  await git(wt.repo, ["worktree", "remove", "--force", wt.dir]);
  await git(wt.repo, ["worktree", "prune"]);
}
