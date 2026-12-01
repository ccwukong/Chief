-- A run's takeaway (task 16.10): the short account of a finished run that a person can actually keep in their head —
-- what came out of it, what they decided, what is worth remembering — written from the run's record after it ends.
--
-- It is a *reading* of the record, never a replacement for it: nothing in `run__*` is touched, every point names the
-- step it came from, and the record stays the source of truth the takeaway can always be regenerated from. That is why
-- it lives in a schema of its own (`digest`) instead of as a column on the run.
--
-- `note` is the person's own words. It is theirs, so regenerating the takeaway never overwrites it.
-- A run can be deleted; its takeaway is what the person kept from it, so it stays, marked `source_deleted_at`.
CREATE TABLE digest__takeaways (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL UNIQUE,
  workflow_id INTEGER,
  workflow_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | ready | failed
  body_json TEXT,                              -- { outcome, points[], decisions[], remember[], open[], lessons[], new_since_last[] }
  note TEXT NOT NULL DEFAULT '',
  adapter TEXT,
  model TEXT,
  usage_json TEXT,
  error TEXT,
  source_deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX digest__takeaways_workflow ON digest__takeaways(workflow_name, id);
