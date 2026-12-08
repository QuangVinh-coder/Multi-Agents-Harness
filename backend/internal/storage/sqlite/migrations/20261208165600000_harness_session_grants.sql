-- +goose Up
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS harness_session_grants (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    scope TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    owner_ol_id TEXT NOT NULL DEFAULT '',
    phase TEXT NOT NULL DEFAULT 'PHASE_2',
    approval_status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    decision_note TEXT NOT NULL DEFAULT '',
    decided_at TIMESTAMP,
    updated_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_harness_session_grants_status
    ON harness_session_grants(approval_status);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_harness_session_grants_status;
DROP TABLE IF EXISTS harness_session_grants;
-- +goose StatementEnd
