package daemon

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// These settings tell the test program that it was started to be a worker, or the chat host of a worker.
const (
	workerProcessSwitch   = "AO_HARNESS_WORKER_PROCESS"
	chatHostFolderSetting = "AO_HARNESS_CHAT_HOST_DATA"
	chatHostSession       = "AO_HARNESS_CHAT_HOST_SESSION"
)

// TestHarnessWorkerProcess is no test of its own. Started as another program, it is the process of a worker: it does nothing
// and lives until somebody ends it.
func TestHarnessWorkerProcess(_ *testing.T) {
	if os.Getenv(workerProcessSwitch) == "1" {
		time.Sleep(20 * time.Minute)
	}
}

// workerProcess is a real process of the operating system that stands for the AI of a worker.
type workerProcess struct {
	command *exec.Cmd
	reaped  chan struct{}
	kill    sync.Once
	// isHost: it is a chat host. When the daemon hears that it has stopped, its AI process is gone, and the host itself needs a
	// moment to end its own program.
	isHost bool
}

func startWorkerProcess(test *testing.T) *workerProcess {
	test.Helper()
	return startOwnProgram(test, "TestHarnessWorkerProcess", workerProcessSwitch+"=1")
}

// TestHarnessChatHostProcess is no test of its own. Started as another program, it is a chat host as the daemon starts it: it
// keeps the AI process of a worker alive while no daemon is connected to it.
func TestHarnessChatHostProcess(test *testing.T) {
	dataDirectory := os.Getenv(chatHostFolderSetting)
	if dataDirectory == "" {
		return
	}
	hostError := persistenthost.RunCommand(context.Background(), []string{
		os.Getenv(chatHostSession), dataDirectory, dataDirectory, "--", os.Args[0], "-test.run=^TestHarnessWorkerProcess$",
	})
	if hostError != nil {
		test.Fatal(hostError)
	}
}

// startChatHost starts such a host together with its AI process and returns when it can be reached. It ends when it is asked to.
func startChatHost(test *testing.T, dataDirectory string, sessionID domain.SessionID) *workerProcess {
	test.Helper()
	process := startOwnProgram(test, "TestHarnessChatHostProcess",
		workerProcessSwitch+"=1", chatHostFolderSetting+"="+dataDirectory, chatHostSession+"="+string(sessionID))
	process.isHost = true
	waitUntil(test, "the chat host can be reached", func() bool {
		hostProcess, isAlive := persistenthost.HostPID(dataDirectory, string(sessionID))
		return isAlive && hostProcess == process.processID()
	})
	return process
}

// startOwnProgram starts this test program once more as another process that runs only the named function.
func startOwnProgram(test *testing.T, function string, settings ...string) *workerProcess {
	test.Helper()
	process := &workerProcess{command: exec.Command(os.Args[0], "-test.run=^"+function+"$"), reaped: make(chan struct{})}
	process.command.Env = append(os.Environ(), settings...)
	if startError := process.command.Start(); startError != nil {
		test.Fatal(startError)
	}
	go func() {
		defer close(process.reaped)
		_ = process.command.Wait()
	}()
	test.Cleanup(process.end)
	return process
}

func (process *workerProcess) processID() int { return process.command.Process.Pid }

func (process *workerProcess) isAlive() bool { return harnessloop.IsProcessAlive(process.processID()) }

// livesOn is isAlive for a process that was just reported as stopped.
func (process *workerProcess) livesOn() bool {
	if process.isHost {
		select {
		case <-process.reaped:
		case <-time.After(5 * time.Second):
		}
	}
	return process.isAlive()
}

// end is what the Owner does with a program that does not listen: it ends it from outside.
func (process *workerProcess) end() {
	process.kill.Do(func() { _ = process.command.Process.Kill() })
	<-process.reaped
}

// leaveEarlyShop is a shopRuns in which the Harness stops workers for real: the function that ends a worker and checks it is the
// one of the daemon. No AI runs. The processes are real ones.
type leaveEarlyShop struct {
	*shopRuns
	coordinator *harnessloop.Coordinator
	launcher    *fakeHarnessRestartLauncher
}

func newLeaveEarlyShop(test *testing.T) *leaveEarlyShop {
	test.Helper()
	shop := &leaveEarlyShop{shopRuns: newShopRuns(test), launcher: newFakeHarnessRestartLauncher()}
	shop.coordinator = shop.reviews.Coordinator
	shop.stopWorkersForReal()
	return shop
}

func (shop *leaveEarlyShop) stopWorkersForReal() {
	shop.coordinator.ConfirmRunStoppedFn = buildHarnessConfirmRunStoppedFn(shop.dataDir, shop.launcher, nil, nil, shop.service)
	shop.coordinator.PendingQuestionFn = buildHarnessPendingQuestionFn(shop.store)
	shop.coordinator.OpenTurnFn = buildHarnessOpenTurnFn(shop.store)
}

// chatTask is an approved task whose worker is a chat, with the worker's activity "idle".
//
// The label is wrong on purpose in most of these tests: the worker's process is alive all the same.
func (shop *leaveEarlyShop) chatTask(test *testing.T, name string) domain.SessionID {
	test.Helper()
	background, now := context.Background(), time.Now().UTC()
	session, createError := shop.store.CreateSession(background, domain.SessionRecord{
		ProjectID: shopProjectID, Kind: domain.KindWorker, Harness: domain.HarnessCodex, Mode: domain.SessionModeChat, DisplayName: name,
		CreatedAt: now, UpdatedAt: now, Activity: domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata: domain.SessionMetadata{
			WorkspacePath: shop.folder, Branch: "work", Model: "gpt-6.2-sol", ControllerGeneration: "generation-1", ProviderConversationID: "thread-" + name,
		},
	})
	if createError != nil {
		test.Fatal(createError)
	}
	_, conversationError := shop.store.CreateConversation(background, conversationOf(session.ID), domain.ConversationScopeSession, shopProjectID, session.ID, now)
	if conversationError != nil {
		test.Fatal(conversationError)
	}
	shop.approve(test, session.ID, shopGit(test, shop.folder, "rev-parse", "HEAD"))
	return session.ID
}

func conversationOf(sessionID domain.SessionID) string { return "conversation-" + string(sessionID) }

// runsWhereNobodyAnswers makes a living process the chat host of a worker. Its address answers nobody, so the daemon can neither
// end it politely nor prove that it belongs to the session.
func (shop *leaveEarlyShop) runsWhereNobodyAnswers(test *testing.T, sessionID domain.SessionID, process *workerProcess) {
	test.Helper()
	directory := filepath.Join(shop.dataDir, "chat-hosts", string(sessionID))
	if createError := os.MkdirAll(directory, 0o700); createError != nil {
		test.Fatal(createError)
	}
	descriptor, encodeError := json.Marshal(persistenthost.Descriptor{
		Version: persistenthost.ProtocolVersion, SessionID: string(sessionID), Address: "127.0.0.1:0", Token: "nobody-listens",
		PID: process.processID(), StartedAt: time.Now().UTC(),
	})
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	if writeError := os.WriteFile(filepath.Join(directory, "host.json"), descriptor, 0o600); writeError != nil {
		test.Fatal(writeError)
	}
}

// noteProcess notes the process at the run the way the daemon does after it has sent a message to the worker: with its start
// time, which proves later that it is still the same process.
func (shop *leaveEarlyShop) noteProcess(sessionID domain.SessionID, process *workerProcess) error {
	background := context.Background()
	snapshot, readError := shop.store.GetHarnessReviewSnapshot(background, sessionID)
	if readError != nil {
		return readError
	}
	began, _ := processalive.StartTime(process.processID())
	return shop.store.UpdateActiveHarnessPID(background, sessionID, snapshot.State.ActiveRunID, process.processID(), began)
}

// ask leaves a question of the worker open in its chat.
func (shop *leaveEarlyShop) ask(sessionID domain.SessionID, question string) error {
	return shop.store.UpsertActivity(context.Background(), conversationOf(sessionID), "", domain.ConversationActivity{
		ID: "question-" + string(sessionID), Kind: domain.ActivityKindUserInput, Status: domain.ActivityStatusPending,
		Summary: question, RequestID: "request-" + string(sessionID),
	}, time.Now().UTC())
}

func (shop *leaveEarlyShop) review(test *testing.T, sessionID domain.SessionID) sqlitestore.HarnessReviewState {
	test.Helper()
	snapshot, readError := shop.store.GetHarnessReviewSnapshot(context.Background(), sessionID)
	if readError != nil {
		test.Fatal(readError)
	}
	return snapshot.State
}

// wantFolderClosed checks everything that has to be true after a worker could not be stopped.
func (shop *leaveEarlyShop) wantFolderClosed(test *testing.T, sessionID domain.SessionID, process *workerProcess, filesBefore map[string]string) {
	test.Helper()
	state := shop.review(test, sessionID)
	if state.ActiveRunID == "" || !state.StopNotConfirmed {
		test.Errorf("the lock is gone although the worker goes on: run %q, marked %v", state.ActiveRunID, state.StopNotConfirmed)
	}
	if !strings.Contains(state.NeedsYouReason, "could not be stopped") && !strings.Contains(state.NeedsYouReason, "still alive") {
		test.Errorf("the card does not say that the worker goes on: %q", state.NeedsYouReason)
	}
	if state.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou {
		test.Errorf("the card shows %q and not the reason", state.ReviewStatus)
	}
	if !process.isAlive() {
		test.Error("a process was killed that nobody has proven to belong to the task")
	}
	filesAfter := filesIn(test, shop.folder)
	for name, content := range filesBefore {
		if filesAfter[name] != content {
			test.Errorf("%s was changed while the worker could still write", name)
		}
	}
	turns := harnessFirstTurns{store: shop.store}
	turn, enterError := turns.TryEnter(context.Background(), domain.SessionRecord{ID: "somebody-else"}, domain.ProjectRecord{ID: string(shopProjectID), Path: shop.folder})
	if turn != nil || enterError != nil {
		test.Errorf("another task of the board got the folder: %v, %v", turn, enterError)
	}
	busyError := shop.store.CheckHarnessWorktreeAvailable(context.Background(), shop.folder, "somebody-else")
	if busyError == nil {
		test.Error("another task of a run got the folder")
	}
}

// wantFolderFree checks that the worker has ended and that the next task may come.
func (shop *leaveEarlyShop) wantFolderFree(test *testing.T, sessionID domain.SessionID, process *workerProcess) {
	test.Helper()
	state := shop.review(test, sessionID)
	if state.ActiveRunID != "" || state.StopNotConfirmed {
		test.Errorf("the lock stays: run %q, marked %v, %q", state.ActiveRunID, state.StopNotConfirmed, state.NeedsYouReason)
	}
	if process != nil && process.livesOn() {
		test.Error("the lock is free and the worker goes on")
	}
	turns := harnessFirstTurns{store: shop.store}
	kept, readError := turns.keptLockIn(context.Background(), shop.folder)
	if kept != nil || readError != nil {
		test.Errorf("the next task has to wait: %+v, %v", kept, readError)
	}
	busyError := shop.store.CheckHarnessWorktreeAvailable(context.Background(), shop.folder, "somebody-else")
	if busyError != nil {
		test.Errorf("the next task has to wait: %v", busyError)
	}
}

// restartHarness starts the services of the daemon once more on the same data, and the Harness with them. The daemon that ended
// has told its workers nothing, so their processes go on.
func (shop *leaveEarlyShop) restartHarness(test *testing.T) {
	test.Helper()
	former, formerPhases := shop.coordinator, shop.harness.defaults
	shop.harness.WaitAll()
	shop.restart(test)
	coordinator := &harnessloop.Coordinator{
		Store: shop.store, RetryBackoff: former.RetryBackoff, ReadOnlyChecker: former.ReadOnlyChecker,
		LeaseManager: &harnessloop.WorkspaceLeaseManager{Store: shop.store}, Experience: &harnessloop.ExperienceEngine{Store: shop.store},
		DefaultInitialExecFn: former.DefaultInitialExecFn, DefaultAutoFixFn: former.DefaultAutoFixFn, DefaultAutoQAFn: former.DefaultAutoQAFn,
		RunLintFn: former.RunLintFn, RunAntimockFn: former.RunAntimockFn,
	}
	defaults, buildError := buildHarnessStudioDAGDefaults(shop.store, coordinator, nil, fakeReadOnlyChecker{}, nil, nil)
	if buildError != nil {
		test.Fatal(buildError)
	}
	defaults.specQAFn, defaults.guildQAFn = formerPhases.specQAFn, formerPhases.guildQAFn
	defaults.integratedUATFn, defaults.redTeamFn = formerPhases.integratedUATFn, formerPhases.redTeamFn
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	shop.harness = buildHarnessStudioDAGRunner(context.Background(), shop.store, coordinator, defaults, shop.service, nil, logger)
	shop.reviews = ownerReviewStarts{Coordinator: coordinator, store: shop.store, tasks: shop.harness}
	shop.coordinator = coordinator
	shop.stopWorkersForReal()
	test.Cleanup(shop.harness.WaitAll)
}

// checkRunsOfLastStart is what the app does after its start with the runs that the last one has left.
func (shop *leaveEarlyShop) checkRunsOfLastStart(interrupted []sqlitestore.HarnessReviewState) error {
	return shop.harness.CheckRunsOfLastStart(context.Background(), shop.coordinator, interrupted)
}

// harnessTables reads every row of every table of the Harness, as it is stored. One entry is one column of one row.
func (shop *leaveEarlyShop) harnessTables(test *testing.T) map[string]string {
	test.Helper()
	database, openError := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(shop.storeDir, "ao.db"))+"?mode=ro")
	if openError != nil {
		test.Fatal(openError)
	}
	defer func() { _ = database.Close() }()
	tables := queryRows(test, database, `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'harness_%' ORDER BY name`)
	stored := map[string]string{}
	for _, table := range tables {
		name := table["name"]
		for index, row := range queryRows(test, database, "SELECT * FROM "+name) {
			for column, value := range row {
				stored[fmt.Sprintf("%s[%d].%s", name, index, column)] = value
			}
		}
	}
	if len(stored) == 0 {
		test.Fatal("no row of the Harness was found, so nothing would be compared")
	}
	return stored
}

// changeStored writes a value that this version of the app does not store any more, as an older version may have left it.
func (shop *leaveEarlyShop) changeStored(test *testing.T, statement string) {
	test.Helper()
	database, openError := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(shop.storeDir, "ao.db"))+"?_pragma=busy_timeout(10000)")
	if openError != nil {
		test.Fatal(openError)
	}
	defer func() { _ = database.Close() }()
	if _, writeError := database.Exec(statement); writeError != nil {
		test.Fatal(writeError)
	}
}

func queryRows(test *testing.T, database *sql.DB, query string) []map[string]string {
	test.Helper()
	rows, queryError := database.Query(query)
	if queryError != nil {
		test.Fatal(queryError)
	}
	defer func() { _ = rows.Close() }()
	columns, columnError := rows.Columns()
	if columnError != nil {
		test.Fatal(columnError)
	}
	var found []map[string]string
	for rows.Next() {
		values, places := make([]any, len(columns)), make([]any, len(columns))
		for index := range values {
			places[index] = &values[index]
		}
		if scanError := rows.Scan(places...); scanError != nil {
			test.Fatal(scanError)
		}
		row := map[string]string{}
		for index, column := range columns {
			row[column] = fmt.Sprintf("%v", values[index])
		}
		found = append(found, row)
	}
	if endError := rows.Err(); endError != nil {
		test.Fatal(endError)
	}
	return found
}

// changedColumns names what is different between two results of harnessTables.
func changedColumns(before, after map[string]string) []string {
	var changed []string
	for name, value := range before {
		if after[name] != value {
			changed = append(changed, name)
		}
	}
	for name := range after {
		if _, wasThere := before[name]; !wasThere {
			changed = append(changed, name)
		}
	}
	sort.Strings(changed)
	return changed
}
