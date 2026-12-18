package sessionsearch_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/sessionsearch"
)

// claudeToolUseLine is an assistant record that calls a tool.
func claudeToolUseLine(t *testing.T, name, arguments, timestamp string) string {
	t.Helper()
	return `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"` +
		name + `","input":` + arguments + `}]},"timestamp":"` + timestamp + `"}`
}

// claudeToolResultLine is a user record that carries a tool's output.
func claudeToolResultLine(t *testing.T, output, timestamp string) string {
	t.Helper()
	return `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"` +
		output + `"}]},"timestamp":"` + timestamp + `"}`
}

func seedTUI(t *testing.T, store interface {
	CreateSession(context.Context, domain.SessionRecord) (domain.SessionRecord, error)
}, projectID, sessionID string, harness domain.AgentHarness) domain.SessionRecord {
	t.Helper()
	session, err := store.CreateSession(context.Background(), domain.SessionRecord{
		ID:        domain.SessionID(sessionID),
		ProjectID: domain.ProjectID(projectID),
		Kind:      domain.KindWorker,
		Harness:   harness,
		Mode:      domain.SessionModeTUI,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: testNow},
		Metadata:  domain.SessionMetadata{Branch: "feat/native", WorkspacePath: "/tmp/" + projectID},
		CreatedAt: testNow,
		UpdatedAt: testNow,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	return session
}

// Claude Code writes tool calls and tool results into the transcript. Both are
// part of "every word of the session" and neither is prose.
func TestNativeClaudeToolCallsAndOutputAreIndexed(t *testing.T) {
	root := t.TempDir()
	f := newFixture(t, sessionsearch.TranscriptRoots{ClaudeProjects: root})
	seedTUIProject(t, f.store, "proj")
	session := seedTUI(t, f.store, "proj", "sess-native", domain.HarnessClaudeCode)
	key := strings.ReplaceAll("/tmp/proj", "/", "-")
	writeTranscript(t, root, filepath.Join(key, string(session.ID)+".jsonl"),
		claudeLine(t, "user", "user", "why is the build failing", "2026-08-09T12:00:00Z"),
		claudeToolUseLine(t, "Bash", `{"command":"go build ./..."}`, "2026-08-09T12:00:01Z"),
		claudeToolResultLine(t, "undefined symbol zzNeedle in package cache", "2026-08-09T12:00:02Z"),
	)
	if _, err := f.svc.IndexAll(context.Background()); err != nil {
		t.Fatalf("IndexAll: %v", err)
	}
	tool := search(t, f.svc, "go build")
	if len(tool.Results) != 1 || tool.Results[0].Kind != domain.SessionSearchKindTool {
		t.Fatalf("tool call results = %+v, want the tool invocation", tool.Results)
	}
	output := search(t, f.svc, "zzNeedle")
	if len(output.Results) != 1 || output.Results[0].Kind != domain.SessionSearchKindCommand {
		t.Fatalf("tool output results = %+v, want the tool result", output.Results)
	}
}

// Codex records a shell command as an item_completed CommandExecution with its
// output; that output is searchable like any other text.
func TestNativeCodexCommandOutputIsIndexed(t *testing.T) {
	root := t.TempDir()
	f := newFixture(t, sessionsearch.TranscriptRoots{CodexSessions: root})
	seedTUIProject(t, f.store, "proj")
	session := seedTUI(t, f.store, "proj", "sess-codex", domain.HarnessCodex)
	writeTranscript(t, root, filepath.Join("2026", "08", "09", "rollout-2026-08-09T12-00-00-"+string(session.ID)+".jsonl"),
		`{"timestamp":"2026-08-09T12:00:00Z","type":"session_meta","payload":{"id":"`+string(session.ID)+`"}}`,
		`{"timestamp":"2026-08-09T12:00:01Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","command":["/bin/zsh","-lc","npm run typecheck"],"aggregated_output":"error TS2304: cannot find name zzNeedle","exit_code":2,"status":"completed"}}}`,
	)
	if _, err := f.svc.IndexAll(context.Background()); err != nil {
		t.Fatalf("IndexAll: %v", err)
	}
	results := search(t, f.svc, "TS2304")
	if len(results.Results) != 1 || results.Results[0].Kind != domain.SessionSearchKindCommand {
		t.Fatalf("codex command output = %+v", results.Results)
	}
}

// Every Codex rollout that writes the item stream also writes the
// response_item stream for the same turns. Reading both doubled every match.
func TestNativeCodexRolloutWithBothStreamsIndexesEachMessageOnce(t *testing.T) {
	root := t.TempDir()
	f := newFixture(t, sessionsearch.TranscriptRoots{CodexSessions: root})
	seedTUIProject(t, f.store, "proj")
	session := seedTUI(t, f.store, "proj", "sess-codex", domain.HarnessCodex)
	writeTranscript(t, root, filepath.Join("2026", "08", "09", "rollout-2026-08-09T12-00-00-"+string(session.ID)+".jsonl"),
		`{"timestamp":"2026-08-09T12:00:00Z","type":"session_meta","payload":{"id":"`+string(session.ID)+`"}}`,
		`{"timestamp":"2026-08-09T12:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"why does the reaper leak goroutines"}]}}`,
		`{"timestamp":"2026-08-09T12:00:01Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"text","text":"why does the reaper leak goroutines"}]}}}`,
		`{"timestamp":"2026-08-09T12:00:02Z","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","input":"*** Update File: src/reaper.go\n+ticker.Stop()"}}`,
		`{"timestamp":"2026-08-09T12:00:02Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"FileChange","changes":{"src/reaper.go":{"type":"update","unified_diff":"@@ -1 +1 @@\n-\tgo tick()\n+\tdefer quokkaTicker.Stop()\n","move_path":null}}}}}`,
	)
	if _, err := f.svc.IndexAll(context.Background()); err != nil {
		t.Fatalf("IndexAll: %v", err)
	}
	results := search(t, f.svc, "goroutines")
	if len(results.Results) != 1 || results.Results[0].SessionMatches != 1 {
		t.Fatalf("results = %+v, want one session with one match", results.Results)
	}
	// The edit is found by the file it touched, not by the code it wrote
	// (coverage.go).
	if got := search(t, f.svc, "reaper.go"); len(got.Results) != 1 || got.Results[0].Kind != domain.SessionSearchKindPath {
		t.Fatalf("file change = %+v", got.Results)
	}
	if got := search(t, f.svc, "quokkaTicker"); len(got.Results) != 0 {
		t.Fatalf("diff text is not indexed, got %+v", got.Results)
	}
	if got := search(t, f.svc, "reaper path:src/reaper.go"); len(got.Results) != 1 {
		t.Fatalf("path filter = %+v", got.Results)
	}
}

// A transcript indexed by an older reader is read again from the start, so
// text the old reader skipped (here a prompt queued while Claude was busy)
// becomes findable without the transcript changing.
func TestNativeTranscriptIsReadAgainAfterAReaderUpgrade(t *testing.T) {
	root := t.TempDir()
	f := newFixture(t, sessionsearch.TranscriptRoots{ClaudeProjects: root})
	ctx := context.Background()
	seedTUIProject(t, f.store, "proj")
	session := seedTUI(t, f.store, "proj", "sess-native", domain.HarnessClaudeCode)
	key := strings.ReplaceAll("/tmp/proj", "/", "-")
	writeTranscript(t, root, filepath.Join(key, string(session.ID)+".jsonl"),
		claudeLine(t, "user", "user", "the checkout button is misaligned", "2026-08-09T12:00:00Z"),
		`{"type":"attachment","timestamp":"2026-08-09T12:00:03Z","attachment":{"type":"queued_command","prompt":"also fix the quokka footer","commandMode":"prompt"}}`,
	)
	if _, err := f.svc.IndexAll(ctx); err != nil {
		t.Fatalf("IndexAll: %v", err)
	}
	sourceKey := sessionsearch.NativeSourceKey(domain.HarnessClaudeCode, string(session.ID))
	source, ok, err := f.store.GetSessionSearchSource(ctx, sourceKey)
	if err != nil || !ok {
		t.Fatalf("source = %v %v", ok, err)
	}

	// Rewind to what the previous reader left: the whole file consumed, the
	// queued prompt never indexed, and no reader format recorded.
	if err := f.store.DeleteSessionSearchDocsForSource(ctx, sourceKey); err != nil {
		t.Fatalf("delete docs: %v", err)
	}
	source.Fingerprint = ""
	if err := f.store.UpsertSessionSearchSource(ctx, source); err != nil {
		t.Fatalf("upsert source: %v", err)
	}
	if got := search(t, f.svc, "quokka"); len(got.Results) != 0 {
		t.Fatalf("setup left the prompt indexed: %+v", got.Results)
	}

	if _, err := f.svc.IndexAll(ctx); err != nil {
		t.Fatalf("IndexAll after upgrade: %v", err)
	}
	if got := search(t, f.svc, "quokka"); len(got.Results) != 1 || got.Results[0].Kind != domain.SessionSearchKindUser {
		t.Fatalf("queued prompt after upgrade = %+v", got.Results)
	}
	if got := search(t, f.svc, "misaligned"); len(got.Results) != 1 || got.Results[0].SessionMatches != 1 {
		t.Fatalf("re-read duplicated the earlier line: %+v", got.Results)
	}
}

// A rollout read before Codex wrote its first item_completed line is read from
// the response_item stream. When the item stream appears, the source is read
// again from the item stream rather than indexing the first turn from both.
func TestNativeCodexRolloutThatGainsItsItemStreamIsNotDoubled(t *testing.T) {
	root := t.TempDir()
	f := newFixture(t, sessionsearch.TranscriptRoots{CodexSessions: root})
	ctx := context.Background()
	seedTUIProject(t, f.store, "proj")
	session := seedTUI(t, f.store, "proj", "sess-codex", domain.HarnessCodex)
	path := writeTranscript(t, root, filepath.Join("2026", "08", "09", "rollout-2026-08-09T12-00-00-"+string(session.ID)+".jsonl"),
		`{"timestamp":"2026-08-09T12:00:00Z","type":"session_meta","payload":{"id":"`+string(session.ID)+`"}}`,
		`{"timestamp":"2026-08-09T12:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"why does the reaper leak goroutines"}]}}`,
	)
	if _, err := f.svc.IndexAll(ctx); err != nil {
		t.Fatalf("IndexAll: %v", err)
	}
	if got := search(t, f.svc, "goroutines"); len(got.Results) != 1 {
		t.Fatalf("first pass = %+v", got.Results)
	}

	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatalf("open rollout: %v", err)
	}
	for _, line := range []string{
		`{"timestamp":"2026-08-09T12:00:01Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"text","text":"why does the reaper leak goroutines"}]}}}`,
		`{"timestamp":"2026-08-09T12:00:09Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"the quokka ticker is never stopped"}]}}`,
		`{"timestamp":"2026-08-09T12:00:09Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","content":[{"type":"Text","text":"the quokka ticker is never stopped"}]}}}`,
	} {
		if _, err := file.WriteString(line + "\n"); err != nil {
			t.Fatalf("append rollout: %v", err)
		}
	}
	_ = file.Close()

	if _, err := f.svc.Sweep(ctx); err != nil {
		t.Fatalf("Sweep: %v", err)
	}
	for _, query := range []string{"goroutines", "quokka"} {
		if got := search(t, f.svc, query); len(got.Results) != 1 || got.Results[0].SessionMatches != 1 {
			t.Fatalf("%s after the item stream appeared = %+v, want one match", query, got.Results)
		}
	}
}
