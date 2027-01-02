-- Where a conversation was held (26.7): `today`, `chief`, `run:<id>` or `workflow:<name>`. Each place shows its own.
ALTER TABLE assistant__threads ADD COLUMN place TEXT NOT NULL DEFAULT 'chief';
CREATE INDEX assistant__threads_place ON assistant__threads(place, updated_at);
