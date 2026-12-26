package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// overHTTP serves the runs of the shop the way the app reaches them.
func (runs *shopRuns) overHTTP(test *testing.T) string {
	test.Helper()
	router := chi.NewRouter()
	httpd.NewAPI(config.Config{}, httpd.APIDeps{
		HarnessUnifiedRuns: runs.harness, HarnessStudio: runs.store, HarnessGrants: runs.store, HarnessReviewStore: runs.store,
	}).Register(router)
	server := httptest.NewServer(router)
	test.Cleanup(server.Close)
	return server.URL + "/api/v1/projects/" + string(shopProjectID)
}

func call(test *testing.T, method, address string, body any) (int, string) {
	test.Helper()
	content, encodeError := json.Marshal(body)
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	request, requestError := http.NewRequest(method, address, bytes.NewReader(content))
	if requestError != nil {
		test.Fatal(requestError)
	}
	request.Header.Set("Content-Type", "application/json")
	response, callError := http.DefaultClient.Do(request)
	if callError != nil {
		test.Fatal(callError)
	}
	defer response.Body.Close()
	answer, readError := io.ReadAll(response.Body)
	if readError != nil {
		test.Fatal(readError)
	}
	return response.StatusCode, string(answer)
}

func (runs *shopRuns) numberOfRuns(test *testing.T) int {
	test.Helper()
	stored, listError := runs.store.ListHarnessUnifiedRuns(context.Background(), shopProjectID, 100)
	if listError != nil {
		test.Fatal(listError)
	}
	return len(stored)
}

func TestProjectFolder_ARunIsRefusedBeforeAnythingOfItBegins(test *testing.T) {
	type refusedRun struct {
		prepare func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest
		code    string
		says    []string
	}
	quickWithOneTask := func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
		task := runs.approvedTask(test, "Price list", runs.folder)
		return controllers.StartHarnessUnifiedRunRequest{Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{task.ID}}
	}
	cases := map[string]refusedRun{
		"one of its tasks lives in a copy": {
			prepare: func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
				request := quickWithOneTask(test, runs)
				inCopy := runs.approvedTask(test, "Old invoice", copyOfShop(test, runs))
				request.SessionIDs = append(request.SessionIDs, inCopy.ID)
				return request
			},
			code: "HARNESS_TASK_IN_COPY", says: []string{"Old invoice", "copy"},
		},
		"nobody chose its tasks and one of them lives in a copy": {
			prepare: func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
				quickWithOneTask(test, runs)
				runs.approvedTask(test, "Old invoice", copyOfShop(test, runs))
				return controllers.StartHarnessUnifiedRunRequest{Preset: sqlitestore.HarnessUnifiedPresetQuick}
			},
			code: "HARNESS_TASK_IN_COPY", says: []string{"Old invoice", "copy"},
		},
		"it names an integration session": {
			prepare: func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
				request := quickWithOneTask(test, runs)
				request.IntegrationSessionID = runs.approvedTask(test, "Integration", runs.folder).ID
				return request
			},
			code: "HARNESS_INTEGRATION_SESSION_GONE", says: []string{"integration session", "nothing to merge"},
		},
		"on main": {
			prepare: func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
				request := quickWithOneTask(test, runs)
				shopGit(test, runs.folder, "checkout", "-b", "main")
				return request
			},
			code: "HARNESS_PROTECTED_BRANCH_LEASE", says: []string{"`main`", "Check out a work branch"},
		},
		"on a branch of the project's list": {
			prepare: func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
				request := quickWithOneTask(test, runs)
				shopGit(test, runs.folder, "checkout", "-b", "release")
				protectShopBranch(test, runs.shopFixture, "release")
				return request
			},
			code: "HARNESS_PROTECTED_BRANCH_LEASE", says: []string{"`release`", "Check out a work branch"},
		},
		"without a branch": {
			prepare: func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
				request := quickWithOneTask(test, runs)
				shopGit(test, runs.folder, "checkout", "--detach")
				return request
			},
			code: "HARNESS_PROTECTED_BRANCH_LEASE", says: []string{"detached `HEAD`", "Check out a work branch"},
		},
		"with a branch that Git cannot read": {
			prepare: func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
				request := quickWithOneTask(test, runs)
				headFile := filepath.Join(runs.folder, ".git", "HEAD")
				if writeError := os.WriteFile(headFile, []byte("nothing that Git knows\n"), 0o644); writeError != nil {
					test.Fatal(writeError)
				}
				return request
			},
			code: "HARNESS_PROTECTED_BRANCH_LEASE", says: []string{"could not be read", "Check out a work branch"},
		},
		"a Standard run on main": {
			prepare: func(test *testing.T, runs *shopRuns) controllers.StartHarnessUnifiedRunRequest {
				shopGit(test, runs.folder, "checkout", "-b", "main")
				return controllers.StartHarnessUnifiedRunRequest{Preset: sqlitestore.HarnessUnifiedPresetStandard, Brief: "a price list"}
			},
			code: "HARNESS_PROTECTED_BRANCH_LEASE", says: []string{"`main`"},
		},
	}
	for name, refused := range cases {
		test.Run(name, func(test *testing.T) {
			runs := newShopRuns(test)
			request := refused.prepare(test, runs)
			filesBefore := filesIn(test, runs.folder)
			address := runs.overHTTP(test) + "/harness-runs"

			status, answer := call(test, http.MethodPost, address, request)
			runs.harness.WaitAll()

			if status != http.StatusConflict || !strings.Contains(answer, refused.code) {
				test.Fatalf("answer %d %s, want %d with %s", status, answer, http.StatusConflict, refused.code)
			}
			for _, part := range refused.says {
				if !strings.Contains(answer, part) {
					test.Errorf("the answer does not say %q: %s", part, answer)
				}
			}
			if stored := runs.numberOfRuns(test); stored != 0 {
				test.Errorf("%d runs are on record", stored)
			}
			if parts := runs.parts(); parts != "" {
				test.Errorf("something of the run worked all the same: %s", parts)
			}
			if filesAfter := filesIn(test, runs.folder); namesOf(filesAfter) != namesOf(filesBefore) {
				test.Errorf("files before: %s\nfiles after: %s", namesOf(filesBefore), namesOf(filesAfter))
			}
		})
	}
}

// copyOfShop makes a separate copy of the project with a branch of its own, as older versions did for every task.
func copyOfShop(test *testing.T, runs *shopRuns) string {
	test.Helper()
	folderOfCopy := filepath.Join(test.TempDir(), "copy")
	shopGit(test, runs.folder, "worktree", "add", "-b", "old-task", folderOfCopy)
	return folderOfCopy
}

// TestProjectFolder_AFinishedTaskInACopyStopsNoRun covers the tasks of older versions: a run without chosen tasks takes only
// the ones that are still open, so an archived task and a task that has passed do not matter to it.
func TestProjectFolder_AFinishedTaskInACopyStopsNoRun(test *testing.T) {
	runs := newShopRuns(test)
	folderOfCopy := copyOfShop(test, runs)
	archived := runs.approvedTask(test, "Archived", folderOfCopy)
	archived.IsTerminated = true
	accepted := runs.approvedTask(test, "Accepted", runs.folder)
	runs.startAndWait(test, controllers.StartUnifiedRunInput{Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{accepted.ID}})
	accepted = runs.stored(test, accepted.ID)
	accepted.Metadata.WorkspacePath = folderOfCopy
	for _, finished := range []domain.SessionRecord{archived, accepted} {
		if saveError := runs.store.UpdateSession(context.Background(), finished); saveError != nil {
			test.Fatal(saveError)
		}
	}
	open := runs.approvedTask(test, "Price list", runs.folder)

	ended := runs.startAndWait(test, controllers.StartUnifiedRunInput{Preset: sqlitestore.HarnessUnifiedPresetQuick})

	if ended.Status != sqlitestore.HarnessUnifiedStatusCompleted {
		test.Fatalf("the run ended with %s: %s", ended.Status, ended.ErrorMessage)
	}
	if made := filesIn(test, runs.folder)["src/"+string(open.ID)+".js"]; made != madeByATask {
		test.Errorf("the open task did not do its work: %q", made)
	}
}

// TestProjectFolder_ATaskAddedFromACopyIsRefusedDuringTheRun covers a plan that changes while its run works.
func TestProjectFolder_ATaskAddedFromACopyIsRefusedDuringTheRun(test *testing.T) {
	runs := newShopRuns(test)
	const batchID = "plan-that-grows"
	runs.planTasks(test, batchID, "first")
	folderOfCopy := copyOfShop(test, runs)
	inCopy := runs.approvedTask(test, "Old invoice", folderOfCopy)
	runs.work = func(request harnessloop.InitialExecRequest) {
		if writeError := writeInSource(request.WorktreePath, string(request.SessionID)+".js"); writeError != nil {
			test.Error(writeError)
		}
		_, saveError := runs.store.UpsertHarnessProductionDAGNodes(context.Background(), shopProjectID, batchID, []sqlitestore.UpsertHarnessProductionDAGNodeInput{{
			ID: batchID + "-late", BatchID: batchID, ProjectID: shopProjectID, SessionID: inCopy.ID, PhaseNo: sqlitestore.HarnessDAGPhaseNoSpecialistExec,
			GuildID: "guild.pipeline_tooling", Title: "Old invoice", TaskPrompt: "go on", AllowedFilesScope: shopScope, SeqOrder: 2,
		}})
		if saveError != nil {
			test.Error(saveError)
		}
	}

	runs.startAndWait(test, controllers.StartUnifiedRunInput{
		BatchID: batchID, Preset: sqlitestore.HarnessUnifiedPresetStandard, Brief: "a price list",
	})

	late, readError := runs.store.GetHarnessProductionDAGNode(context.Background(), batchID+"-late")
	if readError != nil {
		test.Fatal(readError)
	}
	if !strings.Contains(late.BlockReason, "Old invoice") || !strings.Contains(late.BlockReason, "copy of the project") {
		test.Errorf("the task ended as %s and says %q", late.Status, late.BlockReason)
	}
	if _, statError := os.Stat(filepath.Join(folderOfCopy, "src", string(inCopy.ID)+".js")); statError == nil {
		test.Error("the run worked in the copy")
	}
}

func TestProjectFolder_ARunOnAWorkBranchStarts(test *testing.T) {
	runs := newShopRuns(test)
	task := runs.approvedTask(test, "Price list", runs.folder)
	address := runs.overHTTP(test) + "/harness-runs"
	status, answer := call(test, http.MethodPost, address, controllers.StartHarnessUnifiedRunRequest{
		Preset: sqlitestore.HarnessUnifiedPresetQuick, RunMode: sqlitestore.HarnessUnifiedRunModeUnattended, SessionIDs: []domain.SessionID{task.ID},
	})
	runs.harness.WaitAll()
	if status != http.StatusAccepted && status != http.StatusOK && status != http.StatusCreated {
		test.Fatalf("answer %d %s", status, answer)
	}
	if !strings.Contains(runs.parts(), "worker") {
		test.Errorf("no worker worked: %q", runs.parts())
	}
}

// A run that an older version stored with an integration session, or with a task in a copy, cannot go on. It says why, and
// what it left on disk stays there.
func TestProjectFolder_AStoredRunOfAnOlderVersionIsRefusedWhenItGoesOn(test *testing.T) {
	runs := newShopRuns(test)
	folderOfCopy := copyOfShop(test, runs)
	writeShopFile(test, folderOfCopy, "old-work.js", "work of the old version\n")
	inCopy := runs.approvedTask(test, "Old invoice", folderOfCopy)
	integration := runs.approvedTask(test, "Integration", runs.folder)
	background := context.Background()
	stored := map[string]sqlitestore.UpsertHarnessUnifiedRunInput{
		"HARNESS_INTEGRATION_SESSION_GONE": {BatchID: "with-integration", IntegrationSessionID: integration.ID},
		"HARNESS_TASK_IN_COPY":             {BatchID: "with-a-copy", SelectedSessionIDs: []domain.SessionID{inCopy.ID}},
	}
	address := runs.overHTTP(test) + "/harness-runs/"
	for code, run := range stored {
		run.ProjectID, run.PackID = shopProjectID, "generic"
		run.Preset, run.RunMode = sqlitestore.HarnessUnifiedPresetQuick, sqlitestore.HarnessUnifiedRunModeStep
		run.Status, run.CurrentPhase, run.CompletedPhase, run.PausedAtPhase = sqlitestore.HarnessUnifiedStatusAwaitingStepApproval, 3, 1, 1
		if _, saveError := runs.store.UpsertHarnessUnifiedRun(background, run); saveError != nil {
			test.Fatal(saveError)
		}
		for _, way := range []string{"continue", "replay"} {
			status, answer := call(test, http.MethodPost, address+run.BatchID+"/"+way, map[string]any{"fromPhase": 3})
			runs.harness.WaitAll()
			if status != http.StatusConflict || !strings.Contains(answer, code) {
				test.Errorf("%s of %s: answer %d %s, want %s", way, run.BatchID, status, answer, code)
			}
		}
	}
	if parts := runs.parts(); parts != "" {
		test.Errorf("something of a refused run worked: %s", parts)
	}
	content, readError := os.ReadFile(filepath.Join(folderOfCopy, "old-work.js"))
	if readError != nil || string(content) != "work of the old version\n" {
		test.Errorf("the copy of the old task was touched: %q, %v", content, readError)
	}
}
