package daemon

import (
	"context"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
)

// chatRows gives the chat service the stored conversations, as the daemon does.
func chatRows(store *sqlite.Store) chatsvc.SnapshotReader {
	return chatsvc.SnapshotReaderFunc(func(requestContext context.Context, conversationID string) (chatsvc.ConversationRows, error) {
		rows, readError := store.LoadConversationSnapshot(requestContext, conversationID)
		if readError != nil {
			return chatsvc.ConversationRows{}, readError
		}
		return chatsvc.ConversationRows{
			Conversation: rows.Conversation, ActiveBranch: rows.ActiveBranch, EditFloorSequence: rows.EditFloorSequence,
			NativeForkAvailableAfterSequence: rows.NativeForkAvailableAfterSequence, Turns: rows.Turns, Messages: rows.Messages,
			Activities: rows.Activities, BranchPoints: rows.BranchPoints, BranchedFromEarlierMessage: rows.BranchedFromEarlierMessage,
			BatchedDeliveries: rows.BatchedDeliveries,
		}, nil
	})
}

// chatStarter are the ways in which the chat service lets the session manager start an agent.
type chatStarter interface {
	WakeHibernatedChat(requestContext context.Context, sessionID domain.SessionID) error
	LaunchColdChatSwitch(requestContext context.Context, sessionID domain.SessionID, target domain.AgentHarness, start func(context.Context, sessionmanager.ChatStart) error) error
}

// connectChatStarts lets the chat service wake a sleeping agent and replace one that cannot start, as the daemon does.
func connectChatStarts(test *testing.T, chat *chatsvc.Service, sessions sessionLifecycle) {
	test.Helper()
	starter, canStart := sessions.(chatStarter)
	if !canStart {
		test.Fatal("the session manager cannot start the agents of chats")
	}
	chat.SetWakeCallback(starter.WakeHibernatedChat)
	chat.SetResumeAgentCallback(starter.WakeHibernatedChat)
	chat.SetColdSwitchLauncher(func(requestContext context.Context, sessionID domain.SessionID, target domain.AgentHarness, start func(context.Context, chatsvc.StartConfig) error) error {
		return starter.LaunchColdChatSwitch(requestContext, sessionID, target, start)
	})
	if switcher, isSwitcher := sessions.(chatsvc.TerminalProviderSwitcher); isSwitcher {
		chat.SetTerminalProviderSwitcher(switcher)
	}
}
