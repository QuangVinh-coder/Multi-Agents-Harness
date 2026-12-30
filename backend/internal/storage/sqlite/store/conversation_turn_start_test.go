package store_test

import (
	"context"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

func TestLatestMainTurnStart(t *testing.T) {
	ctx := context.Background()
	s, session, conversation := seededChatConversation(t)
	// Offsets with and without a fraction of a second, so text order would show.
	at := func(offset time.Duration) time.Time { return testNow.Add(offset) }
	want := func(why string, expected time.Time) {
		t.Helper()
		got, found, err := s.LatestMainTurnStart(ctx, session.ID)
		if err != nil {
			t.Fatalf("%s: %v", why, err)
		}
		if found == expected.IsZero() || !got.Equal(expected) {
			t.Fatalf("%s: got %v found=%v, want %v", why, got, found, expected)
		}
	}
	prompt := func(id string, requested time.Time) {
		t.Helper()
		created, err := s.AppendUserMessage(ctx, conversation.ID, session.ID, "generation-root", domain.ConversationMessage{
			ID: "m-" + id, Origin: domain.MessageOriginAutomation, Text: id, ClientMessageID: "c-" + id,
		}, id, requested)
		if err != nil || !created {
			t.Fatalf("prompt %s: %v %v", id, created, err)
		}
	}
	begin := func(id string, started time.Time) {
		t.Helper()
		if err := s.BindTurnToProvider(ctx, id, "provider-"+id, started); err != nil {
			t.Fatal(err)
		}
	}
	want("no turn at all", time.Time{})
	prompt("a", at(0))
	want("a queued prompt has not begun", time.Time{})
	begin("a", at(1100*time.Millisecond))
	want("the start counts, not the request", at(1100*time.Millisecond))
	for _, state := range []domain.TurnState{domain.TurnStateFailed} {
		if err := s.SettleTurnByID(ctx, "a", state, "daemon restarted", at(2*time.Second)); err != nil {
			t.Fatal(err)
		}
		want("whatever state the database gives it", at(1100*time.Millisecond))
	}
	// Turns the provider reports by itself: a helper, a compaction, old history.
	if err := s.AdoptProviderTurn(ctx, conversation.ID, session.ID, "generation-root", "helper", "provider-helper", at(3*time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := s.AdoptProviderTurn(ctx, conversation.ID, session.ID, "generation-root", "old", "provider-old", at(4*time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := s.AppendImportedUserMessage(ctx, conversation.ID, "provider-old", domain.ConversationMessage{
		ID: "m-old", Role: domain.MessageRoleUser, Origin: domain.MessageOriginHuman, Text: "from the history", ProviderItemID: "item-old",
	}, at(4*time.Second)); err != nil {
		t.Fatal(err)
	}
	want("turns this app did not send", at(1100*time.Millisecond))
	prompt("withdrawn", at(5*time.Second))
	if err := s.CancelQueuedTurnByID(ctx, conversation.ID, "withdrawn", at(5*time.Second)); err != nil {
		t.Fatal(err)
	}
	want("a prompt taken back before it began", at(1100*time.Millisecond))
	prompt("b", at(6*time.Second))
	begin("b", at(7*time.Second))
	want("a newer prompt", at(7*time.Second))
	prompt("c", at(7*time.Second))
	begin("c", at(7*time.Second+time.Millisecond))
	want("a whole second is before its fraction", at(7*time.Second+time.Millisecond))
	if _, err := s.RollbackTurns(ctx, conversation.ID, "c", at(8*time.Second)); err != nil {
		t.Fatal(err)
	}
	want("rolled back in the chat, begun all the same", at(7*time.Second+time.Millisecond))

	// The Terminal UI keeps its turns elsewhere.
	if err := s.RecordTerminalTurnRequest(ctx, domain.TerminalTurn{SessionID: session.ID, Harness: domain.HarnessCodex, NativeSessionID: "n", UserRequest: "go", RequestedAt: at(9 * time.Second)}); err != nil {
		t.Fatal(err)
	}
	want("a turn in the Terminal UI", at(9*time.Second))
	if _, found, err := s.LatestMainTurnStart(ctx, "someone-else"); found || err != nil {
		t.Fatalf("another session: %v %v", found, err)
	}
}
