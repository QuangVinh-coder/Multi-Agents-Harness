package daemon

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	usagepipeline "github.com/aoagents/agent-orchestrator/backend/internal/observe/usage"
	usagesvc "github.com/aoagents/agent-orchestrator/backend/internal/service/usage"
)

func TestUsagePipelineWatchRootsIncludesAgyWrites(t *testing.T) {
	agyDir := filepath.Join(t.TempDir(), "agy-conversations")
	if err := os.MkdirAll(agyDir, 0o700); err != nil {
		t.Fatal(err)
	}
	convPath := filepath.Join(agyDir, "conv.pb")
	if err := os.WriteFile(convPath, []byte("initial\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	roots := usagesvc.SourceRoots{
		ClaudeProjects:      t.TempDir(),
		CodexSessions:       t.TempDir(),
		CodexArchived:       t.TempDir(),
		AgyCLIConversations: agyDir,
		AgyACPConversations: t.TempDir(),
	}
	watcher, err := usagepipeline.NewTranscriptWatcher(
		context.Background(), usagePipelineWatchRoots(roots),
	)
	if err != nil {
		t.Fatalf("create usage watcher: %v", err)
	}
	if err := watcher.Rebuild(context.Background(), []string{convPath}); err != nil {
		t.Fatalf("rebuild usage watcher: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := watcher.Start(ctx)
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("usage watcher did not stop")
		}
	})

	if err := os.WriteFile(convPath, []byte("updated\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	wantPath, err := filepath.EvalSymlinks(convPath)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-watcher.Events():
		if event.Path != wantPath {
			t.Fatalf("usage event path = %q, want %q", event.Path, wantPath)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Agy conversation write did not reach the usage watcher")
	}
}
