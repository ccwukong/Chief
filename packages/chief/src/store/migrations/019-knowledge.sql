-- Standing knowledge distilled from takeaways (task 24.1). One row is an idea that outlives a run,
-- not a copy of the run's record. The takeaway stays the reading of one run; this is what remains
-- after those readings are folded together.
--
-- `status`: standing (on the short list), folded (seen, waiting until a later run repeats it or it is pinned),
-- retired (a later reading replaced it), dismissed (the person removed it; a repeat does not bring it back).
-- `sources_json`: the takeaways and runs the sentence rests on. The person's `note` is kept when a reading is rewritten.
CREATE TABLE digest__knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'idea',          -- idea | change | workflow
  status TEXT NOT NULL DEFAULT 'standing',    -- standing | folded | retired | dismissed
  statement TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  next TEXT NOT NULL DEFAULT '',
  step TEXT,
  proposal TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  sources_json TEXT NOT NULL DEFAULT '[]',
  replaced_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX digest__knowledge_workflow ON digest__knowledge(workflow_name, status, id);
