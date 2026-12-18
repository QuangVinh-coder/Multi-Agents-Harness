package chat

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

func TestHandoffHistoryFilesPointAtAgentsAOHasNoAnswersFor(t *testing.T) {
	home, data := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("GEMINI_HOME", filepath.Join(home, ".gemini"))
	workspace := filepath.Join(home, "worktrees", "scratch-1")
	convPath := filepath.Join(home, ".gemini", "antigravity-cli", "conversations", "agy-conv-1.db")
	if err := os.MkdirAll(filepath.Dir(convPath), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(convPath, []byte("db"), 0o600); err != nil {
		t.Fatal(err)
	}

	s := &Service{dataDir: data}
	record := domain.SessionRecord{
		Harness: domain.HarnessAgy,
		Metadata: domain.SessionMetadata{
			WorkspacePath:  workspace,
			AgentSessionID: "agy-conv-1",
		},
	}
	turns := []domain.HandoffTurn{
		{Harness: domain.HarnessAgy, UserRequest: "asked"},
	}
	files := s.handoffHistoryFiles(record, turns)
	if len(files) != 1 || files[0].Harness != domain.HarnessAgy || files[0].Path != convPath || !files[0].RequestsOnly {
		t.Fatalf("files = %+v, want agy conversation marked requests-only", files)
	}
	note := domain.BuildHandoffNote(domain.HandoffNoteInput{
		SourceHarness: domain.HarnessAgy,
		TargetHarness: domain.HarnessClaudeCode,
		Turns:         []domain.HandoffTurn{{UserRequest: "hi"}},
		HistoryFiles:  files,
	})
	if !strings.Contains(note, "## Earlier agents' own history") || !strings.Contains(note, "- agy: `"+convPath+"`") {
		t.Fatalf("note does not point at agy's history:\n%s", note)
	}
}

func TestHandoffHistoryFilesSkipChatsOlderThanTheSession(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("GEMINI_HOME", filepath.Join(home, ".gemini"))
	workspace := filepath.Join(home, "worktrees", "scratch-1")
	old := filepath.Join(home, ".gemini", "antigravity-cli", "conversations", "old-conv.db")
	if err := os.MkdirAll(filepath.Dir(old), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(old, []byte("db"), 0o600); err != nil {
		t.Fatal(err)
	}
	created := time.Now()
	if err := os.Chtimes(old, created.Add(-time.Hour), created.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	s := &Service{dataDir: t.TempDir()}
	record := domain.SessionRecord{
		Harness:   domain.HarnessAgy,
		CreatedAt: created,
		Metadata: domain.SessionMetadata{
			WorkspacePath:  workspace,
			AgentSessionID: "old-conv",
		},
	}
	if files := s.handoffHistoryFiles(record, nil); len(files) != 0 {
		t.Fatalf("files = %+v, want none: conversation predates session", files)
	}
}
