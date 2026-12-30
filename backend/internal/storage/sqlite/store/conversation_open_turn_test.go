package store_test

import (
	"context"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// These two questions decide who gets the project folder next and which message carries the note about it. Both look only at
// turns that this app sent to the session.
func TestOpenMainTurnAndHasOtherMainTurn(test *testing.T) {
	requestContext := context.Background()
	database, session, conversation := seededChatConversation(test)
	clock := testNow
	later := func() time.Time { clock = clock.Add(time.Second); return clock }
	check := func(when, wantOpen string, wantOther bool, sentNow ...string) {
		test.Helper()
		open, readError := database.OpenMainTurn(requestContext, session.ID)
		if readError != nil || open != wantOpen {
			test.Errorf("%s: the open turn is %q (%v), want %q", when, open, readError, wantOpen)
		}
		hasOther, readError := database.HasOtherMainTurn(requestContext, session.ID, sentNow)
		if readError != nil || hasOther != wantOther {
			test.Errorf("%s: another turn than %v has begun: %v (%v), want %v", when, sentNow, hasOther, readError, wantOther)
		}
	}
	send := func(turnID string) {
		test.Helper()
		message := domain.ConversationMessage{ID: "message-" + turnID, Origin: domain.MessageOriginHuman, Text: turnID, ClientMessageID: "client-" + turnID}
		created, sendError := database.AppendUserMessage(requestContext, conversation.ID, session.ID, "generation-root", message, turnID, later())
		if sendError != nil || !created {
			test.Fatalf("send %s: created %v, %v", turnID, created, sendError)
		}
	}
	begin := func(turnID string) {
		test.Helper()
		if beginError := database.BindTurnToProvider(requestContext, turnID, "provider-"+turnID, later()); beginError != nil {
			test.Fatal(beginError)
		}
	}
	settle := func(turnID string, state domain.TurnState) {
		test.Helper()
		if settleError := database.SettleTurnByID(requestContext, turnID, state, "", later()); settleError != nil {
			test.Fatal(settleError)
		}
	}

	check("nothing was sent", "", false)
	send("first")
	check("the first message waits in the queue", "first", false, "first")
	begin("first")
	check("the first message is being answered", "first", false, "first")
	send("second")
	check("a second message waits behind it", "first", true, "second")
	settle("first", domain.TurnStateFailed)
	check("the first turn failed", "second", true, "second")
	if cancelError := database.CancelQueuedTurnByID(requestContext, conversation.ID, "second", later()); cancelError != nil {
		test.Fatal(cancelError)
	}
	check("the second message was taken back", "", true)
	check("only the first turn ever began", "", false, "first")

	// A helper that the agent started by itself is no turn of the task.
	if adoptError := database.AdoptProviderTurn(requestContext, conversation.ID, session.ID, "generation-root", "helper", "provider-helper", later()); adoptError != nil {
		test.Fatal(adoptError)
	}
	check("the agent runs a helper", "", false, "first")
	open, readError := database.OpenMainTurn(requestContext, "somebody-else")
	if readError != nil || open != "" {
		test.Errorf("another session works on %q, %v", open, readError)
	}
}
