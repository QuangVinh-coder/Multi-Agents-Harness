package daemon

import (
	"context"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
)

func (shop *chatShop) sideChat(test *testing.T, sessionID domain.SessionID, sideID string) domain.SideConversation {
	test.Helper()
	sides, readError := shop.chat.ListIndependentSideChats(context.Background(), sessionID)
	if readError != nil {
		test.Fatal(readError)
	}
	for _, side := range sides {
		if side.ID == sideID {
			return side
		}
	}
	test.Fatalf("side chat %s is gone", sideID)
	return domain.SideConversation{}
}

func (shop *chatShop) waitForSideChat(test *testing.T, sessionID domain.SessionID, sideID, state string) {
	test.Helper()
	waitUntil(test, "the side chat is "+state, func() bool { return shop.sideChat(test, sessionID, sideID).State == state })
}

// openSideChat asks a question beside the chat of a worker. The side chat runs in a process of its own.
func (shop *chatShop) openSideChat(test *testing.T, sessionID domain.SessionID, state string) string {
	test.Helper()
	side, createError := shop.chat.CreateIndependentSideChat(context.Background(), sessionID, chatsvc.SideCreateRequest{IdempotencyKey: "side"})
	if createError != nil {
		test.Fatal(createError)
	}
	_, sendError := shop.chat.SendSideQuestion(context.Background(), sessionID, side.ID, ports.ChatUserMessage{Text: "why this price?", ClientMessageID: "question-1"})
	if sendError != nil {
		test.Fatal(sendError)
	}
	shop.waitForSideChat(test, sessionID, side.ID, state)
	return side.ID
}

// waitForSideAnswer returns when the side chat has answered its question. A side chat whose program ends in the middle of the
// first question is never reopened.
func (shop *chatShop) waitForSideAnswer(test *testing.T, sessionID domain.SessionID, sideID string) {
	test.Helper()
	waitUntil(test, "the side chat has answered", func() bool {
		snapshot, readError := shop.chat.SideSnapshot(context.Background(), sessionID, sideID, time.Time{}, 10)
		return readError == nil && len(snapshot.Turns) == 1 && snapshot.Turns[0].State == "completed"
	})
}

func (shop *chatShop) reconnectSideChat(test *testing.T, sessionID domain.SessionID, sideID, state string) {
	test.Helper()
	if retryError := shop.chat.RetrySideConnection(context.Background(), sessionID, sideID); retryError != nil {
		test.Fatal(retryError)
	}
	shop.waitForSideChat(test, sessionID, sideID, state)
}

// A side chat of a worker and the copy of its conversation run in processes of their own. They may write no more than the worker.
func TestEveryProcessBesideAChatWorkerIsChecked(test *testing.T) {
	for name, example := range map[string]struct {
		copiesTurns bool
		entry       string
	}{
		"of a vendor that copies a conversation": {true, "ForkIntoHost"},
		"of a vendor that cannot copy":           {false, "Start"},
	} {
		test.Run("a side chat "+name, func(test *testing.T) {
			for _, vendor := range []domain.AgentHarness{domain.HarnessClaudeCode, domain.HarnessAgy} {
				shop := newChatShop(test, example.copiesTurns)
				worker := shop.startWorker(test, vendor)
				shop.removeSettings(test)
				shop.stage.begin()
				sideID := shop.openSideChat(test, worker.ID, "ready")
				shop.startsWithCheck(test, shop.stage.all(), vendor, example.entry)

				shop.waitForSideAnswer(test, worker.ID, sideID)
				shop.stage.closeLast(test)
				shop.waitForSideChat(test, worker.ID, sideID, "failed")
				shop.removeSettings(test)
				shop.stage.begin()
				shop.reconnectSideChat(test, worker.ID, sideID, "ready")
				shop.startsWithCheck(test, shop.stage.all(), vendor, "Resume")
			}
		})
	}
	test.Run("a side chat that did not open at first", func(test *testing.T) {
		shop := newChatShop(test, false)
		worker := shop.startWorker(test, domain.HarnessClaudeCode)
		shop.stage.setBroken(domain.HarnessClaudeCode, true)
		sideID := shop.openSideChat(test, worker.ID, "failed")
		shop.stage.setBroken(domain.HarnessClaudeCode, false)
		shop.removeSettings(test)
		shop.stage.begin()
		shop.reconnectSideChat(test, worker.ID, sideID, "ready")
		shop.startsWithCheck(test, shop.stage.all(), domain.HarnessClaudeCode, "Start")
	})
	test.Run("a second task that begins with a copy of the conversation", func(test *testing.T) {
		shop := newChatShop(test, true)
		worker := shop.startWorker(test, domain.HarnessAgy)
		source, sourceError := shop.chat.SessionForkSource(context.Background(), shop.stored(test, worker.ID), "")
		if sourceError != nil || source.PrepareChat == nil {
			test.Fatalf("the conversation cannot be copied: %+v, %v", source, sourceError)
		}
		shop.removeSettings(test)
		shop.stage.begin()
		second, spawnError := shop.file(test, "second price list", func(spawn *ports.SpawnConfig) {
			spawn.Async, spawn.Harness = false, domain.HarnessAgy
			spawn.Fork = &ports.SpawnFork{
				SourceSessionID: worker.ID, StartPoint: shopGit(test, shop.folder, "rev-parse", "HEAD"), PrepareChat: source.PrepareChat,
			}
		})
		if spawnError != nil {
			test.Fatal(spawnError)
		}
		starts := shop.stage.all()
		if len(starts) != 2 || starts[0].entry != "ForkIntoHost" {
			test.Fatalf("the starts are %+v, want one for the copy and one for the new task", starts)
		}
		shop.folder = shop.stored(test, second.ID).Metadata.WorkspacePath
		shop.startsWithCheck(test, starts, domain.HarnessAgy, "Resume")
	})
}
