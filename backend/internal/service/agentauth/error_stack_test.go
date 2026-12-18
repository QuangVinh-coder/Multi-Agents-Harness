package agentauth

import (
	"context"
	"errors"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors/errorstest"
)

func TestErrorCarriesOriginStack(t *testing.T) {
	svc := &Service{dataDir: t.TempDir()}
	p := Plan{
		AgentID: "claude-code",
		prepareWorkspace: func(context.Context, string) error {
			return errors.New("boom")
		},
	}
	_, err := svc.prepareAuthWorkspace(context.Background(), p)
	errorstest.RequireOriginStack(t, err, "service/agentauth")
}
