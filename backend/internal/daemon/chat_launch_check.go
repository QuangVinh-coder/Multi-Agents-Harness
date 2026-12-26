package daemon

import (
	"context"
	"errors"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// chatLaunchChecker is the part of the session manager that knows where the agent of a session may write.
type chatLaunchChecker interface {
	CheckChatLaunch(requestContext context.Context, launch ports.ChatLaunch) (map[string]string, error)
}

// connectLaunchCheck makes every driver ask the session manager before it starts the process of a chat. The app does not start
// when this is impossible: the drivers would then refuse every chat, one by one, instead of naming the cause once.
//
// WARNING: this has to run before the first chat starts. Until then the drivers refuse to start any agent.
func connectLaunchCheck(drivers ports.ChatLaunchChecker, sessions any) error {
	checker, canCheck := sessions.(chatLaunchChecker)
	if !canCheck {
		return errors.New("the session manager cannot check where the agents of chats write")
	}
	drivers.SetLaunchCheck(checker.CheckChatLaunch)
	return nil
}
