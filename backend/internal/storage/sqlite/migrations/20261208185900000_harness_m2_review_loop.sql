-- +goose Up
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS harness_role_configs (
    scope_type TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    role TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    effort TEXT NOT NULL DEFAULT '',
    fallbacks_json TEXT NOT NULL DEFAULT '[]',
    updated_at TIMESTAMP NOT NULL,
    PRIMARY KEY(scope_type, scope_id, role)
);

CREATE TABLE IF NOT EXISTS harness_review_states (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    active_run_id TEXT NOT NULL DEFAULT '',
    active_pid INTEGER NOT NULL DEFAULT 0,
    active_stage TEXT NOT NULL DEFAULT 'IDLE',
    lint_attempts INTEGER NOT NULL DEFAULT 0,
    qa_fail_count INTEGER NOT NULL DEFAULT 0,
    current_revision TEXT NOT NULL DEFAULT '',
    last_lint_digest TEXT NOT NULL DEFAULT '',
    lint_cmd TEXT NOT NULL DEFAULT '',
    test_cmd TEXT NOT NULL DEFAULT '',
    escalation_locked INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS harness_review_rounds (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    round_no INTEGER NOT NULL,
    revision TEXT NOT NULL,
    status TEXT NOT NULL,
    executor_provider TEXT NOT NULL DEFAULT '',
    executor_model TEXT NOT NULL DEFAULT '',
    reviewer_provider TEXT NOT NULL DEFAULT '',
    reviewer_model TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    findings_json TEXT NOT NULL DEFAULT '[]',
    lint_output TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMP NOT NULL,
    finished_at TIMESTAMP,
    UNIQUE(session_id, stage, revision, round_no)
);

CREATE INDEX IF NOT EXISTS idx_harness_review_states_active_run
    ON harness_review_states(active_run_id);

CREATE INDEX IF NOT EXISTS idx_harness_review_rounds_session_started
    ON harness_review_rounds(session_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_harness_review_rounds_run_id
    ON harness_review_rounds(run_id);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_harness_review_rounds_run_id;
DROP INDEX IF EXISTS idx_harness_review_rounds_session_started;
DROP INDEX IF EXISTS idx_harness_review_states_active_run;
DROP TABLE IF EXISTS harness_review_rounds;
DROP TABLE IF EXISTS harness_review_states;
DROP TABLE IF EXISTS harness_role_configs;
-- +goose StatementEnd
