-- Phase 17: a run can be started by a step of another run, can be queued, and can work in its own copy of a repository.
--
-- `caller_run_id` / `caller_node_run_id`: the `workflow` step that started this run. Not `parent_run_id`, which already
-- means "the run this one continues" (a rerun from a step, a restart) and makes the engine read that run's results.
-- `detached`: the calling step did not wait for this run, so finishing it wakes nobody.
-- `run_key`: what the caller named this piece of work ("review of PROJ-12"), so the same work is not started twice.
-- `queued`: created, and waiting for `chief serve` to have room for it (the `max-runs` setting, or a detached call).
-- `worktree_json`: { repo, dir, branch } when the workflow has `repo:` — the folder this run's steps work in.
ALTER TABLE run__runs ADD COLUMN caller_run_id INTEGER;
ALTER TABLE run__runs ADD COLUMN caller_node_run_id INTEGER;
ALTER TABLE run__runs ADD COLUMN detached INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run__runs ADD COLUMN run_key TEXT;
ALTER TABLE run__runs ADD COLUMN queued INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run__runs ADD COLUMN worktree_json TEXT;
CREATE INDEX IF NOT EXISTS run__runs_key ON run__runs (workflow_id, run_key);
CREATE INDEX IF NOT EXISTS run__runs_caller ON run__runs (caller_run_id);
