-- What several runs say together (task 16.14): recurring ideas, changes they suggest to a workflow, and workflows
-- they suggest making. One row per reading of the takeaways; the newest ready one is what the Library shows.
--
-- `through_takeaway_id`: the newest takeaway this reading saw, so "how many are new since" is a count and not a guess.
-- `covers_json`: the run ids it was given, the only runs an item in it may cite.
CREATE TABLE digest__patterns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | ready | failed
  body_json TEXT,                              -- { ideas[], improve[], create[] }
  covers_json TEXT,
  through_takeaway_id INTEGER NOT NULL DEFAULT 0,
  adapter TEXT,
  model TEXT,
  usage_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
