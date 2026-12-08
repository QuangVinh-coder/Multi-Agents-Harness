-- +goose Up
-- +goose StatementBegin
ALTER TABLE harness_review_states ADD COLUMN active_reviewer_handle TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_review_states ADD COLUMN active_launch_id TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_review_states ADD COLUMN active_review_session_id TEXT NOT NULL DEFAULT '';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE harness_review_states DROP COLUMN active_review_session_id;
ALTER TABLE harness_review_states DROP COLUMN active_launch_id;
ALTER TABLE harness_review_states DROP COLUMN active_reviewer_handle;
-- +goose StatementEnd
