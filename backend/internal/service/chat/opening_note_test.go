package chat_test

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// notedChat is a chat service that tells every session where it works.
type notedChat struct {
	service  *chatsvc.Service
	store    *sqlite.Store
	provider *fakeConversation
	branch   string
}

func newNotedChat(test *testing.T) *notedChat {
	test.Helper()
	noted := &notedChat{store: openStore(test), provider: newFakeConversation(), branch: "work"}
	var lastID atomic.Int64
	noted.service = chatsvc.New(chatsvc.Options{
		Store: noted.store, Sessions: noted.store, Drivers: fakeRegistry{driver: fakeDriver{conv: noted.provider}},
		Log: slog.New(slog.DiscardHandler), NewID: func() string { return fmt.Sprintf("noted-%d", lastID.Add(1)) },
	})
	noted.service.SetOpeningNote(func(_ context.Context, sessionID domain.SessionID) string {
		if sessionID != testSession {
			test.Errorf("asked for the folder of %q", sessionID)
		}
		return noted.note()
	})
	return noted
}

func (noted *notedChat) note() string {
	return "You work directly in the project folder `D:\\Shop` on the checked-out branch `" + noted.branch + "`."
}

func (noted *notedChat) start(test *testing.T, owner domain.ConversationOwner) {
	test.Helper()
	config := chatsvc.StartConfig{
		Owner: owner, SessionID: testSession, ProjectID: testProject, Harness: domain.HarnessCodex, WorkspacePath: test.TempDir(),
	}
	if _, startError := noted.service.Start(context.Background(), config); startError != nil {
		test.Fatal(startError)
	}
	test.Cleanup(func() { noted.service.StopAll(context.Background()) })
}

func (noted *notedChat) snapshot(test *testing.T) store.ConversationSnapshot {
	test.Helper()
	conversation, readError := noted.store.ConversationForSession(context.Background(), testSession)
	if readError != nil {
		test.Fatal(readError)
	}
	snapshot, readError := noted.store.LoadConversationSnapshot(context.Background(), conversation.ID)
	if readError != nil {
		test.Fatal(readError)
	}
	return snapshot
}

func (noted *notedChat) everyTurnEnded(test *testing.T) bool {
	test.Helper()
	for _, turn := range noted.snapshot(test).Turns {
		if !turn.State.Terminal() {
			return false
		}
	}
	return true
}

// sendAndFinish sends a message of the user, lets the agent finish it, and returns what the agent got.
func (noted *notedChat) sendAndFinish(test *testing.T, text string) string {
	test.Helper()
	before := len(noted.provider.sentMessages())
	turn, sendError := noted.service.Send(context.Background(), testSession, ports.ChatUserMessage{Text: text, Origin: domain.MessageOriginHuman})
	if sendError != nil {
		test.Fatal(sendError)
	}
	noted.provider.emit(
		ports.ChatEvent{Kind: ports.ChatEventTurnStarted, ProviderTurnID: turn.ProviderTurnID},
		ports.ChatEvent{Kind: ports.ChatEventTurnCompleted, ProviderTurnID: turn.ProviderTurnID, TurnState: domain.TurnStateCompleted},
	)
	deadline := time.Now().Add(10 * time.Second)
	for !noted.everyTurnEnded(test) {
		if time.Now().After(deadline) {
			test.Fatalf("the turn of %q never ended", text)
		}
		time.Sleep(10 * time.Millisecond)
	}
	sent := noted.provider.sentMessages()
	if len(sent) != before+1 {
		test.Fatalf("the agent got %d messages for %q", len(sent)-before, text)
	}
	return sent[len(sent)-1].Text
}

func TestOpeningNote_ComesBehindTheFirstMessageOnly(test *testing.T) {
	noted := newNotedChat(test)
	noted.start(test, domain.ConversationOwner{})
	noted.branch = "changed-after-the-chat-opened"

	first := noted.sendAndFinish(test, "/fix the basket")
	if first != "/fix the basket\n\n"+noted.note() {
		test.Errorf("the agent got %q; want the words of the user first and the live branch behind them", first)
	}
	if second := noted.sendAndFinish(test, "and the price list"); second != "and the price list" {
		test.Errorf("the second message carries a note: %q", second)
	}

	var words []string
	for _, message := range noted.snapshot(test).Messages {
		if message.Role == domain.MessageRoleUser {
			words = append(words, message.Text)
		}
	}
	if shown := strings.Join(words, "|"); shown != "/fix the basket|and the price list" {
		test.Errorf("the screen shows %q instead of the words of the user", shown)
	}
}

// A run names the folder in its own message. A second sentence with another number of files would only raise the question
// which one is right.
func TestOpeningNote_IsNotAddedToAMessageThatNamesTheFolder(test *testing.T) {
	noted := newNotedChat(test)
	noted.start(test, domain.ConversationOwner{})
	message := noted.note() + "\nBegin implementing the assigned task."
	if got := noted.sendAndFinish(test, message); got != message {
		test.Errorf("the agent got %q", got)
	}
}

// The chat of a reviewer hears its folder with every task, and the RED_TEAM must not hear it at all.
func TestOpeningNote_NeverReachesAReviewer(test *testing.T) {
	noted := newNotedChat(test)
	now := time.Now().UTC()
	review := domain.Review{ID: "review-1", SessionID: testSession, ProjectID: testProject, Harness: domain.ReviewerCodex, CreatedAt: now, UpdatedAt: now}
	if saveError := noted.store.UpsertReview(context.Background(), review); saveError != nil {
		test.Fatal(saveError)
	}
	owner := domain.ReviewConversationOwner(review.ID)
	noted.start(test, owner)
	if _, sendError := noted.service.SendForOwner(context.Background(), owner, ports.ChatUserMessage{Text: "attack the shop"}); sendError != nil {
		test.Fatal(sendError)
	}
	sent := noted.provider.sentMessages()
	if len(sent) != 1 || sent[0].Text != "attack the shop" {
		test.Fatalf("the reviewer got %+v", sent)
	}
}
