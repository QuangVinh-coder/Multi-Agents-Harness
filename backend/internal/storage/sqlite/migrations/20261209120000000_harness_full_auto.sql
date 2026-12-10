-- +goose NO TRANSACTION
-- +goose Up
-- +goose StatementBegin
-- Widen change_log.event_type CHECK to allow harness_full_auto_updated without
-- dropping or invalidating any existing CDC triggers or indexes on change_log.
PRAGMA writable_schema=ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    '''harness_review_updated''
        )',
    '''harness_review_updated'',
            ''harness_full_auto_updated''
        )'
)
WHERE type = 'table' AND name = 'change_log';

PRAGMA writable_schema=RESET;

CREATE TEMP TABLE harness_full_auto_changelog_guard (
    widened INTEGER CHECK (widened = 1)
);
INSERT INTO harness_full_auto_changelog_guard
SELECT COUNT(*)
FROM sqlite_schema
WHERE type = 'table' AND name = 'change_log'
  AND instr(sql, '''harness_full_auto_updated''') > 0;
DROP TABLE harness_full_auto_changelog_guard;

ALTER TABLE harness_review_states ADD COLUMN initial_exec_done INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS harness_full_auto_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('until_done', 'timed')),
    duration_hours REAL NOT NULL DEFAULT 8,
    status TEXT NOT NULL CHECK (status IN ('RUNNING', 'STOPPING', 'COMPLETED', 'STOPPED', 'TIMED_OUT')),
    started_at TIMESTAMP NOT NULL,
    deadline_at TIMESTAMP,
    stopped_at TIMESTAMP,
    total_count INTEGER NOT NULL DEFAULT 0,
    done_count INTEGER NOT NULL DEFAULT 0,
    blocked_count INTEGER NOT NULL DEFAULT 0,
    integration_session_id TEXT NOT NULL DEFAULT '',
    role_summary_json TEXT NOT NULL DEFAULT '{}',
    updated_at TIMESTAMP NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_harness_full_auto_active_project
    ON harness_full_auto_runs(project_id)
    WHERE status IN ('RUNNING', 'STOPPING');

CREATE INDEX IF NOT EXISTS idx_harness_full_auto_runs_project_updated
    ON harness_full_auto_runs(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS harness_full_auto_items (
    batch_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    worktree_path TEXT NOT NULL,
    seq_order INTEGER NOT NULL DEFAULT 0,
    is_integration INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'DONE', 'BLOCKED', 'SKIPPED')),
    block_reason TEXT NOT NULL DEFAULT '',
    handoff_revision TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMP NOT NULL,
    PRIMARY KEY (batch_id, session_id),
    FOREIGN KEY (batch_id) REFERENCES harness_full_auto_runs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_harness_full_auto_items_worktree
    ON harness_full_auto_items(batch_id, worktree_path, seq_order);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_harness_full_auto_items_worktree;
DROP TABLE IF EXISTS harness_full_auto_items;
DROP INDEX IF EXISTS idx_harness_full_auto_runs_project_updated;
DROP INDEX IF EXISTS idx_harness_full_auto_active_project;
DROP TABLE IF EXISTS harness_full_auto_runs;

ALTER TABLE harness_review_states DROP COLUMN initial_exec_done;

DELETE FROM change_log WHERE event_type = 'harness_full_auto_updated';

PRAGMA writable_schema=ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    '''harness_review_updated'',
            ''harness_full_auto_updated''
        )',
    '''harness_review_updated''
        )'
)
WHERE type = 'table' AND name = 'change_log';

PRAGMA writable_schema=RESET;
-- +goose StatementEnd
