package daemon

import (
	"log/slog"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	sessionsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/session"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
)

// connectShopFolder does what the daemon does at its start to keep every task inside the lock of the project folder.
func connectShopFolder(test *testing.T, sessions sessionLifecycle, service *sessionsvc.Service, store *sqlite.Store, logger *slog.Logger) {
	test.Helper()
	folderSessions, keepsFolderTurns := sessions.(projectFolderSessions)
	if !keepsFolderTurns {
		test.Fatal("the session manager cannot keep a task inside the lock of its folder")
	}
	wireProjectFolder(folderSessions, service, new(chatsvc.Service), store, logger)
}

// waitingNameOf returns for whom the card of a task says that it waits, or nothing when it does not wait.
func waitingNameOf(session domain.SessionRecord) string {
	for _, step := range session.ProvisionSteps {
		if step.ID == domain.SessionProvisionStepFolder && step.Status == domain.SessionProvisionStepRunning {
			return step.Detail
		}
	}
	return ""
}

// waitedForBy returns for whom a run says that it waits.
func waitedForBy(run harnessloop.UnifiedRunState) string { return run.WaitingFor }
