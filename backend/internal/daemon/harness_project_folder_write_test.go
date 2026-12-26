package daemon

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// checkPinnedFolders looks at the environment of an agent process. Every guard against a write outside the folder reads from
// there where its worker may write.
func (fixture *shopFixture) checkPinnedFolders(test *testing.T, sessionID domain.SessionID, environment map[string]string) {
	test.Helper()
	var folders struct {
		Folder  string   `json:"folder"`
		Besides []string `json:"besides"`
	}
	if decodeError := json.Unmarshal([]byte(environment["AO_WRITE_FOLDERS"]), &folders); decodeError != nil {
		test.Errorf("nothing keeps the writes of %s inside its folder: %q", sessionID, environment["AO_WRITE_FOLDERS"])
		return
	}
	if workplace := fixture.stored(test, sessionID).Metadata.WorkspacePath; !sameFolder(folders.Folder, workplace) {
		test.Errorf("%s may write in %q, its workplace is %q", sessionID, folders.Folder, workplace)
	}
	ofThisSession := 0
	for _, besides := range folders.Besides {
		if besides == os.TempDir() {
			continue
		}
		ofThisSession++
		if filepath.Base(besides) != string(sessionID) || !strings.HasPrefix(besides, fixture.dataDir) {
			test.Errorf("%s may also write in %q, which is not a folder of its own", sessionID, besides)
		}
	}
	if ofThisSession != 2 {
		test.Errorf("%s may write in %d folders of its own beside the workplace, want its artifacts and its evidence: %v", sessionID, ofThisSession, folders.Besides)
	}
}

func TestProjectFolder_EveryStartOfAWorkerPinsWhereItMayWrite(test *testing.T) {
	fullAccess := func(config *ports.SpawnConfig) {
		config.AgentConfig.Permissions = domain.PermissionModeBypassPermissions
	}
	for name, change := range map[string]func(config *ports.SpawnConfig){
		"in the project folder": fullAccess,
		"in a copy": func(config *ports.SpawnConfig) {
			fullAccess(config)
			config.Branch = "feature/own"
		},
	} {
		test.Run(name, func(test *testing.T) {
			fixture := newShopWithRemote(test)
			task := fixture.mustFile(test, "price list", change)
			fixture.waitUntilBegun(test, task.ID)
			fixture.workers.finish(task.ID)
			if _, killError := fixture.sessions.Kill(context.Background(), task.ID); killError != nil {
				test.Fatal(killError)
			}
			if _, restoreError := fixture.service.Restore(context.Background(), task.ID); restoreError != nil {
				test.Fatal(restoreError)
			}
			waitUntil(test, "the worker runs again", func() bool { return len(fixture.workers.environmentsOf(task.ID)) == 2 })
			for _, environment := range fixture.workers.environmentsOf(task.ID) {
				fixture.checkPinnedFolders(test, task.ID, environment)
			}
		})
	}
}

func TestProjectFolder_EveryStartOfATerminalPinsWhereItMayWrite(test *testing.T) {
	fixture := newShopFixture(test)
	task := fixture.mustFile(test, "price list", inTerminal)
	fixture.checkPinnedFolders(test, task.ID, fixture.runtime.lastCfg.Env)

	fixture.runtime.lastCfg = ports.RuntimeConfig{}
	if _, killError := fixture.sessions.Kill(context.Background(), task.ID); killError != nil {
		test.Fatal(killError)
	}
	if _, restoreError := fixture.service.Restore(context.Background(), task.ID); restoreError != nil {
		test.Fatal(restoreError)
	}
	fixture.checkPinnedFolders(test, task.ID, fixture.runtime.lastCfg.Env)
}

// The settings of a project may set environment variables for its agents. This one is not theirs to choose.
func TestProjectFolder_AProjectCannotChooseWhereItsWorkersWrite(test *testing.T) {
	fixture := newShopFixture(test)
	project, _, readError := fixture.store.GetProject(context.Background(), string(shopProjectID))
	if readError != nil {
		test.Fatal(readError)
	}
	project.Config.Env = map[string]string{"AO_WRITE_FOLDERS": `{"folder":"C:\\"}`, "ao_write_folders": `{"folder":"C:\\"}`}
	if saveError := fixture.store.UpsertProject(context.Background(), project); saveError != nil {
		test.Fatal(saveError)
	}
	task := fixture.mustFile(test, "price list", nil)
	fixture.waitUntilBegun(test, task.ID)
	fixture.checkPinnedFolders(test, task.ID, fixture.workers.environmentsOf(task.ID)[0])

	orchestrator := fixture.mustFile(test, "orchestrator", func(config *ports.SpawnConfig) {
		config.Kind, config.Prompt, config.Async = domain.KindOrchestrator, "", false
	})
	waitUntil(test, "the orchestrator has started", func() bool { return len(fixture.workers.environmentsOf(orchestrator.ID)) == 1 })
	if pinned := fixture.workers.environmentsOf(orchestrator.ID)[0]["AO_WRITE_FOLDERS"]; pinned != "" {
		test.Errorf("the orchestrator is confined to %q", pinned)
	}
}
