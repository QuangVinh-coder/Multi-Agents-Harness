package daemon

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// protectShopBranch puts a branch on the project's own list of protected branches.
func protectShopBranch(test *testing.T, fixture *shopFixture, branch string) {
	test.Helper()
	_, saveError := fixture.store.UpsertHarnessProjectPolicy(context.Background(), sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID: shopProjectID, PackID: "generic", ProtectedBranches: []string{branch},
	})
	if saveError != nil {
		test.Fatal(saveError)
	}
}

func TestProjectFolder_NoWritingTaskStartsWithoutAWorkBranch(test *testing.T) {
	places := map[string]struct {
		prepare func(test *testing.T, fixture *shopFixture)
		named   string
	}{
		"on main": {
			prepare: func(test *testing.T, fixture *shopFixture) { shopGit(test, fixture.folder, "checkout", "-b", "main") },
			named:   "`main`",
		},
		"on master": {
			prepare: func(test *testing.T, fixture *shopFixture) { shopGit(test, fixture.folder, "checkout", "-b", "master") },
			named:   "`master`",
		},
		"on a branch of the project's list": {
			prepare: func(test *testing.T, fixture *shopFixture) {
				shopGit(test, fixture.folder, "checkout", "-b", "release")
				protectShopBranch(test, fixture, "release")
			},
			named: "`release`",
		},
		"without a branch": {
			prepare: func(test *testing.T, fixture *shopFixture) { shopGit(test, fixture.folder, "checkout", "--detach") },
			named:   "detached `HEAD`",
		},
		"with a branch that Git cannot read": {
			prepare: func(test *testing.T, fixture *shopFixture) {
				headFile := filepath.Join(fixture.folder, ".git", "HEAD")
				if writeError := os.WriteFile(headFile, []byte("nothing that Git knows\n"), 0o644); writeError != nil {
					test.Fatal(writeError)
				}
			},
			named: "could not be read",
		},
	}
	waysToFile := map[string]func(config *ports.SpawnConfig){
		"new task dialog":    nil,
		"ao spawn, chat":     func(config *ports.SpawnConfig) { config.Async = false },
		"ao spawn, terminal": func(config *ports.SpawnConfig) { config.Async, config.RequestedMode = false, domain.SessionModeTUI },
	}
	for placeName, place := range places {
		for wayName, change := range waysToFile {
			test.Run(placeName+", "+wayName, func(test *testing.T) {
				fixture := newShopFixture(test)
				place.prepare(test, fixture)
				filesBefore := filesIn(test, fixture.folder)

				session, refusal := fixture.file(test, "price list", change)
				if refusal == nil {
					test.Fatalf("the task started: %+v", session)
				}
				for _, part := range []string{place.named, "Check out a work branch"} {
					if !strings.Contains(refusal.Error(), part) {
						test.Errorf("the answer does not say %q: %v", part, refusal)
					}
				}
				sessions, listError := fixture.store.ListAllSessions(context.Background())
				if listError != nil || len(sessions) != 0 {
					test.Errorf("a refused task left %d rows, %v", len(sessions), listError)
				}
				if filesAfter := filesIn(test, fixture.folder); namesOf(filesAfter) != namesOf(filesBefore) {
					test.Errorf("files before: %s\nfiles after: %s", namesOf(filesBefore), namesOf(filesAfter))
				}
			})
		}
	}
}

func TestProjectFolder_OnMainNobodyIsRefusedWhoDoesNotWriteThere(test *testing.T) {
	allowed := map[string]func(config *ports.SpawnConfig){
		"a task that only reads": func(config *ports.SpawnConfig) { config.ReadOnly, config.GrantScope = true, "READ_ONLY" },
		"the orchestrator":       func(config *ports.SpawnConfig) { config.Kind, config.Prompt = domain.KindOrchestrator, "" },
		"a task with its own branch": func(config *ports.SpawnConfig) {
			config.Branch = "feature/own"
		},
	}
	for name, change := range allowed {
		test.Run(name, func(test *testing.T) {
			fixture := newShopFixture(test)
			shopGit(test, fixture.folder, "checkout", "-b", "main")
			if _, fileError := fixture.file(test, "allowed", change); fileError != nil {
				test.Fatalf("refused: %v", fileError)
			}
		})
	}
}

func TestProjectFolder_TheBranchIsLookedAtAgainWhenTheWaitingIsOver(test *testing.T) {
	fixture := newShopFixture(test)
	first := fixture.mustFile(test, "first", nil)
	fixture.waitUntilBegun(test, first.ID)
	second := fixture.mustFile(test, "second", nil)
	waitUntil(test, "the second task waits", func() bool { return waitingNameOf(fixture.stored(test, second.ID)) == "first" })

	shopGit(test, fixture.folder, "checkout", "-b", "main")
	fixture.workers.finish(first.ID)
	waitUntil(test, "the second task gives up", func() bool {
		return fixture.stored(test, second.ID).ProvisionState == domain.SessionProvisionFailed
	})
	if reason := fixture.stored(test, second.ID).ProvisionError; !strings.Contains(reason, "`main`") {
		test.Errorf("the card does not name the branch: %q", reason)
	}
	if fixture.workers.hasBegun(second.ID) {
		test.Error("the second task wrote on main")
	}

	// The user checks out a work branch and presses the button for another try.
	shopGit(test, fixture.folder, "checkout", "work")
	if _, retryError := fixture.service.ResumeAgent(context.Background(), second.ID); retryError != nil {
		test.Fatal(retryError)
	}
	fixture.waitUntilBegun(test, second.ID)
}
