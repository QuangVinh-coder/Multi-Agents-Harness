package daemon

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/launchcheck"
	chatdriverregistry "github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/registry"
	telemetryadapter "github.com/aoagents/agent-orchestrator/backend/internal/adapters/telemetry"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/lifecycle"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	browsersvc "github.com/aoagents/agent-orchestrator/backend/internal/service/browser"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

// settingsFiles are the files in the workplace that make an agent ask before each write. Codex has none: its launch arguments
// close the other folders, and they are read from the environment.
var settingsFiles = map[domain.AgentHarness]string{
	domain.HarnessClaudeCode: filepath.Join(".claude", "settings.local.json"),
	domain.HarnessAgy:        filepath.Join(".agents", "hooks.json"),
}

// vendorStart is what was there at the moment when the program of a vendor was started.
type vendorStart struct {
	vendor domain.AgentHarness
	// entry is the function of the driver that was asked for the process.
	entry string
	// hasSettings says that the settings file of this vendor lay in the workplace.
	hasSettings bool
	// folder is the workplace that the environment names, or nothing.
	folder string
}

// vendorStage holds the stand-ins for the programs of the vendors, and what a test wants from them.
type vendorStage struct {
	mutex  sync.Mutex
	starts []vendorStart
	// readers are the starts of read-only agents: reviewers, and short background tasks such as finding a title.
	readers []vendorStart
	// broken vendors do not start: the program itself fails, after the check.
	broken map[domain.AgentHarness]bool
	// copiesTurns is true for vendors that can copy a conversation up to any turn, like Codex.
	copiesTurns bool
	// joinsRunning makes the next Resume join a process that is still running, as after a restart of the app.
	joinsRunning  bool
	number        int
	conversations []*standInConversation
}

func (stage *vendorStage) begin() {
	stage.mutex.Lock()
	defer stage.mutex.Unlock()
	stage.starts = nil
}

func (stage *vendorStage) all() []vendorStart {
	stage.mutex.Lock()
	defer stage.mutex.Unlock()
	return append([]vendorStart{}, stage.starts...)
}

func (stage *vendorStage) readersOf(vendor domain.AgentHarness) []vendorStart {
	stage.mutex.Lock()
	defer stage.mutex.Unlock()
	var ofVendor []vendorStart
	for _, reader := range stage.readers {
		if reader.vendor == vendor {
			ofVendor = append(ofVendor, reader)
		}
	}
	return ofVendor
}

func (stage *vendorStage) setBroken(vendor domain.AgentHarness, isBroken bool) {
	stage.mutex.Lock()
	defer stage.mutex.Unlock()
	stage.broken[vendor] = isBroken
}

// closeLast ends the program that was started last, as a crash does.
func (stage *vendorStage) closeLast(test *testing.T) {
	test.Helper()
	stage.mutex.Lock()
	defer stage.mutex.Unlock()
	if closeError := stage.conversations[len(stage.conversations)-1].Close(); closeError != nil {
		test.Fatal(closeError)
	}
}

// standInDriver is a chat driver as the app ships it, with a stand-in for the program of its vendor.
type standInDriver struct {
	launchcheck.Gate
	vendor domain.AgentHarness
	stage  *vendorStage
}

var _ ports.ChatIsolatedForker = (*standInDriver)(nil)

func (driver *standInDriver) Harness() domain.AgentHarness { return driver.vendor }
func (driver *standInDriver) SupportsReadOnly() bool       { return true }

func (driver *standInDriver) capabilities() ports.ChatCapabilities {
	return ports.ChatCapabilities{
		ports.ChatCapabilityStreaming: true, ports.ChatCapabilityApprovals: true, ports.ChatCapabilityInterrupt: true,
		ports.ChatCapabilityResume: true, ports.ChatCapabilityHistory: true, ports.ChatCapabilityFork: driver.stage.copiesTurns,
	}
}

func (driver *standInDriver) Probe(context.Context) (ports.ChatCapabilities, error) {
	return driver.capabilities(), nil
}

// open starts the program: first the check, then the process, exactly as the drivers of the vendors do it.
func (driver *standInDriver) open(
	requestContext context.Context, entry string, launch ports.ChatLaunch, prepare func(context.Context) (map[string]string, error), conversationID string,
) (ports.ChatConversation, error) {
	launch.Harness = driver.vendor
	environment, launchError := driver.EnvironmentFor(requestContext, launch, prepare)
	if launchError != nil {
		return nil, fmt.Errorf("%w: %w", ports.ErrChatDriverUnavailable, launchError)
	}
	driver.stage.mutex.Lock()
	defer driver.stage.mutex.Unlock()
	_, statError := os.Stat(filepath.Join(launch.WorkspacePath, settingsFiles[driver.vendor]))
	folders, _, _ := writefolders.FromEnvironment(environment[writefolders.EnvironmentVariable])
	start := vendorStart{vendor: driver.vendor, entry: entry, hasSettings: statError == nil, folder: folders.Folder}
	if launch.ReadOnly {
		driver.stage.readers = append(driver.stage.readers, start)
	} else {
		driver.stage.starts = append(driver.stage.starts, start)
	}
	if driver.stage.broken[driver.vendor] {
		return nil, fmt.Errorf("%w: the program of %s is broken", ports.ErrChatDriverUnavailable, driver.vendor)
	}
	return driver.conversation(conversationID), nil
}

func (driver *standInDriver) conversation(conversationID string) *standInConversation {
	driver.stage.number++
	if conversationID == "" {
		conversationID = fmt.Sprintf("%s-conversation-%d", driver.vendor, driver.stage.number)
	}
	conversation := &standInConversation{
		driver: driver, id: conversationID, prefix: fmt.Sprintf("%s-%d", conversationID, driver.stage.number), events: make(chan ports.ChatEvent, 64),
	}
	driver.stage.conversations = append(driver.stage.conversations, conversation)
	return conversation
}

func (driver *standInDriver) Start(requestContext context.Context, start ports.ChatStartConfig) (ports.ChatConversation, error) {
	return driver.open(requestContext, "Start", startedLaunch(start), start.PrepareEnv, "")
}

func (driver *standInDriver) Resume(requestContext context.Context, resume ports.ChatResumeConfig) (ports.ChatConversation, error) {
	driver.stage.mutex.Lock()
	if driver.stage.joinsRunning {
		defer driver.stage.mutex.Unlock()
		driver.stage.joinsRunning = false
		conversation := driver.conversation(resume.ProviderConversationID)
		conversation.isJoined = true
		return conversation, nil
	}
	driver.stage.mutex.Unlock()
	return driver.open(requestContext, "Resume", ports.ChatLaunch{
		SessionID: ports.SkillsOf(resume.SessionID, resume.SkillSessionID), WorkspacePath: resume.WorkspacePath,
		Environment: resume.Env, ReadOnly: resume.ReadOnly,
	}, resume.PrepareEnv, resume.ProviderConversationID)
}

func (driver *standInDriver) ForkIntoHost(requestContext context.Context, _, _ string, start ports.ChatStartConfig) (ports.ChatConversation, error) {
	conversation, startError := driver.open(requestContext, "ForkIntoHost", startedLaunch(start), start.PrepareEnv, "")
	if startError == nil && start.RecordFork != nil {
		startError = start.RecordFork(requestContext, conversation.ProviderConversationID())
	}
	return conversation, startError
}

func startedLaunch(start ports.ChatStartConfig) ports.ChatLaunch {
	return ports.ChatLaunch{
		SessionID: ports.SkillsOf(start.SessionID, start.SkillSessionID), WorkspacePath: start.WorkspacePath,
		Environment: start.Env, ReadOnly: start.ReadOnly,
	}
}

// standInConversation answers every message at once with "done".
type standInConversation struct {
	driver     *standInDriver
	id, prefix string
	isJoined   bool
	mutex      sync.Mutex
	events     chan ports.ChatEvent
	isClosed   bool
	turns      int
}

func (conversation *standInConversation) ProviderConversationID() string { return conversation.id }
func (conversation *standInConversation) Capabilities() ports.ChatCapabilities {
	return conversation.driver.capabilities()
}
func (conversation *standInConversation) ReconnectedLive() bool { return conversation.isJoined }

func (conversation *standInConversation) SendTurn(context.Context, ports.ChatUserMessage) (ports.ChatTurnRef, error) {
	conversation.mutex.Lock()
	defer conversation.mutex.Unlock()
	if conversation.isClosed {
		return ports.ChatTurnRef{}, fmt.Errorf("%w: the program has ended", ports.ErrChatDriverUnavailable)
	}
	conversation.turns++
	turnID := fmt.Sprintf("%s-turn-%d", conversation.prefix, conversation.turns)
	for _, event := range []ports.ChatEvent{
		{Kind: ports.ChatEventTurnStarted, ProviderTurnID: turnID},
		{Kind: ports.ChatEventMessageCompleted, ProviderTurnID: turnID, ProviderItemID: turnID + "-answer", Text: "done"},
		{Kind: ports.ChatEventTurnCompleted, ProviderTurnID: turnID, TurnState: domain.TurnStateCompleted},
	} {
		conversation.events <- event
	}
	return ports.ChatTurnRef{ProviderTurnID: turnID}, nil
}

func (*standInConversation) Interrupt(context.Context, string) error { return nil }
func (*standInConversation) ResolveRequest(context.Context, string, ports.ChatDecision) error {
	return nil
}
func (conversation *standInConversation) ReadHistory(context.Context) ([]ports.ChatEvent, error) {
	return nil, nil
}
func (conversation *standInConversation) Events() <-chan ports.ChatEvent { return conversation.events }
func (conversation *standInConversation) Close() error {
	conversation.mutex.Lock()
	defer conversation.mutex.Unlock()
	if !conversation.isClosed {
		conversation.isClosed = true
		close(conversation.events)
	}
	return nil
}

// Fork copies the conversation inside the program that is running, so no process starts.
func (conversation *standInConversation) Fork(context.Context, *string) (string, error) {
	return conversation.id + "-copy-" + uuid.NewString()[:8], nil
}

// chatShop is the project of shopFixture with the daemon's real session manager, chat service, and agents. Only the programs
// of the vendors are missing.
type chatShop struct {
	*shopFixture
	chat     *chatsvc.Service
	stage    *vendorStage
	launcher chatLauncher
	logger   *slog.Logger
}

func newChatShop(test *testing.T, copiesTurns bool) *chatShop {
	test.Helper()
	shop := &chatShop{shopFixture: newShopFixture(test), stage: &vendorStage{broken: map[domain.AgentHarness]bool{}, copiesTurns: copiesTurns}, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	shop.stop() // The services of the plain fixture. The same project gets real ones below.
	shop.storeDir = test.TempDir()
	store, openError := sqlitetest.Open(shop.storeDir)
	if openError != nil {
		test.Fatal(openError)
	}
	saveError := store.UpsertProject(context.Background(), domain.ProjectRecord{
		ID: string(shopProjectID), Path: shop.folder, RegisteredAt: time.Now().UTC(), Config: domain.ProjectConfig{DefaultBranch: "work"},
	})
	if saveError != nil {
		test.Fatal(saveError)
	}
	var drivers []ports.ChatDriver
	for _, vendor := range []domain.AgentHarness{domain.HarnessClaudeCode, domain.HarnessAgy, domain.HarnessCodex} {
		drivers = append(drivers, &standInDriver{vendor: vendor, stage: shop.stage})
	}
	registry := chatdriverregistry.New(drivers...)
	lifecycleManager := lifecycle.New(store, nil)
	shop.chat = chatsvc.New(chatsvc.Options{
		Store: store, Sessions: store, Reader: chatRows(store), Drivers: registry, Activity: lifecycleManager, Log: shop.logger,
		NewID: uuid.NewString, AppRunID: "launch-1", DataDir: shop.dataDir,
	})
	if initializeError := shop.chat.InitializeSideChats(context.Background()); initializeError != nil {
		test.Fatal(initializeError)
	}
	hostsAreKnown := make(chan struct{})
	close(hostsAreKnown)
	shop.launcher = chatLauncher{svc: shop.chat, turns: store, persistentHostReconcileDone: hostsAreKnown}
	backgroundContext, stop := context.WithCancel(context.Background())
	agents, agentsError := buildAgentResolver(string(domain.HarnessCodex), shop.logger)
	if agentsError != nil {
		test.Fatal(agentsError)
	}
	service, _, sessions, startError := startSession(backgroundContext, config.Config{DataDir: shop.dataDir, Agent: string(domain.HarnessCodex)},
		shop.runtime, store, lifecycleManager, nil, newSessionMessenger(store, shop.runtime, shop.logger), telemetryadapter.NoopSink{}, nil,
		agents, nil, nil, nil, browsersvc.NewAuthority(), shop.launcher, nil, nil, nil, nil, nil, nil, shop.logger)
	if startError != nil {
		test.Fatal(startError)
	}
	if connectError := connectLaunchCheck(registry, sessions); connectError != nil {
		test.Fatal(connectError)
	}
	folderSessions, keepsFolderTurns := sessions.(projectFolderSessions)
	if !keepsFolderTurns {
		test.Fatal("the session manager cannot keep a task inside the lock of its folder")
	}
	wireProjectFolder(folderSessions, service, shop.chat, store, shop.logger)
	connectChatStarts(test, shop.chat, sessions)
	shop.store, shop.service, shop.sessions = store, service, sessions
	test.Cleanup(func() {
		stop()
		waitContext, cancel := context.WithTimeout(context.Background(), shopWait)
		defer cancel()
		shop.chat.StopAll(waitContext)
		_ = sessions.WaitBackgroundWorkers(waitContext)
		_ = store.Close()
	})
	return shop
}

// startWorker files a chat task for a vendor and waits until its first turn is over.
func (shop *chatShop) startWorker(test *testing.T, vendor domain.AgentHarness) domain.SessionRecord {
	test.Helper()
	session, spawnError := shop.file(test, "price list", func(spawn *ports.SpawnConfig) { spawn.Async, spawn.Harness = false, vendor })
	if spawnError != nil {
		test.Fatalf("start a worker of %s: %v", vendor, spawnError)
	}
	shop.waitUntilQuiet(test, session.ID)
	return session
}

// waitUntilQuiet returns when the agent has answered everything.
func (shop *chatShop) waitUntilQuiet(test *testing.T, sessionID domain.SessionID) {
	test.Helper()
	waitUntil(test, "the agent has answered", func() bool {
		openTurn, readError := shop.launcher.OpenChatTurn(context.Background(), sessionID)
		if readError != nil {
			test.Fatal(readError)
		}
		snapshot, readError := shop.chat.Snapshot(context.Background(), sessionID)
		return readError == nil && openTurn == "" && len(snapshot.Turns) > 0 && snapshot.Turns[len(snapshot.Turns)-1].State.Terminal()
	})
}

// removeSettings takes the settings files of all vendors out of the workplace, as an undo or the user may do.
func (shop *chatShop) removeSettings(test *testing.T) {
	test.Helper()
	for _, folder := range []string{".claude", ".agents"} {
		if removeError := os.RemoveAll(filepath.Join(shop.folder, folder)); removeError != nil {
			test.Fatal(removeError)
		}
	}
}
