package e2e_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// fullAutoProjectID also begins the ids of the tasks: the store calls them "shop-1", "shop-2", and so on.
	fullAutoProjectID = domain.ProjectID("shop")
	// workBranch is what the user has checked out. No task may write on main or master.
	workBranch = "work"
)

// fullAutoProject is one project with the real store, the real engine, and the real HTTP routes. Only the AI and the lint
// command are missing: functions of the test stand in for the worker, the repair, and the reviewer.
type fullAutoProject struct {
	folder      string
	apiURL      string
	store       *sqlite.Store
	engine      *harnessloop.UnifiedFullAutoCompat
	coordinator *harnessloop.Coordinator

	turnsMutex sync.Mutex
	// turns says what the AI did and in which folder, in order, for example "shop-1 was reviewed in the project folder".
	turns []string
}

// newFullAutoProject serves a project whose workers finish at the first attempt and whose reviewer accepts everything.
func newFullAutoProject(test *testing.T) *fullAutoProject {
	test.Helper()
	requestContext := context.Background()
	project := &fullAutoProject{folder: test.TempDir(), store: sqlitetest.MustOpen(test)}
	runGit(test, project.folder, "init")
	runGit(test, project.folder, "checkout", "-b", workBranch)
	runGit(test, project.folder, "config", "user.name", "Test")
	runGit(test, project.folder, "config", "user.email", "test@example.com")
	require.NoError(test, os.WriteFile(filepath.Join(project.folder, "README.md"), []byte("init\n"), 0o644))
	runGit(test, project.folder, "add", "README.md")
	runGit(test, project.folder, "commit", "-m", "init")

	for _, role := range []store.UpsertRoleConfigInput{
		{ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4", Effort: "high"},
		{ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex", Effort: "medium"},
	} {
		_, roleError := project.store.UpsertRoleConfig(requestContext, role)
		require.NoError(test, roleError)
	}
	require.NoError(test, project.store.UpsertProject(requestContext, domain.ProjectRecord{
		ID: string(fullAutoProjectID), Path: project.folder, RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	require.NoError(test, project.store.SetProjectHarnessCommands(requestContext, fullAutoProjectID, "echo lint-ok", "echo test-ok"))

	broadcaster := cdc.NewBroadcaster()
	project.coordinator = &harnessloop.Coordinator{
		Store: project.store, Broadcaster: broadcaster, CDCSource: project.store,
		DefaultInitialExecFn: func(_ context.Context, request harnessloop.InitialExecRequest) error {
			return project.work(request, "implemented\n")
		},
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true, Output: "lint+test passed"}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, request harnessloop.QARequest) (harnessloop.QAResult, error) {
			return project.accept(request), nil
		},
	}
	project.engine = &harnessloop.UnifiedFullAutoCompat{Store: project.store, Coordinator: project.coordinator}

	router := chi.NewRouter()
	httpd.NewAPI(config.Config{}, httpd.APIDeps{
		CDC: project.store, Events: broadcaster, HarnessGrants: project.store, HarnessReviewStore: project.store,
		HarnessReview: project.coordinator, HarnessFullAuto: project.engine, HarnessEvents: broadcaster,
	}).Register(router)
	server := httptest.NewServer(router)
	test.Cleanup(server.Close)
	test.Cleanup(project.engine.Wait)
	project.apiURL = server.URL + "/api/v1"
	return project
}

// addTask files a task that works in the folder and may write only the file "<task id>.txt". Its Grant still waits for the
// user; a start of Full Auto approves the Grants of the tasks it takes.
func (project *fullAutoProject) addTask(test *testing.T, name, folder string) domain.SessionID {
	test.Helper()
	requestContext := context.Background()
	baseRevision, _, revisionError := harnessloop.ComputeWorktreeRevision(requestContext, folder)
	require.NoError(test, revisionError)
	now := time.Now().UTC().Truncate(time.Second)
	session, createError := project.store.CreateSession(requestContext, domain.SessionRecord{
		ProjectID: fullAutoProjectID, Kind: domain.KindWorker, Harness: domain.HarnessCodex, DisplayName: name,
		CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{WorkspacePath: folder},
	})
	require.NoError(test, createError)
	_, grantError := project.store.UpsertHarnessGrant(requestContext, store.UpsertHarnessGrantInput{
		SessionID: session.ID, Scope: fileOfTask(session.ID), Role: "EXECUTOR", Model: "gpt-5.4", OwnerOLID: "OL-E2E-FA",
		Phase: store.HarnessPhase2, BaseRevision: baseRevision,
	})
	require.NoError(test, grantError)
	return session.ID
}

// approveTasks approves the Grants the way the user does before a run.
func (project *fullAutoProject) approveTasks(test *testing.T, tasks ...domain.SessionID) {
	test.Helper()
	for _, task := range tasks {
		_, approveError := project.store.ApproveHarnessGrant(context.Background(), task, "OL-E2E-FA")
		require.NoError(test, approveError)
	}
}

func fileOfTask(task domain.SessionID) string { return string(task) + ".txt" }

// noteTurn remembers a turn of the AI and the folder it was in.
func (project *fullAutoProject) noteTurn(task domain.SessionID, did, folder string) {
	place := "the project folder"
	if filepath.Clean(folder) != filepath.Clean(project.folder) {
		place = folder
	}
	project.turnsMutex.Lock()
	defer project.turnsMutex.Unlock()
	project.turns = append(project.turns, fmt.Sprintf("%s %s in %s", task, did, place))
}

// work is a worker's first turn: it looks for the files that other tasks left in its folder and writes its own file there.
func (project *fullAutoProject) work(request harnessloop.InitialExecRequest, content string) error {
	taskFiles, listError := filepath.Glob(filepath.Join(request.WorktreePath, "*.txt"))
	if listError != nil {
		return listError
	}
	found := []string{"found"}
	for _, file := range taskFiles {
		found = append(found, filepath.Base(file))
	}
	if len(taskFiles) == 0 {
		found = append(found, "nothing")
	}
	project.noteTurn(request.SessionID, strings.Join(found, " ")+" and worked", request.WorktreePath)
	return os.WriteFile(filepath.Join(request.WorktreePath, fileOfTask(request.SessionID)), []byte(content), 0o644)
}

func (project *fullAutoProject) accept(request harnessloop.QARequest) harnessloop.QAResult {
	project.noteTurn(request.SessionID, "was reviewed", request.WorktreePath)
	return harnessloop.QAResult{Status: store.HarnessRoundStatusPass, Summary: "verified on real app"}
}

// call sends one request to the app and reads the JSON answer. It may be used outside the goroutine of the test.
func (project *fullAutoProject) call(method, route string, body, answer any) (int, error) {
	content, encodeError := json.Marshal(body)
	if encodeError != nil {
		return 0, encodeError
	}
	request, requestError := http.NewRequest(method, project.apiURL+route, bytes.NewReader(content))
	if requestError != nil {
		return 0, requestError
	}
	request.Header.Set("Content-Type", "application/json")
	response, callError := http.DefaultClient.Do(request)
	if callError != nil {
		return 0, callError
	}
	defer response.Body.Close()
	return response.StatusCode, json.NewDecoder(response.Body).Decode(answer)
}

const (
	startAllRoute      = "/projects/" + string(fullAutoProjectID) + "/harness-full-auto/start"
	startSelectedRoute = startAllRoute + "-selected"
	latestRunRoute     = "/projects/" + string(fullAutoProjectID) + "/harness-full-auto"
)

// runToTheEnd starts Full Auto, waits for its end, and returns the run as the app shows it then.
func (project *fullAutoProject) runToTheEnd(test *testing.T, route string, start controllers.StartFullAutoRequest) controllers.FullAutoSnapshotDTO {
	test.Helper()
	start.Mode = store.FullAutoModeUntilDone
	var started, ended controllers.FullAutoSnapshotDTO
	status, startError := project.call(http.MethodPost, route, start, &started)
	require.NoError(test, startError)
	require.Equal(test, http.StatusOK, status)
	project.engine.Wait()
	status, readError := project.call(http.MethodGet, latestRunRoute, nil, &ended)
	require.NoError(test, readError)
	require.Equal(test, http.StatusOK, status)
	require.NotNil(test, ended.Run)
	require.Equal(test, store.FullAutoStatusCompleted, ended.Run.Status, "items=%+v", ended.Items)
	return ended
}

// requireRefused sends a start that has to be refused for the reason of the code, checks that nothing of a run has begun, and
// returns the answer.
func (project *fullAutoProject) requireRefused(test *testing.T, route string, start controllers.StartFullAutoRequest, code string) envelope.APIError {
	test.Helper()
	start.Mode = store.FullAutoModeUntilDone
	var refusal envelope.APIError
	status, startError := project.call(http.MethodPost, route, start, &refusal)
	require.NoError(test, startError)
	project.engine.Wait()
	assert.Equal(test, http.StatusConflict, status)
	assert.Equal(test, code, refusal.Code, refusal.Message)

	var latest controllers.FullAutoSnapshotDTO
	status, readError := project.call(http.MethodGet, latestRunRoute, nil, &latest)
	require.NoError(test, readError)
	assert.Equal(test, http.StatusOK, status)
	assert.Nil(test, latest.Run, "a refused start left a run")
	assert.Empty(test, latest.Items, "a refused start left tasks of a run")
	assert.Empty(test, project.turns, "a refused start gave the AI a turn")
	grants, grantsError := project.store.ListHarnessGrants(context.Background())
	require.NoError(test, grantsError)
	require.NotEmpty(test, grants)
	for _, grant := range grants {
		assert.Equal(test, store.HarnessGrantPending, grant.ApprovalStatus, "a refused start approved the Grant of %s", grant.SessionID)
	}
	if test.Failed() {
		test.FailNow()
	}
	return refusal
}

func (project *fullAutoProject) review(test *testing.T, task domain.SessionID) controllers.HarnessReviewSnapshotDTO {
	test.Helper()
	var review controllers.HarnessReviewSnapshotDTO
	status, readError := project.call(http.MethodGet, "/sessions/"+string(task)+"/harness-review", nil, &review)
	require.NoError(test, readError)
	require.Equal(test, http.StatusOK, status)
	return review
}

func (project *fullAutoProject) requireContent(test *testing.T, task domain.SessionID, want string) {
	test.Helper()
	content, readError := os.ReadFile(filepath.Join(project.folder, fileOfTask(task)))
	require.NoError(test, readError, "the work of %s is not in the project folder", task)
	require.Equal(test, want, string(content))
}

func runGit(test *testing.T, folder string, arguments ...string) string {
	test.Helper()
	output, gitError := exec.Command("git", append([]string{"-C", folder}, arguments...)...).CombinedOutput()
	require.NoError(test, gitError, "git %v failed: %s", arguments, output)
	return string(output)
}

// gitState is everything that a run must leave to the user: the commit and the branch that are checked out, all branches, all
// copies of the project, and the staging area.
func gitState(test *testing.T, folder string) string {
	test.Helper()
	return strings.Join([]string{
		runGit(test, folder, "rev-parse", "HEAD"),
		runGit(test, folder, "symbolic-ref", "HEAD"),
		runGit(test, folder, "for-each-ref", "refs/heads"),
		runGit(test, folder, "worktree", "list", "--porcelain"),
		runGit(test, folder, "diff", "--cached", "--name-only"),
	}, "\n")
}

func TestE2E_FullAuto_HTTPAPI_ThroughCoordinatorAndStore(test *testing.T) {
	project := newFullAutoProject(test)
	firstTask := project.addTask(test, "Price list", project.folder)
	secondTask := project.addTask(test, "Shopping cart", project.folder)
	project.approveTasks(test, firstTask, secondTask)
	gitBefore := gitState(test, project.folder)

	ended := project.runToTheEnd(test, startAllRoute, controllers.StartFullAutoRequest{})

	require.Equal(test, 2, ended.Run.DoneCount, "items=%+v", ended.Items)
	require.Equal(test, 0, ended.Run.BlockedCount, "items=%+v", ended.Items)
	require.Equal(test, store.HarnessReviewStatusQAPass, project.review(test, firstTask).State.ReviewStatus)
	require.Equal(test, store.HarnessReviewStatusQAPass, project.review(test, secondTask).State.ReviewStatus)

	// All tasks work in the project folder, one after another: the second finds what the first has left there. Their files are
	// the only thing the run leaves behind.
	require.Equal(test, []string{
		"shop-1 found nothing and worked in the project folder",
		"shop-1 was reviewed in the project folder",
		"shop-2 found shop-1.txt and worked in the project folder",
		"shop-2 was reviewed in the project folder",
	}, project.turns)
	require.Len(test, ended.Items, 2)
	for _, item := range ended.Items {
		require.Equal(test, filepath.Clean(project.folder), filepath.Clean(item.WorktreePath))
	}
	project.requireContent(test, firstTask, "implemented\n")
	project.requireContent(test, secondTask, "implemented\n")
	require.Equal(test, "?? shop-1.txt\n?? shop-2.txt\n", runGit(test, project.folder, "status", "--porcelain"))
	require.Equal(test, gitBefore, gitState(test, project.folder))
}

func TestE2E_FullAuto_QAFailAutoFixPassRefusalsAndOutOfTurnEditMakesApprovalStale(test *testing.T) {
	test.Run("a rejected task is repaired and then accepted", func(test *testing.T) {
		project := newFullAutoProject(test)
		rejectedTask := project.addTask(test, "Price list", project.folder)
		otherTasks := []domain.SessionID{project.addTask(test, "Shopping cart", project.folder), project.addTask(test, "Checkout", project.folder)}
		project.approveTasks(test, append(otherTasks, rejectedTask)...)
		project.coordinator.DefaultInitialExecFn = func(_ context.Context, request harnessloop.InitialExecRequest) error {
			if request.SessionID == rejectedTask {
				return project.work(request, "v1-buggy\n")
			}
			return project.work(request, "implemented\n")
		}
		project.coordinator.DefaultAutoQAFn = func(_ context.Context, request harnessloop.QARequest) (harnessloop.QAResult, error) {
			verdict := project.accept(request)
			content, readError := os.ReadFile(filepath.Join(request.WorktreePath, fileOfTask(rejectedTask)))
			if readError != nil {
				return harnessloop.QAResult{}, readError
			}
			if request.SessionID == rejectedTask && string(content) == "v1-buggy\n" {
				verdict = harnessloop.QAResult{
					Status: store.HarnessRoundStatusQAFail, Summary: "the price list is wrong",
					Findings: []store.HarnessReviewFinding{{ID: "E2E-1", Tier: "TIER_B", File: fileOfTask(rejectedTask), Title: "Fix v1"}},
				}
			}
			return verdict, nil
		}
		project.coordinator.DefaultAutoFixFn = func(_ context.Context, request harnessloop.FixRequest) error {
			findings := make([]string, 0, len(request.Findings))
			for _, finding := range request.Findings {
				findings = append(findings, finding.ID)
			}
			project.noteTurn(request.SessionID, "repaired "+strings.Join(findings, " "), request.WorktreePath)
			return os.WriteFile(filepath.Join(request.WorktreePath, fileOfTask(rejectedTask)), []byte("v2-fixed\n"), 0o644)
		}

		ended := project.runToTheEnd(test, startAllRoute, controllers.StartFullAutoRequest{})

		require.Equal(test, 3, ended.Run.DoneCount, "items=%+v", ended.Items)
		require.Equal(test, 0, ended.Run.BlockedCount, "items=%+v", ended.Items)
		require.Equal(test, []string{
			"shop-1 found nothing and worked in the project folder",
			"shop-1 was reviewed in the project folder",
			"shop-1 repaired E2E-1 in the project folder",
			"shop-1 was reviewed in the project folder",
			"shop-2 found shop-1.txt and worked in the project folder",
			"shop-2 was reviewed in the project folder",
			"shop-3 found shop-1.txt shop-2.txt and worked in the project folder",
			"shop-3 was reviewed in the project folder",
		}, project.turns)
		review := project.review(test, rejectedTask)
		require.Equal(test, store.HarnessReviewStatusQAPass, review.State.ReviewStatus)
		var verdicts []string
		for _, round := range review.Rounds {
			if round.Stage == store.HarnessReviewStatusQAReview {
				verdicts = append(verdicts, round.Status)
			}
		}
		require.Equal(test, []string{store.HarnessRoundStatusQAFail, store.HarnessRoundStatusPass}, verdicts, "rounds=%+v", review.Rounds)
		project.requireContent(test, rejectedTask, "v2-fixed\n")
		for _, task := range otherTasks {
			require.Equal(test, store.HarnessReviewStatusQAPass, project.review(test, task).State.ReviewStatus)
			project.requireContent(test, task, "implemented\n")
		}
	})

	test.Run("a start that names an integration session is refused", func(test *testing.T) {
		project := newFullAutoProject(test)
		project.addTask(test, "Price list", project.folder)
		integration := project.addTask(test, "Integration", project.folder)

		refusal := project.requireRefused(test, startAllRoute, controllers.StartFullAutoRequest{IntegrationSessionID: integration}, "HARNESS_INTEGRATION_SESSION_GONE")

		require.Contains(test, refusal.Message, "integration session")
		// The same start without the integration session goes through, so nothing else was wrong with it. Both sessions are
		// ordinary tasks now.
		ended := project.runToTheEnd(test, startAllRoute, controllers.StartFullAutoRequest{})
		require.Equal(test, 2, ended.Run.DoneCount, "items=%+v", ended.Items)
		require.Equal(test, 0, ended.Run.BlockedCount, "items=%+v", ended.Items)
	})

	test.Run("a start with a task in a copy is refused and names the task", func(test *testing.T) {
		project := newFullAutoProject(test)
		copyOfProject := filepath.Join(test.TempDir(), "copy")
		runGit(test, project.folder, "worktree", "add", "-b", "old-task", copyOfProject)
		task := project.addTask(test, "Price list", project.folder)
		taskInCopy := project.addTask(test, "Old invoice", copyOfProject)
		gitBefore := gitState(test, project.folder)

		for route, start := range map[string]controllers.StartFullAutoRequest{
			startAllRoute:      {}, // nobody chose the tasks
			startSelectedRoute: {SessionIDs: []domain.SessionID{task, taskInCopy}},
		} {
			refusal := project.requireRefused(test, route, start, "HARNESS_TASK_IN_COPY")
			require.Contains(test, refusal.Message, "Old invoice")
			require.Equal(test, []any{
				map[string]any{"sessionId": string(taskInCopy), "name": "Old invoice", "folder": filepath.Clean(copyOfProject)},
			}, refusal.Details["tasks"])
		}
		require.Empty(test, runGit(test, copyOfProject, "status", "--porcelain"), "the copy was changed")

		// Without the task in the copy the run goes through, and the copy stays as it is.
		ended := project.runToTheEnd(test, startSelectedRoute, controllers.StartFullAutoRequest{SessionIDs: []domain.SessionID{task}})
		require.Equal(test, 1, ended.Run.DoneCount, "items=%+v", ended.Items)
		require.Equal(test, 0, ended.Run.BlockedCount, "items=%+v", ended.Items)
		require.Empty(test, runGit(test, copyOfProject, "status", "--porcelain"), "the copy was changed")
		require.Equal(test, gitBefore, gitState(test, project.folder))
	})

	// The run itself finds the change here. Once no run looks at the folder any more, a watcher of the daemon does it; the
	// tests of that watcher are in backend/internal/daemon.
	test.Run("a file changed by hand after the approval takes the approval back", func(test *testing.T) {
		const changedByHand = "out-of-turn-after-qa-pass\n"
		project := newFullAutoProject(test)
		untouchedTask := project.addTask(test, "Price list", project.folder)
		changedTask := project.addTask(test, "Shopping cart", project.folder)
		project.approveTasks(test, untouchedTask, changedTask)
		statusBeforeTheChange := ""
		project.coordinator.DefaultAutoQAFn = func(_ context.Context, request harnessloop.QARequest) (harnessloop.QAResult, error) {
			verdict := project.accept(request)
			if request.SessionID != changedTask {
				return verdict, nil
			}
			// The reviewer hands its verdict in over HTTP, as a real one does. From then on the task counts as accepted, and
			// nobody has the turn to write. Now the user saves a file in an editor.
			var accepted controllers.HarnessReviewSnapshotDTO
			_, submitError := project.call(http.MethodPost, "/sessions/"+string(changedTask)+"/harness-review/qa-submit", map[string]string{
				"runId": request.RunID, "qaRoundId": request.QARoundID, "expectedRevision": request.Revision,
				"status": verdict.Status, "summary": verdict.Summary,
			}, &accepted)
			if submitError != nil {
				return harnessloop.QAResult{}, submitError
			}
			statusBeforeTheChange = accepted.State.ReviewStatus
			return verdict, os.WriteFile(filepath.Join(project.folder, fileOfTask(changedTask)), []byte(changedByHand), 0o644)
		}

		ended := project.runToTheEnd(test, startAllRoute, controllers.StartFullAutoRequest{})

		require.Equal(test, store.HarnessReviewStatusQAPass, statusBeforeTheChange, "the task was never accepted")
		review := project.review(test, changedTask)
		require.Equal(test, store.HarnessReviewStatusStale, review.State.ReviewStatus)
		require.Equal(test, "worktree modified after QA_PASS", review.State.StaleReason)
		require.Equal(test, 1, ended.Run.DoneCount, "items=%+v", ended.Items)
		require.Equal(test, 1, ended.Run.BlockedCount, "items=%+v", ended.Items)
		require.Len(test, ended.Items, 2)
		require.Equal(test, changedTask, ended.Items[1].SessionID)
		require.Equal(test, store.FullAutoItemBlocked, ended.Items[1].Status)
		require.Contains(test, ended.Items[1].BlockReason, "worktree modified after QA_PASS")
		project.requireContent(test, changedTask, changedByHand)
	})
}
