package daemon

import (
	"context"
	"net/http"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/service/connectors"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	toolCallAfterLease = "Refused by the Harness: the task this call belongs to is over, so the tool was not run. " +
		"Stop working on the task and end your turn now."
	toolCallAfterRestart = "Refused by the Harness: the task this call belongs to is over, because the Harness was restarted while it ran, so the tool was not run. " +
		"Stop working on the task and end your turn now."
)

type toolLeaseStore interface {
	GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (sqlitestore.HarnessGrant, error)
	LatestMainTurnStart(ctx context.Context, session domain.SessionID) (time.Time, bool, error)
}

// toolLeases is the connector service plus the decision about every call that
// takes the Harness token. The token itself never leaves this path: daemon,
// relay, tool server.
type toolLeases struct {
	*connectors.Service
	store     toolLeaseStore
	startedAt time.Time
}

// newToolLeases must run before the daemon sends its first turn: a turn that
// began earlier belongs to a daemon that is gone, and its lease with it.
func newToolLeases(svc *connectors.Service, store toolLeaseStore) *toolLeases {
	return &toolLeases{Service: svc, store: store, startedAt: time.Now()}
}

// ServeLease answers the relay of one session's command connector.
func (t *toolLeases) ServeLease(w http.ResponseWriter, r *http.Request, sessionID, key string) {
	t.ServeToolCallDecision(w, r, sessionID, key, t.decide)
}

func (t *toolLeases) decide(ctx context.Context, sessionID string) (connectors.ToolCallDecision, error) {
	forward := connectors.ToolCallDecision{Action: connectors.ToolCallForward}
	id := domain.SessionID(sessionID)
	session, found, err := t.store.GetSession(ctx, id)
	if err != nil || !found { // not found: a reviewer, whose id is its review
		return forward, err
	}
	began, known, err := t.store.LatestMainTurnStart(ctx, id)
	if err != nil || !known {
		return forward, err
	}
	lease := harnessloop.LeaseForTurn(session.ProjectID, id, began)
	if lease.State == harnessloop.LeaseForTurnEnded {
		return connectors.ToolCallDecision{Action: connectors.ToolCallRefuse, Message: toolCallAfterLease}, nil
	}
	fromOldDaemon := lease.State == harnessloop.LeaseForTurnNone && began.Before(t.startedAt)
	if session.Kind != domain.KindWorker || (lease.Token == "" && !fromOldDaemon) {
		return forward, nil
	}
	grant, err := t.store.GetHarnessGrant(ctx, id)
	hasGrant := err == nil
	if err != nil && !errors.Is(err, sqlitestore.ErrHarnessGrantNotFound) {
		return forward, err
	}
	switch {
	case hasGrant && harnessloop.IsReadOnlyAuditScope(grant.Scope):
		return forward, nil
	case lease.Token != "":
		return connectors.ToolCallDecision{Action: connectors.ToolCallToken, Token: lease.Token}, nil
	case hasGrant: // only a Harness task has a grant, a plain chat has none
		return connectors.ToolCallDecision{Action: connectors.ToolCallRefuse, Message: toolCallAfterRestart}, nil
	}
	return forward, nil
}
