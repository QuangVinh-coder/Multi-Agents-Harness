-- +goose NO TRANSACTION
-- +goose Up
-- +goose StatementBegin
-- Widen change_log.event_type CHECK to allow harness_grant_updated and
-- harness_review_updated without dropping or invalidating any existing CDC
-- triggers or indexes on change_log.
PRAGMA writable_schema=ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    '''bot_deleted''
        )',
    '''bot_deleted'',
            ''harness_grant_updated'',
            ''harness_review_updated''
        )'
)
WHERE type = 'table' AND name = 'change_log';

PRAGMA writable_schema=RESET;

CREATE TEMP TABLE harness_m2_changelog_guard (
    widened INTEGER CHECK (widened = 1)
);
INSERT INTO harness_m2_changelog_guard
SELECT COUNT(*)
FROM sqlite_schema
WHERE type = 'table' AND name = 'change_log'
  AND instr(sql, '''harness_grant_updated''') > 0
  AND instr(sql, '''harness_review_updated''') > 0;
DROP TABLE harness_m2_changelog_guard;

ALTER TABLE harness_session_grants ADD COLUMN base_revision TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_session_grants ADD COLUMN locked_role_configs_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE harness_review_states ADD COLUMN active_pid_started_at TIMESTAMP;
ALTER TABLE harness_review_states ADD COLUMN review_status TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_review_states ADD COLUMN stale_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_review_states ADD COLUMN stale_at TIMESTAMP;
ALTER TABLE harness_review_states ADD COLUMN needs_you_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_review_states ADD COLUMN violating_files_json TEXT NOT NULL DEFAULT '[]';

CREATE INDEX IF NOT EXISTS idx_harness_review_states_status
    ON harness_review_states(review_status);

ALTER TABLE projects ADD COLUMN lint_cmd TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN test_cmd TEXT NOT NULL DEFAULT '';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_harness_review_states_status;

ALTER TABLE projects DROP COLUMN test_cmd;
ALTER TABLE projects DROP COLUMN lint_cmd;

ALTER TABLE harness_review_states DROP COLUMN violating_files_json;
ALTER TABLE harness_review_states DROP COLUMN needs_you_reason;
ALTER TABLE harness_review_states DROP COLUMN stale_at;
ALTER TABLE harness_review_states DROP COLUMN stale_reason;
ALTER TABLE harness_review_states DROP COLUMN review_status;
ALTER TABLE harness_review_states DROP COLUMN active_pid_started_at;

ALTER TABLE harness_session_grants DROP COLUMN locked_role_configs_json;
ALTER TABLE harness_session_grants DROP COLUMN base_revision;

DELETE FROM change_log WHERE event_type IN ('harness_grant_updated', 'harness_review_updated');

PRAGMA writable_schema=ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    '''bot_deleted'',
            ''harness_grant_updated'',
            ''harness_review_updated''
        )',
    '''bot_deleted''
        )'
)
WHERE type = 'table' AND name = 'change_log';

PRAGMA writable_schema=RESET;
-- +goose StatementEnd
