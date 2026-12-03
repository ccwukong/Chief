-- What a schedule does about an occurrence it missed while `chief serve` was not running (task 21.1):
-- `skip` (as before) or `catch-up`, which fires once for the latest one missed, within seven days.
ALTER TABLE workflow__schedules ADD COLUMN missed TEXT NOT NULL DEFAULT 'skip';
