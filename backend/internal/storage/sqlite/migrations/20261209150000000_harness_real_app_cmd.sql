-- +goose Up
-- +goose StatementBegin
ALTER TABLE projects ADD COLUMN real_app_test_cmd TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_review_rounds ADD COLUMN real_app_verified_revision TEXT NOT NULL DEFAULT '';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE harness_review_rounds DROP COLUMN real_app_verified_revision;
ALTER TABLE projects DROP COLUMN real_app_test_cmd;
-- +goose StatementEnd
