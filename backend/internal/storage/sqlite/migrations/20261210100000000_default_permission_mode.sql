-- +goose Up
-- +goose StatementBegin
ALTER TABLE app_settings ADD COLUMN default_permission_mode TEXT NOT NULL DEFAULT '';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE app_settings DROP COLUMN default_permission_mode;
-- +goose StatementEnd
