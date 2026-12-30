package daemon

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// shopRuns adds the Harness to a shopFixture: the real engine and the real sessions, with scripted workers and reviewers.
type shopRuns struct {
	*shopFixture
	harness *harnessStudioDAGService
	reviews ownerReviewStarts

	mutex sync.Mutex
	// places is where each part of the run worked, in the order in which the parts came.
	places []shopRunPlace
	// work is what the worker of a task does; without one it writes a file named after the task.
	work func(request harnessloop.InitialExecRequest)
	// rejected is the task whose work the reviewer never accepts; empty means that every task passes.
	rejected domain.SessionID
}

type shopRunPlace struct {
	part   string
	folder string
}

const (
	// shopScope is what every task of these runs may change.
	shopScope   = "src/**"
	madeByATask = "made by the task\n"
)

func writeInSource(folder, name string) error {
	source := filepath.Join(folder, "src")
	if createError := os.MkdirAll(source, 0o755); createError != nil {
		return createError
	}
	return os.WriteFile(filepath.Join(source, name), []byte(madeByATask), 0o644)
}

func (runs *shopRuns) worked(part, folder string) {
	runs.mutex.Lock()
	defer runs.mutex.Unlock()
	runs.places = append(runs.places, shopRunPlace{part: part, folder: folder})
}

func (runs *shopRuns) parts() string {
	runs.mutex.Lock()
	defer runs.mutex.Unlock()
	var parts []string
	for _, place := range runs.places {
		parts = append(parts, place.part)
	}
	return strings.Join(parts, ", ")
}

func newShopRuns(test *testing.T) *shopRuns {
	test.Helper()
	runs := &shopRuns{shopFixture: newShopFixture(test)}
	background, logger := context.Background(), slog.New(slog.NewTextHandler(io.Discard, nil))
	if saveError := runs.store.SetProjectHarnessCommands(background, shopProjectID, "", "echo test"); saveError != nil {
		test.Fatal(saveError)
	}
	// The stored value of the old switch says "copies" here. No task and no phase may follow it.
	_, policyError := runs.store.UpsertHarnessProjectPolicy(background, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID: shopProjectID, PackID: "generic", AutonomyMode: sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode: sqlitestore.HarnessWorkspaceModeWorktree,
	})
	if policyError != nil {
		test.Fatal(policyError)
	}
	for role, reviewer := range map[string][2]string{
		"EXECUTOR": {"codex", "gpt-6.2-sol"}, "TESTER": {"agy", "gemini-4-carbon-high"},
		"RED_TEAM": {"claude-code", "claude-sonnet-4-6"}, "CTO": {"codex", "gpt-6-luna"},
	} {
		_, saveError := runs.store.UpsertRoleConfig(background, sqlitestore.UpsertRoleConfigInput{
			ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(shopProjectID), Role: role, Provider: reviewer[0], Model: reviewer[1],
		})
		if saveError != nil {
			test.Fatal(saveError)
		}
	}
	coordinator := &harnessloop.Coordinator{
		Store: runs.store, RetryBackoff: time.Millisecond, ReadOnlyChecker: fakeReadOnlyChecker{},
		LeaseManager: &harnessloop.WorkspaceLeaseManager{Store: runs.store}, Experience: &harnessloop.ExperienceEngine{Store: runs.store},
		DefaultInitialExecFn: func(_ context.Context, request harnessloop.InitialExecRequest) error {
			runs.worked("worker", request.WorktreePath)
			if runs.work != nil {
				runs.work(request)
				return nil
			}
			return writeInSource(request.WorktreePath, string(request.SessionID)+".js")
		},
		DefaultAutoFixFn: func(context.Context, harnessloop.FixRequest) error { return nil },
		RunLintFn: func(_ context.Context, folder, _, _ string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
			runs.worked("check", folder)
			return harnessloop.LintTestResult{Passed: true, Output: "scripted"}, nil
		},
		RunAntimockFn: func(context.Context, harnessloop.AntimockInput) (harnessloop.AntimockResult, error) {
			return harnessloop.AntimockResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, request harnessloop.QARequest) (harnessloop.QAResult, error) {
			runs.worked("QA", request.WorktreePath)
			if request.SessionID == runs.rejected {
				return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusFail, Summary: "not what was asked"}, nil
			}
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}
	defaults, buildError := buildHarnessStudioDAGDefaults(runs.store, coordinator, nil, fakeReadOnlyChecker{}, nil, nil)
	if buildError != nil {
		test.Fatal(buildError)
	}
	defaults.specQAFn = func(_ context.Context, request harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
		runs.worked("contract writer", "")
		return harnessloop.SpecQAOutput{ContractID: "contract-" + request.BatchID, NormalizedBrief: request.Brief}, nil
	}
	defaults.guildQAFn = func(_ context.Context, request harnessloop.GuildQAInvocation) (harnessloop.QAResult, error) {
		runs.worked("QA", request.WorkspaceRoot)
		return harnessloop.QAResult{Status: "QA_PASS", Summary: "ok"}, nil
	}
	defaults.integratedUATFn = func(_ context.Context, request harnessloop.IntegratedUATInvocation) (harnessloop.IntegratedUATOutput, error) {
		runs.worked("tester", request.WorkspaceRoot)
		return harnessloop.IntegratedUATOutput{Passed: true, Summary: "ok"}, nil
	}
	defaults.redTeamFn = func(context.Context, harnessloop.RedTeamTurnInvocation) (harnessloop.RedTeamTurnOutput, error) {
		runs.worked("attacker", "")
		return harnessloop.RedTeamTurnOutput{Status: harnessloop.RedTeamStatusPass, Summary: "nothing found"}, nil
	}
	runs.harness = buildHarnessStudioDAGRunner(background, runs.store, coordinator, defaults, runs.service, nil, logger)
	runs.reviews = ownerReviewStarts{Coordinator: coordinator, store: runs.store, tasks: runs.harness}
	test.Cleanup(runs.harness.WaitAll)
	return runs
}

// planTasks puts tasks without a worker into the plan of a run. The run starts a worker for each of them itself.
func (runs *shopRuns) planTasks(test *testing.T, batchID string, titles ...string) {
	test.Helper()
	var nodes []sqlitestore.UpsertHarnessProductionDAGNodeInput
	for index, title := range titles {
		nodes = append(nodes, sqlitestore.UpsertHarnessProductionDAGNodeInput{
			ID: batchID + "-" + title, BatchID: batchID, ProjectID: shopProjectID, PhaseNo: sqlitestore.HarnessDAGPhaseNoSpecialistExec,
			GuildID: "guild.pipeline_tooling", Title: title, TaskPrompt: "do " + title, AllowedFilesScope: shopScope, SeqOrder: index + 1,
		})
	}
	if _, saveError := runs.store.UpsertHarnessProductionDAGNodes(context.Background(), shopProjectID, batchID, nodes); saveError != nil {
		test.Fatal(saveError)
	}
}

// approvedTask files a finished board task that a Quick run may take.
func (runs *shopRuns) approvedTask(test *testing.T, name, folder string) domain.SessionRecord {
	test.Helper()
	background, now := context.Background(), time.Now().UTC()
	session, createError := runs.store.CreateSession(background, domain.SessionRecord{
		ProjectID: shopProjectID, Kind: domain.KindWorker, Harness: domain.HarnessCodex, DisplayName: name, CreatedAt: now, UpdatedAt: now,
		Activity: domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata: domain.SessionMetadata{WorkspacePath: folder, Branch: "work", Model: "gpt-6.2-sol"},
	})
	if createError != nil {
		test.Fatal(createError)
	}
	runs.approve(test, session.ID, shopGit(test, folder, "rev-parse", "HEAD"))
	return session
}

// approve lets a task change the files of shopScope.
func (runs *shopRuns) approve(test *testing.T, sessionID domain.SessionID, base string) {
	test.Helper()
	background := context.Background()
	_, grantError := runs.store.UpsertHarnessGrant(background, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sessionID, Scope: shopScope, Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-SHOP", Phase: sqlitestore.HarnessPhase2,
	})
	if grantError != nil {
		test.Fatal(grantError)
	}
	if _, approveError := runs.store.ApproveHarnessGrantWithBaseRevision(background, sessionID, "approved", base); approveError != nil {
		test.Fatal(approveError)
	}
}

func (runs *shopRuns) startAndWait(test *testing.T, input controllers.StartUnifiedRunInput) harnessloop.UnifiedRunState {
	test.Helper()
	input.ProjectID, input.RunMode = shopProjectID, sqlitestore.HarnessUnifiedRunModeUnattended
	started, startError := runs.harness.StartUnifiedRun(context.Background(), input)
	if startError != nil {
		test.Fatal(startError)
	}
	ended, waitError := runs.harness.WaitUnifiedRun(context.Background(), started.BatchID)
	if waitError != nil {
		test.Fatal(waitError)
	}
	return ended
}

func TestProjectFolder_AllSixPhasesWorkThereAndLeaveGitAlone(test *testing.T) {
	runs := newShopRuns(test)
	const batchID = "all-phases"
	runs.planTasks(test, batchID, "prices", "invoice")
	shopGit(test, runs.folder, "add", "older-idea.js") // the user has staged a file; it has to stay staged
	gitBefore, copiesBefore := gitState(test, runs.folder), len(worktreesOf(test, runs.folder))

	ended := runs.startAndWait(test, controllers.StartUnifiedRunInput{
		BatchID: batchID, Preset: sqlitestore.HarnessUnifiedPresetFullStudio, Brief: "a price list and an invoice",
	})

	if ended.Status != sqlitestore.HarnessUnifiedStatusCompleted || ended.CompletedPhase != sqlitestore.HarnessDAGPhaseNoReleaseDistill {
		test.Fatalf("the run ended with %s after phase %d: %s", ended.Status, ended.CompletedPhase, ended.ErrorMessage)
	}
	for _, part := range []string{"contract writer", "worker", "check", "QA", "tester", "attacker"} {
		if !strings.Contains(runs.parts(), part) {
			test.Errorf("no %s worked in this run, only: %s", part, runs.parts())
		}
	}
	for _, place := range runs.places {
		if place.folder != "" && !sameFolder(place.folder, runs.folder) {
			test.Errorf("the %s worked in %q, want the project folder", place.part, place.folder)
		}
	}
	if gitAfter := gitState(test, runs.folder); gitAfter != gitBefore {
		test.Errorf("the run changed the Git state of the project.\nbefore:\n%s\nafter:\n%s", gitBefore, gitAfter)
	}
	if copiesAfter := len(worktreesOf(test, runs.folder)); copiesAfter != copiesBefore {
		test.Errorf("the run made copies: %v", worktreesOf(test, runs.folder))
	}
	made := 0
	for name, content := range filesIn(test, runs.folder) {
		if strings.HasPrefix(name, "src/") && content == madeByATask {
			made++
		}
	}
	if made != 2 {
		test.Errorf("%d files of the two tasks lie in the project folder, want 2: %s", made, namesOf(filesIn(test, runs.folder)))
	}
}

func TestProjectFolder_TasksOfARunComeOneAfterAnotherAndSeeEachOther(test *testing.T) {
	runs := newShopRuns(test)
	const batchID = "one-after-another"
	runs.planTasks(test, batchID, "first", "second", "third")
	var mutex sync.Mutex
	working, most := 0, 0
	seen := []int{}
	runs.work = func(request harnessloop.InitialExecRequest) {
		mutex.Lock()
		working++
		most = max(most, working)
		made, _ := filepath.Glob(filepath.Join(request.WorktreePath, "src", "*.js"))
		seen = append(seen, len(made))
		mutex.Unlock()
		time.Sleep(200 * time.Millisecond)
		_ = writeInSource(request.WorktreePath, string(request.SessionID)+".js")
		mutex.Lock()
		working--
		mutex.Unlock()
	}
	ended := runs.startAndWait(test, controllers.StartUnifiedRunInput{
		BatchID: batchID, Preset: sqlitestore.HarnessUnifiedPresetStandard, Brief: "three parts", MaxParallel: 3,
	})
	if ended.Status != sqlitestore.HarnessUnifiedStatusCompleted {
		test.Fatalf("the run ended with %s: %s", ended.Status, ended.ErrorMessage)
	}
	if most != 1 {
		test.Errorf("%d workers wrote at the same time, want 1", most)
	}
	for index, count := range seen {
		if count != index {
			test.Errorf("worker %d finds the code of %d earlier tasks, want %d", index+1, count, index)
		}
	}
	if len(seen) != 3 {
		test.Errorf("%d workers worked, want 3", len(seen))
	}
}

func TestProjectFolder_AQuickRunUsesTheNamesOfItsTasks(test *testing.T) {
	runs := newShopRuns(test)
	first := runs.approvedTask(test, "Price list", runs.folder)
	second := runs.approvedTask(test, "", runs.folder)
	ended := runs.startAndWait(test, controllers.StartUnifiedRunInput{
		Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{first.ID, second.ID},
	})
	if ended.Status != sqlitestore.HarnessUnifiedStatusCompleted {
		test.Fatalf("the run ended with %s: %s", ended.Status, ended.ErrorMessage)
	}
	plan, readError := runs.store.GetHarnessProductionDAGSnapshot(context.Background(), shopProjectID, ended.BatchID)
	if readError != nil || len(plan.Nodes) != 2 {
		test.Fatalf("%d tasks in the plan, %v", len(plan.Nodes), readError)
	}
	wanted := map[domain.SessionID]string{first.ID: "Price list", second.ID: string(second.ID)}
	for _, node := range plan.Nodes {
		if node.Title != wanted[node.SessionID] {
			test.Errorf("the task %s is called %q, want %q", node.SessionID, node.Title, wanted[node.SessionID])
		}
	}
}

// TestProjectFolder_ARejectedTaskDoesNotStopTheNextTasksOfAQuickRun holds what was true while every task had its own copy:
// a task that the reviewer never accepts is undone and set aside, and the other tasks are still done.
func TestProjectFolder_ARejectedTaskDoesNotStopTheNextTasksOfAQuickRun(test *testing.T) {
	runs := newShopRuns(test)
	first := runs.approvedTask(test, "Price list", runs.folder)
	second := runs.approvedTask(test, "Invoice", runs.folder)
	runs.rejected = first.ID
	ended := runs.startAndWait(test, controllers.StartUnifiedRunInput{
		Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{first.ID, second.ID},
	})
	plan, readError := runs.store.GetHarnessProductionDAGSnapshot(context.Background(), shopProjectID, ended.BatchID)
	if readError != nil || len(plan.Nodes) != 2 {
		test.Fatalf("%d tasks in the plan, %v", len(plan.Nodes), readError)
	}
	wanted := map[domain.SessionID]string{first.ID: harnessloop.StudioDAGNodeStatusQuarantined, second.ID: sqlitestore.HarnessDAGNodeDone}
	for _, node := range plan.Nodes {
		if node.Status != wanted[node.SessionID] {
			test.Errorf("the task %s ended as %s, want %s", node.Title, node.Status, wanted[node.SessionID])
		}
	}
	files := filesIn(test, runs.folder)
	if files["src/"+string(second.ID)+".js"] != madeByATask {
		test.Errorf("the second task did not do its work, the folder has: %s", namesOf(files))
	}
	if _, found := files["src/"+string(first.ID)+".js"]; found {
		test.Errorf("the rejected work is still in the project folder: %s", namesOf(files))
	}
}

// boardTaskInTurn files a task of the board and returns when its worker is in the middle of its first turn.
func (runs *shopRuns) boardTaskInTurn(test *testing.T, name string) domain.SessionRecord {
	test.Helper()
	session := runs.mustFile(test, name, func(config *ports.SpawnConfig) { config.Async = true })
	runs.waitUntilBegun(test, session.ID)
	return session
}
