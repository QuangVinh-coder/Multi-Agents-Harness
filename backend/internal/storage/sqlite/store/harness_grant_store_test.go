package store_test

import (
	"context"
	"errors"
	"testing"

	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestHarnessGrantLifecycleAndPhase2Gate(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	seedProject(t, s, "proj-1")
	rec := sampleRecord("proj-1")
	created, err := s.CreateSession(ctx, rec)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	sessionID := created.ID

	// Upsert incomplete Phase 2 grant (missing model and valid OL ID).
	g, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sessionID,
		Scope:     "backend/internal/httpd",
		Role:      "EXECUTOR",
		Model:     "",
		OwnerOLID: "bad-ol",
		Phase:     "PHASE_2",
	})
	if err != nil {
		t.Fatalf("upsert incomplete grant: %v", err)
	}
	if g.ApprovalStatus != sqlitestore.HarnessGrantPending {
		t.Fatalf("expected PENDING_APPROVAL, got %s", g.ApprovalStatus)
	}

	// Incomplete Phase 2 grant must block approval.
	if _, err := s.ApproveHarnessGrant(ctx, sessionID, "looks ok"); !errors.Is(err, sqlitestore.ErrHarnessGrantIncomplete) {
		t.Fatalf("expected ErrHarnessGrantIncomplete, got %v", err)
	}

	// Cannot jump to RUNNING before approval.
	if _, err := s.MarkHarnessGrantRunning(ctx, sessionID); !errors.Is(err, sqlitestore.ErrHarnessGrantInvalidTransition) {
		t.Fatalf("expected ErrHarnessGrantInvalidTransition, got %v", err)
	}

	// Complete the grant fields.
	g, err = s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sessionID,
		Scope:     "backend/internal/httpd/controllers/harness_grants.go",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-08-C09",
		Phase:     "PHASE_2",
	})
	if err != nil {
		t.Fatalf("upsert complete grant: %v", err)
	}

	// Approve must land in APPROVED_WAITING_RUN, NOT RUNNING.
	g, err = s.ApproveHarnessGrant(ctx, sessionID, "approved M1")
	if err != nil {
		t.Fatalf("approve complete grant: %v", err)
	}
	if g.ApprovalStatus != sqlitestore.HarnessGrantApproved {
		t.Fatalf("expected APPROVED_WAITING_RUN, got %s", g.ApprovalStatus)
	}
	if g.DecidedAt == nil {
		t.Fatalf("expected decidedAt timestamp")
	}

	// Only actual run transition moves APPROVED_WAITING_RUN -> RUNNING.
	changed, err := s.MarkHarnessGrantRunningIfWaiting(ctx, sessionID)
	if err != nil || !changed {
		t.Fatalf("expected transition to RUNNING, changed=%v err=%v", changed, err)
	}
	loaded, err := s.GetHarnessGrant(ctx, sessionID)
	if err != nil {
		t.Fatalf("reload grant: %v", err)
	}
	if loaded.ApprovalStatus != sqlitestore.HarnessGrantRunning {
		t.Fatalf("expected RUNNING, got %s", loaded.ApprovalStatus)
	}
}
