package store_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestAppendHarnessBatchTrace_MasksPayloadInRowAndEvent(t *testing.T) {
	const secret = `trace "Secret"/0123456789`
	t.Cleanup(secretredact.Register(secret))
	encoded := base64.StdEncoding.EncodeToString([]byte("me:" + secret))
	const sha = "ddb11772ddf37a29307b93eb03ff51aaa2313805"

	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	seedProject(t, s, "proj-trace-redact")
	before, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatal(err)
	}
	payload := map[string]any{
		"summary": "failed: " + secret, "nested": []any{map[string]any{"encoded": encoded}},
		"header": "Authorization: Basic dXNlcjpwYXNz", "db": "Server=x;Password=unregistered;", "password": "plain",
		"big": int64(9007199254740993), "sha": sha, "rev": "snap:0123456789abcdef",
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	clean := `{"z":1, "a":"x < y", "big":9007199254740993}`
	for id, in := range map[string]sqlitestore.AppendHarnessBatchTraceInput{
		"from-map":  {Payload: payload},
		"from-json": {PayloadJSON: string(raw)},
		"clean":     {PayloadJSON: clean},
		"not-json":  {PayloadJSON: "plain text " + secret},
	} {
		in.ID, in.ProjectID, in.BatchID, in.StepKind, in.Status = id, domain.ProjectID("proj-trace-redact"), "batch-1", "LINT_TEST", "FAIL"
		if _, err := s.AppendHarnessBatchTrace(ctx, in); err != nil {
			t.Fatalf("append %s: %v", id, err)
		}
	}

	rows, err := s.ListHarnessBatchTraces(ctx, sqlitestore.ListHarnessBatchTracesFilter{BatchID: "batch-1"})
	if err != nil || len(rows) != 4 {
		t.Fatalf("rows = %d, %v; want 4", len(rows), err)
	}
	for _, row := range rows {
		switch row.ID {
		case "clean":
			if row.PayloadJSON != clean {
				t.Errorf("clean payload rewritten to %s", row.PayloadJSON)
			}
		case "not-json":
			if row.PayloadJSON != "plain text "+secretredact.Placeholder {
				t.Errorf("plain payload = %q", row.PayloadJSON)
			}
		default:
			if !json.Valid([]byte(row.PayloadJSON)) {
				t.Errorf("%s: payload is not valid JSON: %s", row.ID, row.PayloadJSON)
			}
			for _, want := range []string{`"big":9007199254740993`, sha, "snap:0123456789abcdef", secretredact.Placeholder} {
				if !strings.Contains(row.PayloadJSON, want) {
					t.Errorf("%s: payload lost %s: %s", row.ID, want, row.PayloadJSON)
				}
			}
		}
	}

	events, err := s.EventsAfter(ctx, before, 100)
	if err != nil {
		t.Fatal(err)
	}
	appended := 0
	for _, event := range events {
		if string(event.Type) == "harness_trace_appended" {
			appended++
		}
	}
	if appended != 4 {
		t.Fatalf("harness_trace_appended events = %d, want 4", appended)
	}
	everything := fmt.Sprintf("%+v", rows)
	for _, event := range events {
		everything += string(event.Payload)
	}
	escaped, _ := json.Marshal(secret)
	for _, leak := range []string{secret, strings.Trim(string(escaped), `"`), encoded, encoded[4:20], "dXNlcjpwYXNz", "unregistered", `"plain"`} {
		if strings.Contains(everything, leak) {
			t.Errorf("rows or events still hold %q", leak)
		}
	}
}
