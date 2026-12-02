import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chiefHome, expandDir } from "./paths.ts";
import { runProcess } from "./util/proc.ts";

/** A run's own git worktree on its own branch (17.4), so concurrent runs never share a folder. */
/** `start`: the commit the copy was made at (19.4), what the run's changes are measured from. */
export interface Worktree { repo: string; dir: string; branch: string; start?: string; at_failure?: string }

/** 20.6: what a person changed in the folder between two moments. */
export interface FolderChanges { files: string[]; stat: string; diff: string; truncated: boolean }

/** Beside the home, not in it: a script may never write the home. */
export const worktreeRoot = () => join(dirname(chiefHome()), "worktrees");

async function git(repo: string, args: string[], env: Record<string, string> = {}): Promise<{ ok: boolean; out: string; err: string }> {
  const r = await runProcess({ argv: ["git", "-C", repo, ...args], timeoutMs: 120_000, env: { ...(process.env as Record<string, string>), ...env } });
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
  const start = await git(dir, ["rev-parse", "HEAD"]);
  return { repo, dir, branch, ...(start.ok ? { start: start.out } : {}) };
}

/**
 * 19.4: what the run has changed in its copy since it was made — commits, uncommitted edits and new files — for a
 * person deciding at a gate. `null` when there is nothing to show or git cannot say.
 */
export async function worktreeChanges(wt: Worktree, maxDiff = 20_000): Promise<{ base: string; stat: string; files: string[]; diff: string; truncated: boolean } | null> {
  if (!wt.start || !existsSync(wt.dir)) return null;
  const stat = await git(wt.dir, ["diff", "--stat", wt.start]);
  const diff = await git(wt.dir, ["diff", wt.start]);
  const untracked = await git(wt.dir, ["ls-files", "--others", "--exclude-standard"]);
  if (!stat.ok || !diff.ok) return null;
  const added = untracked.ok && untracked.out ? untracked.out.split("\n") : [];
  const files = [...new Set([...(await git(wt.dir, ["diff", "--name-only", wt.start])).out.split("\n").filter(Boolean), ...added])];
  if (!files.length) return null;
  const text = diff.out + (added.length ? `\n\nNew files not yet added to git:\n${added.map((f) => `  ${f}`).join("\n")}` : "");
  return { base: wt.start.slice(0, 12), stat: stat.out, files, diff: text.length > maxDiff ? text.slice(0, maxDiff) : text, truncated: text.length > maxDiff };
}

/**
 * 20.6: the folder as it is now, as a git tree: tracked and new files, ignored ones left out. Made with a separate index,
 * so neither the files nor the copy's own index change; the blobs go into the repository's object store, as `git stash` would.
 */
export async function folderTree(dir: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  const own = await git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  const index = join(tmpdir(), `chief-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    // Starting from the copy's index only saves rehashing files that did not change.
    if (own.ok && existsSync(own.out)) copyFileSync(own.out, index);
    if (!(await git(dir, ["add", "-A"], { GIT_INDEX_FILE: index })).ok) return null;
    const tree = await git(dir, ["write-tree"], { GIT_INDEX_FILE: index });
    return tree.ok ? tree.out : null;
  } finally {
    rmSync(index, { force: true });
  }
}

/** What changed from one tree to another; `null` when nothing did or git cannot say. */
export async function changesBetween(dir: string, from: string, to: string, maxDiff = 20_000): Promise<FolderChanges | null> {
  if (from === to) return null;
  const names = await git(dir, ["diff", "--name-only", from, to]);
  const stat = await git(dir, ["diff", "--stat", from, to]);
  const diff = await git(dir, ["diff", from, to]);
  if (!names.ok || !stat.ok || !diff.ok || !names.out) return null;
  return { files: names.out.split("\n"), stat: stat.out, diff: diff.out.length > maxDiff ? diff.out.slice(0, maxDiff) : diff.out, truncated: diff.out.length > maxDiff };
}

/** The branch and its commits stay; only uncommitted files go. */
export async function removeWorktree(wt: Worktree): Promise<void> {
  if (!existsSync(wt.dir)) return;
  await git(wt.repo, ["worktree", "remove", "--force", wt.dir]);
  await git(wt.repo, ["worktree", "prune"]);
}
