package sessionsearch

import (
	"context"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors/errorstest"
)

func TestErrorCarriesOriginStack(t *testing.T) {
	_, err := New(Options{}).Reindex(context.Background())
	errorstest.RequireOriginStack(t, err, "service/sessionsearch")
}
