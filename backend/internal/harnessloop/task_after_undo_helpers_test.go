package harnessloop

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// startReview asks for a review of the run's session outside a run, the way the daemon does it for everybody.
func (r *undoShopRun) startReview(ctx context.Context, preset, dir string, askedBy domain.SessionID) (store.HarnessReviewSnapshot, error) {
	in := ReviewStart{
		Review:  TriggerReviewInput{SessionID: r.sessionID, CoalesceDuplicate: askedBy != ""},
		AskedBy: askedBy,
		BuildRun: func(context.Context, UnifiedRunState) (UnifiedRunRequest, error) {
			return r.request(preset, dir), nil
		},
	}
	snap, handled, err := r.orch.runner().StartReview(ctx, in)
	if handled || err != nil {
		return snap, err
	}
	return r.orch.Coordinator.TriggerReview(ctx, in.Review)
}

// undos is what card, route and tool show about the run.
func (r *undoShopRun) undos(t *testing.T) []TaskUndoStatus {
	t.Helper()
	list, err := r.orch.runner().ListTaskUndos(context.Background(), r.projectID, r.batchID)
	require.NoError(t, err)
	return list
}

// toldToTheWorker is what the message to the worker says about an earlier attempt; nil means nothing.
func toldToTheWorker(req InitialExecRequest) *UndoneAttempt { return req.UndoneAttempt }

// eventLog remembers in which order the worker, the check command and the reviewer came.
type eventLog struct {
	mu     sync.Mutex
	events []string
}

func (l *eventLog) add(event string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.events = append(l.events, event)
}

// take returns what happened since the last call.
func (l *eventLog) take() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := l.events
	l.events = nil
	return out
}

func (l *eventLog) count(events []string, name string) (n int) {
	for _, e := range events {
		if e == name {
			n++
		}
	}
	return n
}

// watchReviewers adds every reviewer turn of the run to the log.
func (r *undoShopRun) watchReviewers(log *eventLog) {
	r.orch.Coordinator.DefaultAutoQAFn = func(context.Context, QARequest) (QAResult, error) {
		log.add("reviewer")
		return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
	}
}

// setActivity says whether the worker's own turn is open.
func (r *undoShopRun) setActivity(t *testing.T, state domain.ActivityState) {
	t.Helper()
	ctx := context.Background()
	sess, found, err := r.st.GetSession(ctx, r.sessionID)
	require.NoError(t, err)
	require.True(t, found)
	sess.Activity = domain.Activity{State: state, LastActivityAt: time.Now().UTC().Truncate(time.Second)}
	require.NoError(t, r.st.UpdateSession(ctx, sess))
}
