package daemon

import (
	"context"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ownerReviewStarts is the review loop as the board starts it. When the Owner starts a review, the check commands run
// again with what is set now, whatever failed before. A start by an AI or from another device does not lift that limit.
type ownerReviewStarts struct {
	*harnessloop.Coordinator
	store *sqlite.Store
}

func (s ownerReviewStarts) TriggerReview(ctx context.Context, in harnessloop.TriggerReviewInput) (sqlitestore.HarnessReviewSnapshot, error) {
	if !requestscope.IsLAN(ctx) && access.CallerFrom(ctx).Kind == access.CallerUser {
		if err := s.store.ForgetHarnessCheckFailures(ctx, in.SessionID); err != nil {
			return sqlitestore.HarnessReviewSnapshot{}, err
		}
	}
	return s.Coordinator.TriggerReview(ctx, in)
}
