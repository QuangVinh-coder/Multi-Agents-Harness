package store_test

import (
	"context"
	stderrors "errors"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestHarnessFullAutoStoreLifecycleAndCDC(t *testing.T) {
	ctx := context.Background()
	st := newTestStore(t)

	pid := "proj-full-auto"
	s1 := seedHarnessReviewSession(t, st, pid)
	s2 := seedHarnessReviewSession(t, st, pid)

	beforeSeq, err := st.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	now := time.Now().UTC()
	deadline := now.Add(8 * time.Hour)
	snap, err := st.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
		ID:            "batch-1",
		ProjectID:     domain.ProjectID(pid),
		Mode:          sqlitestore.FullAutoModeTimed,
		DurationHours: 8,
		DeadlineAt:    &deadline,
		Items: []sqlitestore.CreateHarnessFullAutoItemInput{
			{SessionID: s1, WorktreePath: "/tmp/wt1", SeqOrder: 1},
			{SessionID: s2, WorktreePath: "/tmp/wt2", SeqOrder: 2},
		},
	})
	if err != nil {
		t.Fatalf("create full auto run: %v", err)
	}
	if snap.Run == nil || snap.Run.Status != sqlitestore.FullAutoStatusRunning || snap.Run.TotalCount != 2 {
		t.Fatalf("unexpected initial snapshot: %+v", snap)
	}

	// Duplicate active batch must return ErrFullAutoBusy.
	if _, err := st.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
		ID:        "batch-dup",
		ProjectID: domain.ProjectID(pid),
		Mode:      sqlitestore.FullAutoModeUntilDone,
		Items:     []sqlitestore.CreateHarnessFullAutoItemInput{{SessionID: s1, WorktreePath: "/tmp/wt1", SeqOrder: 1}},
	}); !stderrors.Is(err, sqlitestore.ErrFullAutoBusy) {
		t.Fatalf("expected ErrFullAutoBusy, got %v", err)
	}

	if _, err := st.MarkFullAutoItemRunning(ctx, "batch-1", s1); err != nil {
		t.Fatalf("mark running: %v", err)
	}
	snap, err = st.CompleteFullAutoItem(ctx, "batch-1", s1, sqlitestore.FullAutoItemDone, "")
	if err != nil {
		t.Fatalf("complete item s1: %v", err)
	}
	if snap.Run.DoneCount != 1 || snap.Run.BlockedCount != 0 {
		t.Fatalf("expected 1 done / 0 blocked, got %+v", snap.Run)
	}

	snap, err = st.RequestStopHarnessFullAutoRun(ctx, domain.ProjectID(pid))
	if err != nil {
		t.Fatalf("request stop: %v", err)
	}
	if snap.Run.Status != sqlitestore.FullAutoStatusStopping {
		t.Fatalf("expected STOPPING, got %s", snap.Run.Status)
	}

	// A persisted stop takes precedence if a worker reaches completion before it sees the stop signal.
	snap, err = st.FinalizeHarnessFullAutoRun(ctx, "batch-1", sqlitestore.FullAutoStatusCompleted)
	if err != nil {
		t.Fatalf("finalize: %v", err)
	}
	if snap.Run.Status != sqlitestore.FullAutoStatusStopped {
		t.Fatalf("expected STOPPED, got %s", snap.Run.Status)
	}
	if snap.Items[1].Status != sqlitestore.FullAutoItemSkipped {
		t.Fatalf("expected s2 SKIPPED, got %s", snap.Items[1].Status)
	}

	events, err := st.EventsAfter(ctx, beforeSeq, 20)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	var found int
	for _, ev := range events {
		if ev.Type == sqlitestore.ChangeLogEventHarnessFullAutoUpdated && ev.ProjectID == pid {
			found++
		}
	}
	if found < 4 {
		t.Fatalf("expected at least 4 %s CDC events, got %d", sqlitestore.ChangeLogEventHarnessFullAutoUpdated, found)
	}

	if err := st.MarkHarnessInitialExecDone(ctx, s1, "rev-initial-1"); err != nil {
		t.Fatalf("mark initial exec done: %v", err)
	}
	revSnap, err := st.GetHarnessReviewSnapshot(ctx, s1)
	if err != nil {
		t.Fatalf("get review snapshot: %v", err)
	}
	if !revSnap.State.InitialExecDone || revSnap.State.CurrentRevision != "rev-initial-1" {
		t.Fatalf("expected InitialExecDone=true and rev-initial-1, got %+v", revSnap.State)
	}
}
