package daemon

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	telemetryadapter "github.com/aoagents/agent-orchestrator/backend/internal/adapters/telemetry"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/lifecycle"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	browsersvc "github.com/aoagents/agent-orchestrator/backend/internal/service/browser"
	sessionsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/session"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
)

const (
	shopProjectID = domain.ProjectID("shop")
	// shopWait is far longer than anything these tests wait for, so that only a real standstill ends it.
	shopWait = 30 * time.Second
	// shopQuiet is how long a task has to stay still before a test believes that it is waiting.
	shopQuiet = 1200 * time.Millisecond
)

// scriptedWorkers stand in for the AI of every chat session. A turn begins when the daemon delivers it, and it lasts until the
// test finishes it.
type scriptedWorkers struct {
	mutex sync.Mutex
	// work is what a worker does at the beginning of its turn, in the folder that the daemon started it in.
	work   func(sessionID domain.SessionID, folder string)
	queued map[domain.SessionID][]string
	open   map[domain.SessionID]string
	ended  map[string]bool
	folder map[domain.SessionID]string
	// rules are the standing instructions that each session was started with.
	rules map[domain.SessionID]string
	// environments are what the agent process of each session gets, one entry for every start and resume.
	environments map[domain.SessionID][]map[string]string
	alive        map[domain.SessionID]bool
	events       []string
	turns        int
}

func newScriptedWorkers() *scriptedWorkers {
	return &scriptedWorkers{
		queued: map[domain.SessionID][]string{}, open: map[domain.SessionID]string{}, ended: map[string]bool{},
		folder: map[domain.SessionID]string{}, rules: map[domain.SessionID]string{}, alive: map[domain.SessionID]bool{},
		environments: map[domain.SessionID][]map[string]string{},
	}
}

func (workers *scriptedWorkers) SupportsChat(domain.AgentHarness) bool { return true }

func (workers *scriptedWorkers) PermissionModes(context.Context, domain.AgentHarness) ([]ports.PermissionMode, error) {
	return ports.PermissionModesStrictestFirst, nil
}

func (workers *scriptedWorkers) PreflightChat(context.Context, domain.AgentHarness, ports.PermissionMode) error {
	return nil
}

func (workers *scriptedWorkers) StartChat(requestContext context.Context, start sessionmanager.ChatStart) (sessionmanager.ChatStarted, error) {
	environment := start.Env
	if start.PrepareControllerEnv != nil {
		prepared, prepareError := start.PrepareControllerEnv(requestContext, start.ExpectedControllerOwner)
		if prepareError != nil {
			return sessionmanager.ChatStarted{}, prepareError
		}
		environment = prepared
	}
	started := sessionmanager.ChatStarted{ProviderConversationID: "thread-" + string(start.SessionID), ControllerGeneration: "generation-1"}
	if start.ControllerGeneration != "" {
		started.ControllerGeneration = start.ControllerGeneration
	}
	workers.mutex.Lock()
	workers.folder[start.SessionID] = start.WorkspacePath
	workers.rules[start.SessionID] = start.SystemPrompt
	workers.environments[start.SessionID] = append(workers.environments[start.SessionID], environment)
	workers.alive[start.SessionID] = true
	workers.mutex.Unlock()
	if start.ControllerReady != nil {
		if _, readyError := start.ControllerReady(started); readyError != nil {
			return sessionmanager.ChatStarted{}, readyError
		}
	}
	return started, nil
}

// beginTurn lets the worker do its work and leaves the turn open. The caller holds the mutex.
func (workers *scriptedWorkers) beginTurn(sessionID domain.SessionID, turnID string) {
	workers.open[sessionID] = turnID
	workers.events = append(workers.events, "begin "+string(sessionID))
	if workers.work != nil {
		workers.work(sessionID, workers.folder[sessionID])
	}
}

func (workers *scriptedWorkers) nextTurn(sessionID domain.SessionID) string {
	workers.turns++
	return "turn-" + string(sessionID) + "-" + string(rune('0'+workers.turns))
}

func (workers *scriptedWorkers) StartChatTurn(_ context.Context, sessionID domain.SessionID, _ string) (string, error) {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	turnID := workers.nextTurn(sessionID)
	workers.beginTurn(sessionID, turnID)
	return turnID, nil
}

func (workers *scriptedWorkers) RelaySessionChatTurn(requestContext context.Context, sessionID domain.SessionID, text, _ string, _ ports.MessageDeliveryOptions) (string, error) {
	return workers.StartChatTurn(requestContext, sessionID, text)
}

func (workers *scriptedWorkers) HasLiveChatController(sessionID domain.SessionID) bool {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	return workers.alive[sessionID]
}

func (workers *scriptedWorkers) StopChat(_ context.Context, sessionID domain.SessionID) error {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	workers.alive[sessionID] = false
	return nil
}

func (workers *scriptedWorkers) QueueChatPrompt(_ context.Context, sessionID domain.SessionID, _ string) (string, error) {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	turnID := workers.nextTurn(sessionID)
	workers.queued[sessionID] = append(workers.queued[sessionID], turnID)
	return turnID, nil
}

func (workers *scriptedWorkers) DrainChatQueue(_ context.Context, sessionID domain.SessionID) error {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	waiting := workers.queued[sessionID]
	workers.queued[sessionID] = nil
	for _, turnID := range waiting {
		workers.beginTurn(sessionID, turnID)
	}
	return nil
}

// OpenChatTurn and ChatTurnEnded are how the daemon learns that the first turn of a worker is over.
func (workers *scriptedWorkers) OpenChatTurn(_ context.Context, sessionID domain.SessionID) (string, error) {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	if turnID := workers.open[sessionID]; turnID != "" {
		return turnID, nil
	}
	if waiting := workers.queued[sessionID]; len(waiting) > 0 {
		return waiting[0], nil
	}
	return "", nil
}

func (workers *scriptedWorkers) ChatTurnEnded(_ context.Context, turnID string) (bool, error) {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	return workers.ended[turnID], nil
}

// finish ends the open turn of a worker.
func (workers *scriptedWorkers) finish(sessionID domain.SessionID) {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	workers.ended[workers.open[sessionID]] = true
	workers.open[sessionID] = ""
	workers.events = append(workers.events, "end "+string(sessionID))
}

func (workers *scriptedWorkers) hasBegun(sessionID domain.SessionID) bool {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	for _, event := range workers.events {
		if event == "begin "+string(sessionID) {
			return true
		}
	}
	return false
}

func (workers *scriptedWorkers) rulesOf(sessionID domain.SessionID) string {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	return workers.rules[sessionID]
}

func (workers *scriptedWorkers) environmentsOf(sessionID domain.SessionID) []map[string]string {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	return append([]map[string]string{}, workers.environments[sessionID]...)
}

func (workers *scriptedWorkers) allEvents() string {
	workers.mutex.Lock()
	defer workers.mutex.Unlock()
	return strings.Join(workers.events, ", ")
}

// shopFixture is one small project of the user with the daemon's own services around it. Only the AI, the terminal, and the
// screen are missing.
type shopFixture struct {
	store    *sqlite.Store
	service  *sessionsvc.Service
	sessions sessionLifecycle
	workers  *scriptedWorkers
	runtime  *selectableRuntime
	folder   string
	dataDir  string
	storeDir string
	stop     context.CancelFunc
}

// newShopFixture makes a project on the work branch "work", with one committed file, a changed one, a new one, and an ignored
// one that the user left there. "work" is also the default branch of the project.
func newShopFixture(test *testing.T) *shopFixture {
	test.Helper()
	programs := test.TempDir()
	for _, program := range []string{"codex", "claude", "agy"} {
		writeFakeExecutable(test, filepath.Join(programs, program))
		writeFakeExecutable(test, filepath.Join(programs, program+".cmd"))
	}
	home := test.TempDir()
	test.Setenv("PATH", programs+string(os.PathListSeparator)+os.Getenv("PATH"))
	test.Setenv("HOME", home)
	test.Setenv("USERPROFILE", home)
	test.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))

	folder := newShopFolder(test)
	fixture := &shopFixture{folder: folder, dataDir: test.TempDir(), storeDir: test.TempDir(), workers: newScriptedWorkers()}
	fixture.start(test)
	saveError := fixture.store.UpsertProject(context.Background(), domain.ProjectRecord{
		ID: string(shopProjectID), Path: folder, RegisteredAt: time.Now().UTC(),
		Config: domain.ProjectConfig{
			DefaultBranch: "work",
			Worker:        domain.RoleOverride{Harness: domain.HarnessCodex},
			Orchestrator:  domain.RoleOverride{Harness: domain.HarnessCodex},
			// Setup and clean-up are meant for copies. In the project folder both would show up as a file.
			PostCreate: []string{"echo setup> setup-was-here.txt"},
			PreRemove:  []string{"echo removal> removal-was-here.txt"},
		},
	})
	if saveError != nil {
		test.Fatal(saveError)
	}
	return fixture
}

func newShopFolder(test *testing.T) string {
	test.Helper()
	folder := filepath.Join(test.TempDir(), "Shop")
	if createError := os.MkdirAll(folder, 0o755); createError != nil {
		test.Fatal(createError)
	}
	shopGit(test, folder, "init", "--initial-branch=work")
	shopGit(test, folder, "config", "user.name", "Shop")
	shopGit(test, folder, "config", "user.email", "shop@example.com")
	shopGit(test, folder, "config", "core.autocrlf", "false")
	writeShopFile(test, folder, "index.js", "first version\n")
	writeShopFile(test, folder, ".gitignore", "ignored.txt\n")
	shopGit(test, folder, "add", "-A")
	shopGit(test, folder, "commit", "-m", "first version")
	writeShopFile(test, folder, "index.js", "changed by the user\n")
	writeShopFile(test, folder, "older-idea.js", "new file of the user\n")
	writeShopFile(test, folder, "ignored.txt", "ignored file of the user\n")
	return folder
}

func shopGit(test *testing.T, folder string, arguments ...string) string {
	test.Helper()
	return strings.TrimSpace(runGitMergeTest(test, folder, arguments...))
}

func writeShopFile(test *testing.T, folder, name, content string) {
	test.Helper()
	if writeError := os.WriteFile(filepath.Join(folder, name), []byte(content), 0o644); writeError != nil {
		test.Fatal(writeError)
	}
}

// start builds the daemon's services over the stored data, the way the daemon does when it starts.
func (fixture *shopFixture) start(test *testing.T) {
	test.Helper()
	openStore := sqlitetest.Open
	if _, statError := os.Stat(filepath.Join(fixture.storeDir, "ao.db")); statError == nil {
		openStore = sqlite.Open // the data of the last start is there
	}
	store, openError := openStore(fixture.storeDir)
	if openError != nil {
		test.Fatal(openError)
	}
	backgroundContext, stop := context.WithCancel(context.Background())
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	lifecycleManager := lifecycle.New(store, nil)
	agents, agentsError := buildAgentResolver(string(domain.HarnessCodex), logger)
	if agentsError != nil {
		test.Fatal(agentsError)
	}
	fixture.runtime = &selectableRuntime{}
	service, _, sessions, startError := startSession(backgroundContext, config.Config{DataDir: fixture.dataDir, Agent: string(domain.HarnessCodex)},
		fixture.runtime, store, lifecycleManager, nil, newSessionMessenger(store, fixture.runtime, logger), telemetryadapter.NoopSink{}, nil,
		agents, nil, nil, nil, browsersvc.NewAuthority(), fixture.workers, nil, nil, nil, nil, nil, nil, logger)
	if startError != nil {
		test.Fatal(startError)
	}
	connectShopFolder(test, sessions, service, store, logger)
	fixture.store, fixture.service, fixture.sessions = store, service, sessions
	stopped := sync.OnceFunc(func() {
		stop()
		waitContext, cancel := context.WithTimeout(context.Background(), shopWait)
		defer cancel()
		_ = sessions.WaitBackgroundWorkers(waitContext)
		_ = store.Close()
	})
	fixture.stop = stopped
	test.Cleanup(stopped)
}

// restart ends the daemon without a word to its workers and starts the next one on the same data. The data moves to another
// folder on the way, because the locks of the dead daemon would live on in this test process under the old name.
func (fixture *shopFixture) restart(test *testing.T) {
	test.Helper()
	fixture.stop()
	movedTo := filepath.Join(test.TempDir(), "data")
	if moveError := os.Rename(fixture.storeDir, movedTo); moveError != nil {
		test.Fatal(moveError)
	}
	fixture.storeDir = movedTo
	fixture.start(test)
	folderSessions, keepsFolderTurns := fixture.sessions.(interface {
		ResumeFolderTurns(requestContext context.Context) error
		ResumeFolderWaits(requestContext context.Context) error
	})
	if !keepsFolderTurns {
		test.Fatal("the session manager forgets who has the folder")
	}
	startUp := []func(requestContext context.Context) error{
		fixture.sessions.ReconcileStartupSafety, folderSessions.ResumeFolderTurns, folderSessions.ResumeFolderWaits,
	}
	for _, step := range startUp {
		if stepError := step(context.Background()); stepError != nil {
			test.Fatal(stepError)
		}
	}
}

// file files a task on the board with the given changes to an ordinary chat task for Codex.
func (fixture *shopFixture) file(test *testing.T, name string, change func(config *ports.SpawnConfig)) (domain.SessionRecord, error) {
	test.Helper()
	config := ports.SpawnConfig{
		ProjectID: shopProjectID, Kind: domain.KindWorker, Harness: domain.HarnessCodex, Prompt: "do " + name, DisplayName: name,
		RequestedMode: domain.SessionModeChat, Async: true,
	}
	if change != nil {
		change(&config)
	}
	session, _, _, spawnError := fixture.service.Spawn(context.Background(), config)
	return session.SessionRecord, spawnError
}

func (fixture *shopFixture) mustFile(test *testing.T, name string, change func(config *ports.SpawnConfig)) domain.SessionRecord {
	test.Helper()
	session, spawnError := fixture.file(test, name, change)
	if spawnError != nil {
		test.Fatalf("file %s: %v", name, spawnError)
	}
	return session
}

func (fixture *shopFixture) stored(test *testing.T, sessionID domain.SessionID) domain.SessionRecord {
	test.Helper()
	session, found, readError := fixture.store.GetSession(context.Background(), sessionID)
	if readError != nil || !found {
		test.Fatalf("read session %s: found=%v, %v", sessionID, found, readError)
	}
	return session
}

// waitUntil fails the test when the condition does not come true.
func waitUntil(test *testing.T, what string, condition func() bool) {
	test.Helper()
	deadline := time.Now().Add(shopWait)
	for !condition() {
		if time.Now().After(deadline) {
			test.Fatalf("still not so: %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// waitUntilBegun returns when the worker of the task has begun its first turn.
func (fixture *shopFixture) waitUntilBegun(test *testing.T, sessionID domain.SessionID) {
	test.Helper()
	deadline := time.Now().Add(shopWait)
	for !fixture.workers.hasBegun(sessionID) {
		if time.Now().After(deadline) {
			session := fixture.stored(test, sessionID)
			test.Fatalf("%s never began; state %q, error %q, steps %+v", sessionID, session.ProvisionState, session.ProvisionError, session.ProvisionSteps)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// worktreesOf lists the folders that Git knows as copies of the project, the project folder included.
func worktreesOf(test *testing.T, folder string) []string {
	test.Helper()
	var folders []string
	for _, line := range strings.Split(shopGit(test, folder, "worktree", "list", "--porcelain"), "\n") {
		if path, isFolder := strings.CutPrefix(line, "worktree "); isFolder {
			folders = append(folders, path)
		}
	}
	return folders
}

// gitState is everything that no task and no run may change in the project of the user.
func gitState(test *testing.T, folder string) string {
	test.Helper()
	return strings.Join([]string{
		"HEAD " + shopGit(test, folder, "rev-parse", "HEAD"),
		"branch " + shopGit(test, folder, "rev-parse", "--abbrev-ref", "HEAD"),
		"branches " + shopGit(test, folder, "for-each-ref", "--format=%(refname) %(objectname)"),
		"staging area " + shopGit(test, folder, "ls-files", "--stage"),
	}, "\n")
}

// filesIn reads every file of the folder outside ".git".
func filesIn(test *testing.T, folder string) map[string]string {
	test.Helper()
	files := map[string]string{}
	walkError := filepath.WalkDir(folder, func(path string, entry os.DirEntry, entryError error) error {
		if entryError != nil {
			return entryError
		}
		if entry.IsDir() {
			if entry.Name() == ".git" {
				return filepath.SkipDir
			}
			return nil
		}
		content, readError := os.ReadFile(path)
		if readError != nil && !errors.Is(readError, os.ErrNotExist) {
			return readError
		}
		name, nameError := filepath.Rel(folder, path)
		files[filepath.ToSlash(name)] = string(content)
		return nameError
	})
	if walkError != nil {
		test.Fatal(walkError)
	}
	return files
}

func namesOf(files map[string]string) string {
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	return strings.Join(names, " ")
}
