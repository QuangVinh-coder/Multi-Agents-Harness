-- +goose Up
-- +goose StatementBegin
ALTER TABLE harness_session_grants ADD COLUMN qa_dispatch_status TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_session_grants ADD COLUMN qa_dispatch_token TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_session_grants ADD COLUMN qa_dispatch_owner TEXT NOT NULL DEFAULT '';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE harness_session_grants DROP COLUMN qa_dispatch_owner;
ALTER TABLE harness_session_grants DROP COLUMN qa_dispatch_token;
ALTER TABLE harness_session_grants DROP COLUMN qa_dispatch_status;
-- +goose StatementEnd
