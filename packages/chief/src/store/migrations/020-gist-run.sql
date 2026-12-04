-- A gist is saved by the person from one run (24.2). `run_id` is that run, so the Gists page
-- and the run page can list what was kept from it. Suggestions are not rows until they are saved.
ALTER TABLE digest__knowledge ADD COLUMN run_id INTEGER;
CREATE INDEX digest__knowledge_run ON digest__knowledge(run_id);
