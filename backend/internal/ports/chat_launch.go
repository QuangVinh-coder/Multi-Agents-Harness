package ports

import (
	"context"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// ChatLaunch is the agent process of a chat that is about to start.
type ChatLaunch struct {
	// Harness is the vendor whose program starts. The driver of that vendor names itself here, so the value is right even when
	// the chat has just changed its vendor and the stored session still names the old one.
	Harness domain.AgentHarness
	// SessionID is the session that the process works for. The process of a side chat runs under a name of its own; this is
	// then the session that the side chat belongs to.
	SessionID domain.SessionID
	// WorkspacePath is the folder that the process runs in.
	WorkspacePath string
	// Environment is everything that the process would get.
	Environment map[string]string
	// ReadOnly is true when the caller asked for a process that changes nothing: a reviewer, or a short background task.
	ReadOnly bool
}

// ChatLaunchCheck is called immediately before the agent process of a chat starts. It makes sure that the process can write only
// where its session may write, and it returns the environment that the process has to get.
//
// WARNING: when it returns an error, the process must not start. A worker without this check can change every file of the user.
type ChatLaunchCheck func(requestContext context.Context, launch ChatLaunch) (map[string]string, error)

// ChatLaunchChecker is a driver that asks a ChatLaunchCheck before every start of a process, but not when it joins a process that
// is still running.
type ChatLaunchChecker interface {
	SetLaunchCheck(check ChatLaunchCheck)
}
