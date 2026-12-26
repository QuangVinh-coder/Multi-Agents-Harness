package daemon

import (
	"context"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
)

func (shop *chatShop) changeVendor(sessionID domain.SessionID, target domain.AgentHarness) error {
	return shop.chat.SwitchProvider(context.Background(), sessionID, domain.ProviderSwitchRequest{
		TargetHarness: target, PermissionMode: domain.PermissionModeBypassPermissions, IdempotencyKey: "change to " + string(target),
	})
}

func (shop *chatShop) mustChangeVendor(test *testing.T, sessionID domain.SessionID, target domain.AgentHarness) {
	test.Helper()
	if changeError := shop.changeVendor(sessionID, target); changeError != nil {
		test.Fatalf("change the vendor to %s: %v", target, changeError)
	}
}

func (shop *chatShop) say(test *testing.T, sessionID domain.SessionID, text string) domain.ConversationTurn {
	test.Helper()
	turn, sendError := shop.chat.Send(context.Background(), sessionID, ports.ChatUserMessage{Text: text, ClientMessageID: text, Origin: domain.MessageOriginHuman})
	if sendError != nil {
		test.Fatal(sendError)
	}
	shop.waitUntilQuiet(test, sessionID)
	return turn
}

func (shop *chatShop) turnsOf(test *testing.T, sessionID domain.SessionID) []domain.ConversationTurn {
	test.Helper()
	snapshot, readError := shop.chat.Snapshot(context.Background(), sessionID)
	if readError != nil {
		test.Fatal(readError)
	}
	return snapshot.Turns
}

// edit replaces a message of the user, which starts the agent again without what came after it.
func (shop *chatShop) edit(test *testing.T, sessionID domain.SessionID, turnID string) chatsvc.EditMessageResult {
	test.Helper()
	result, editError := shop.chat.EditMessage(context.Background(), sessionID, turnID, ports.ChatUserMessage{Text: "do it another way", Origin: domain.MessageOriginHuman})
	if editError != nil {
		test.Fatal(editError)
	}
	shop.waitUntilQuiet(test, sessionID)
	return result
}

// startsWithCheck fails the test unless the last start was the named one and could write only in the workplace.
func (shop *chatShop) startsWithCheck(test *testing.T, starts []vendorStart, vendor domain.AgentHarness, entry string) {
	test.Helper()
	if len(starts) == 0 {
		test.Fatal("no agent was started")
	}
	for _, start := range starts {
		if _, hasFile := settingsFiles[start.vendor]; hasFile && !start.hasSettings {
			test.Errorf("%s of %s: the program started without the settings that make it ask before a write", start.entry, start.vendor)
		}
		if start.folder != shop.folder {
			test.Errorf("%s of %s: the program may write in %q, want %q", start.entry, start.vendor, start.folder, shop.folder)
		}
	}
	last := starts[len(starts)-1]
	if last.vendor != vendor || last.entry != entry {
		test.Errorf("the last start was %s of %s, want %s of %s: %+v", last.entry, last.vendor, entry, vendor, starts)
	}
}

// Every way that leads to a new process of a worker's agent has to end in the write check for the vendor that really starts.
// The settings files of all vendors are gone before each of them, as after an undo.
func TestEveryStartOfAChatWorkerIsChecked(test *testing.T) {
	vendors := []domain.AgentHarness{domain.HarnessClaudeCode, domain.HarnessAgy, domain.HarnessCodex}
	for _, vendor := range vendors {
		test.Run("a new task for "+string(vendor), func(test *testing.T) {
			shop := newChatShop(test, false)
			shop.startWorker(test, vendor)
			shop.startsWithCheck(test, shop.stage.all(), vendor, "Start")
		})
		for _, target := range vendors {
			if target == vendor {
				continue
			}
			test.Run(string(vendor)+" changes to "+string(target), func(test *testing.T) {
				shop := newChatShop(test, false)
				worker := shop.startWorker(test, vendor)
				shop.removeSettings(test)
				shop.stage.begin()
				shop.mustChangeVendor(test, worker.ID, target)
				shop.startsWithCheck(test, shop.stage.all(), target, "Start")
			})
		}
	}
	for _, example := range []struct {
		name        string
		copiesTurns bool
		entry       string
		vendor      domain.AgentHarness
		act         func(test *testing.T, shop *chatShop, worker domain.SessionRecord, forget func())
	}{
		{"an agent that was stopped comes back", false, "Resume", domain.HarnessClaudeCode, func(test *testing.T, shop *chatShop, worker domain.SessionRecord, forget func()) {
			if _, killError := shop.sessions.Kill(context.Background(), worker.ID); killError != nil {
				test.Fatal(killError)
			}
			forget()
			if _, restoreError := shop.service.Restore(context.Background(), worker.ID); restoreError != nil {
				test.Fatal(restoreError)
			}
		}},
		{"the old agent cannot start and another vendor takes over", false, "Start", domain.HarnessAgy, func(test *testing.T, shop *chatShop, worker domain.SessionRecord, forget func()) {
			if stopError := shop.chat.StopChat(context.Background(), worker.ID); stopError != nil {
				test.Fatal(stopError)
			}
			shop.stage.setBroken(domain.HarnessClaudeCode, true)
			forget()
			shop.mustChangeVendor(test, worker.ID, domain.HarnessAgy)
		}},
		{"the new vendor cannot start and the old agent comes back", false, "Resume", domain.HarnessClaudeCode, func(test *testing.T, shop *chatShop, worker domain.SessionRecord, forget func()) {
			shop.stage.setBroken(domain.HarnessAgy, true)
			forget()
			if changeError := shop.changeVendor(worker.ID, domain.HarnessAgy); changeError == nil {
				test.Fatal("the change to a broken vendor succeeded")
			}
		}},
		{"the first message is edited", false, "Start", domain.HarnessClaudeCode, func(test *testing.T, shop *chatShop, worker domain.SessionRecord, forget func()) {
			forget()
			shop.edit(test, worker.ID, shop.turnsOf(test, worker.ID)[0].ID)
		}},
		{"a later message is edited", true, "Resume", domain.HarnessClaudeCode, func(test *testing.T, shop *chatShop, worker domain.SessionRecord, forget func()) {
			second := shop.say(test, worker.ID, "now the second page")
			forget()
			shop.edit(test, worker.ID, second.ID)
		}},
		{"the user goes back to the conversation before an edit", false, "Resume", domain.HarnessClaudeCode, func(test *testing.T, shop *chatShop, worker domain.SessionRecord, forget func()) {
			before, readError := shop.chat.Snapshot(context.Background(), worker.ID)
			if readError != nil {
				test.Fatal(readError)
			}
			shop.edit(test, worker.ID, before.Turns[0].ID)
			forget()
			if _, activateError := shop.chat.ActivateBranch(context.Background(), worker.ID, before.Conversation.ActiveBranchID); activateError != nil {
				test.Fatal(activateError)
			}
		}},
	} {
		test.Run(example.name, func(test *testing.T) {
			shop := newChatShop(test, example.copiesTurns)
			worker := shop.startWorker(test, domain.HarnessClaudeCode)
			example.act(test, shop, worker, func() {
				shop.removeSettings(test)
				shop.stage.begin()
			})
			shop.startsWithCheck(test, shop.stage.all(), example.vendor, example.entry)
		})
	}
}
