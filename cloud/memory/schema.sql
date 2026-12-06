-- homebase memory. One row per fact. Forgotten rows stay, marked deleted, so nothing is hard-deleted.
CREATE TABLE IF NOT EXISTS memories (
    name        TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    type        TEXT NOT NULL DEFAULT 'note',
    body        TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT '',
    created     TEXT NOT NULL,
    updated     TEXT NOT NULL,
    changed_at  TEXT NOT NULL,
    deleted     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS memories_changed ON memories (changed_at);
