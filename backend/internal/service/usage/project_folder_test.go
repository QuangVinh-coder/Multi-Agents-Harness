package usage

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// TestCollector_AnotherChatInTheProjectFolderIsNotCounted covers tasks that share the project folder. A Claude Code chat of
// the user, or of another task, records the same folder; only in a copy does the folder say whose chat it is.
func TestCollector_AnotherChatInTheProjectFolderIsNotCounted(test *testing.T) {
	const ownChat, otherChat = "native-a", continuationNativeB
	background := context.Background()
	cases := map[string]struct {
		inProjectFolder bool
		wantCounted     bool
	}{
		"in the project folder the other chat is somebody else's": {inProjectFolder: true, wantCounted: false},
		"in a copy the other chat goes on with the task":          {inProjectFolder: false, wantCounted: true},
	}
	for name, place := range cases {
		test.Run(name, func(test *testing.T) {
			store, claudeRoot, folder := collectorTestStore(test), test.TempDir(), test.TempDir()
			session := seedContinuationSession(test, store, claudeRoot, folder, ownChat)
			project, found, readError := store.GetProject(background, string(session.ProjectID))
			if readError != nil || !found {
				test.Fatalf("project of the session: %v, %v", found, readError)
			}
			project.Path = test.TempDir()
			if place.inProjectFolder {
				project.Path = folder
			}
			mustNoError(test, store.UpsertProject(background, project))
			now := time.Unix(1700000000, 0).UTC()
			seedCollectorUsageBinding(test, store, session, ownChat, domain.UsageBindingActive, now, "")
			line, encodeError := json.Marshal(map[string]string{"type": "user", "sessionId": otherChat, "cwd": folder})
			mustNoError(test, encodeError)
			writeUsageFixture(test, filepath.Join(claudeRoot, "encoded-worktree", otherChat+".jsonl"), string(line)+"\n")

			mustNoError(test, NewCollector(store, SourceRoots{ClaudeProjects: claudeRoot}, nil).ReconcileSources(background, 8))

			_, counted := continuationBindingIDs(test, store, session.ID)[otherChat]
			if counted != place.wantCounted {
				test.Errorf("the other chat is counted: %v, want %v", counted, place.wantCounted)
			}
		})
	}
}
