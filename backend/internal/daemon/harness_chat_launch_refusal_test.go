package daemon

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// blockSettings puts a file where a vendor keeps its settings, so that they cannot be written.
func (shop *chatShop) blockSettings(test *testing.T, vendor domain.AgentHarness) string {
	test.Helper()
	shop.removeSettings(test)
	folder := filepath.Dir(settingsFiles[vendor])
	writeShopFile(test, shop.folder, folder, "in the way\n")
	return folder
}

func (shop *chatShop) wantNoStart(test *testing.T, what string) {
	test.Helper()
	if starts := shop.stage.all(); len(starts) != 0 {
		test.Errorf("%s: a program was started although nobody can check its writes: %+v", what, starts)
	}
}

func wantWords(test *testing.T, what string, reason error, words ...string) {
	test.Helper()
	if reason == nil {
		test.Fatalf("%s succeeded although nobody can check the writes", what)
	}
	for _, word := range words {
		if !strings.Contains(reason.Error(), word) {
			test.Errorf("%s: the reason is %q and does not say %q", what, reason, word)
		}
	}
}

func TestAWorkerDoesNotChangeToAVendorWhoseWritesCannotBeChecked(test *testing.T) {
	shop := newChatShop(test, false)
	worker := shop.startWorker(test, domain.HarnessClaudeCode)
	inTheWay := shop.blockSettings(test, domain.HarnessAgy)
	shop.stage.begin()

	wantWords(test, "the change to Antigravity", shop.changeVendor(worker.ID, domain.HarnessAgy), "write check", inTheWay)
	for _, start := range shop.stage.all() {
		if start.vendor == domain.HarnessAgy {
			test.Errorf("Antigravity was started although nobody can check its writes: %+v", start)
		}
	}
	shop.startsWithCheck(test, shop.stage.all(), domain.HarnessClaudeCode, "Resume")
	if stored := shop.stored(test, worker.ID); stored.Harness != domain.HarnessClaudeCode {
		test.Errorf("the worker is stored as one of %s", stored.Harness)
	}
	shop.say(test, worker.ID, "are you still there?")

	if removeError := os.Remove(filepath.Join(shop.folder, inTheWay)); removeError != nil {
		test.Fatal(removeError)
	}
	shop.stage.begin()
	shop.mustChangeVendor(test, worker.ID, domain.HarnessAgy)
	shop.startsWithCheck(test, shop.stage.all(), domain.HarnessAgy, "Start")
}

// Without the program that the agents ask, no process of a worker may start, whatever the reason for the start is.
func TestNoChatWorkerStartsWithoutTheProgramThatChecksItsWrites(test *testing.T) {
	for name, act := range map[string]func(shop *chatShop, worker domain.SessionRecord, turnID string) error{
		"a changed vendor": func(shop *chatShop, worker domain.SessionRecord, _ string) error {
			return shop.changeVendor(worker.ID, domain.HarnessAgy)
		},
		"an edited message": func(shop *chatShop, worker domain.SessionRecord, turnID string) error {
			_, editError := shop.chat.EditMessage(context.Background(), worker.ID, turnID, ports.ChatUserMessage{Text: "another way", Origin: domain.MessageOriginHuman})
			return editError
		},
		"an agent that comes back": func(shop *chatShop, worker domain.SessionRecord, _ string) error {
			if stopError := shop.chat.StopChat(context.Background(), worker.ID); stopError != nil {
				return stopError
			}
			return shop.sessions.(chatStarter).WakeHibernatedChat(context.Background(), worker.ID)
		},
	} {
		test.Run(name, func(test *testing.T) {
			program := prepareProgram(test)
			shop := newChatShop(test, false)
			worker := shop.startWorker(test, domain.HarnessClaudeCode)
			turnID := shop.turnsOf(test, worker.ID)[0].ID
			program.takeAway(test)
			shop.stage.begin()
			reason := act(shop, worker, turnID)
			wantWords(test, name, reason, "could not check where it writes", program.path)
			if !errors.Is(reason, ports.ErrChatDriverUnavailable) {
				test.Errorf("%s: the screen shows the user another text than %v", name, reason)
			}
			shop.wantNoStart(test, name)

			program.bringBack(test)
			if wakeError := shop.sessions.(chatStarter).WakeHibernatedChat(context.Background(), worker.ID); wakeError != nil {
				test.Fatalf("the worker does not come back when its check works again: %v", wakeError)
			}
			shop.startsWithCheck(test, shop.stage.all(), domain.HarnessClaudeCode, "Resume")
		})
	}
	test.Run("a side chat", func(test *testing.T) {
		program := prepareProgram(test)
		shop := newChatShop(test, false)
		worker := shop.startWorker(test, domain.HarnessClaudeCode)
		sideID := shop.openSideChat(test, worker.ID, "ready")
		shop.waitForSideAnswer(test, worker.ID, sideID)
		shop.stage.closeLast(test)
		shop.waitForSideChat(test, worker.ID, sideID, "failed")
		program.takeAway(test)
		shop.stage.begin()
		shop.reconnectSideChat(test, worker.ID, sideID, "failed")
		shop.wantNoStart(test, "a side chat that is restored")
		program.wantReason(test, shop.sideChat(test, worker.ID, sideID).ErrorMessage)
	})
}

// The CTO gives a task that failed again and again to another vendor. That worker is checked like every other one.
func TestTheCTOsNextVendorIsChecked(test *testing.T) {
	shop := newChatShop(test, false)
	worker := shop.startWorker(test, domain.HarnessAgy)
	shop.removeSettings(test)
	shop.stage.begin()
	next := buildHarnessAutoFixFreshSessionFn(shop.dataDir, shop.store, shop.service, shop.chat, nil, shop.logger)
	handOverError := next(context.Background(), harnessloop.FreshSessionFixRequest{
		SessionID: worker.ID, ProjectID: shopProjectID, WorktreePath: shop.folder, AllowedScope: "index.js", Attempt: 3,
		CurrentProvider: string(domain.HarnessAgy), CurrentModel: "gemini-4-carbon-high", HasFallbackSwitch: true,
		SelectedFallback: sqlitestore.HarnessRoleEndpoint{Provider: string(domain.HarnessClaudeCode), Model: "claude-opus-5-6"},
		CTODirective:     "read the price from the list",
	})
	if handOverError != nil {
		test.Fatal(handOverError)
	}
	shop.startsWithCheck(test, shop.stage.all(), domain.HarnessClaudeCode, "Start")
	if stored := shop.stored(test, worker.ID); stored.Harness != domain.HarnessClaudeCode {
		test.Errorf("the task stayed with %s", stored.Harness)
	}
}

// Joining an agent that still runs starts nothing, so it needs no check and must not fail for want of one.
func TestARunningWorkerIsJoinedWithoutTheCheck(test *testing.T) {
	program := prepareProgram(test)
	shop := newChatShop(test, false)
	worker := shop.startWorker(test, domain.HarnessClaudeCode)
	if stopError := shop.chat.StopChat(context.Background(), worker.ID); stopError != nil {
		test.Fatal(stopError)
	}
	program.takeAway(test)
	shop.stage.begin()
	shop.stage.joinsRunning = true
	if wakeError := shop.sessions.(chatStarter).WakeHibernatedChat(context.Background(), worker.ID); wakeError != nil {
		test.Fatalf("the running agent is lost: %v", wakeError)
	}
	shop.wantNoStart(test, "joining")
	shop.say(test, worker.ID, "are you still there?")
}

// A reviewer reads in the workplace of a worker and cannot write there. It gets nothing of a worker and does not wait for the
// program that only the agents of workers ask.
func TestAReviewerGetsNoCheckOfAWorker(test *testing.T) {
	program := prepareProgram(test)
	shop := newChatShop(test, false)
	worker := shop.startWorker(test, domain.HarnessCodex)
	const reviewID = "review-of-the-price-list"
	saveError := shop.store.UpsertReview(context.Background(), domain.Review{
		ID: reviewID, SessionID: worker.ID, ProjectID: shopProjectID, Harness: domain.ReviewerHarness("claude-code"),
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	})
	if saveError != nil {
		test.Fatal(saveError)
	}
	program.takeAway(test)
	_, startError := shop.launcher.StartReviewChat(context.Background(), reviewcore.ReviewerChatStart{
		ReviewID: reviewID, WorkerID: worker.ID, ProjectID: shopProjectID, Harness: domain.HarnessClaudeCode,
		DataDir: shop.dataDir, WorkspacePath: shop.folder, ReadOnly: true, ReviewerRole: reviewcore.ReviewerRoleSpecQA,
	})
	if startError != nil {
		test.Fatal(startError)
	}
	// The title of the task was found by a read-only Codex, so the only reader of Claude Code is the reviewer.
	readers := shop.stage.readersOf(domain.HarnessClaudeCode)
	if len(readers) != 1 || readers[0].folder != "" || readers[0].hasSettings {
		test.Errorf("the reviewer was started as %+v, want one start without folders and settings of a worker", readers)
	}
}

// The Orchestrator may write everywhere and is not asked. Its later starts must not leave the settings of a worker behind.
func TestTheOrchestratorGetsNoCheckOfAWorker(test *testing.T) {
	program := prepareProgram(test)
	shop := newChatShop(test, false)
	orchestrator, startError := shop.file(test, "lead", func(spawn *ports.SpawnConfig) {
		spawn.Async, spawn.Kind, spawn.Harness = false, domain.KindOrchestrator, domain.HarnessClaudeCode
	})
	if startError != nil {
		test.Fatal(startError)
	}
	shop.waitUntilQuiet(test, orchestrator.ID)
	workplace := shop.stored(test, orchestrator.ID).Metadata.WorkspacePath
	for _, folder := range []string{".claude", ".agents"} {
		if removeError := os.RemoveAll(filepath.Join(workplace, folder)); removeError != nil {
			test.Fatal(removeError)
		}
	}
	program.takeAway(test)
	shop.stage.begin()
	shop.edit(test, orchestrator.ID, shop.turnsOf(test, orchestrator.ID)[0].ID)
	starts := shop.stage.all()
	if len(starts) != 1 || starts[0].folder != "" || starts[0].hasSettings {
		test.Errorf("the Orchestrator was started as %+v, want one start without folders and settings of a worker", starts)
	}
}
