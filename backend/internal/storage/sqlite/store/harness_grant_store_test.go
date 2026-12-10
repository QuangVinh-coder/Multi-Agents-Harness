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

func TestHarnessGrantQADispatchSingleRunAndRestartIdempotency(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	seedProject(t, s, "proj-1")
	rec := sampleRecord("proj-1")
	created, err := s.CreateSession(ctx, rec)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	sid := created.ID

	if _, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sid,
		Scope:        "READ_ONLY",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-2026-12-10-T1",
		Phase:        "PHASE_2",
		BaseRevision: "rev-1",
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}

	g1, err := s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "ok", "rev-1")
	if err != nil {
		t.Fatalf("approve grant: %v", err)
	}
	if g1.QADispatchStatus != sqlitestore.HarnessQADispatchPending || g1.QADispatchToken == "" {
		t.Fatalf("expected PENDING dispatch + token after approve, got %+v", g1)
	}

	// Duplicate approve must remain idempotent and keep the exact same dispatch token.
	g2, err := s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "ok again", "rev-1")
	if err != nil {
		t.Fatalf("duplicate approve grant: %v", err)
	}
	if g2.QADispatchToken != g1.QADispatchToken {
		t.Fatalf("duplicate approve mutated token: got %q want %q", g2.QADispatchToken, g1.QADispatchToken)
	}

	// First claim in boot-1 succeeds; second claim in boot-1 is blocked.
	claimedGrant, claimed, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-1")
	if err != nil || !claimed || claimedGrant.QADispatchStatus != sqlitestore.HarnessQADispatchWaking {
		t.Fatalf("expected boot-1 claim to succeed, claimed=%v err=%v g=%+v", claimed, err, claimedGrant)
	}
	if _, again, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-1"); err != nil || again {
		t.Fatalf("expected duplicate claim in boot-1 to be refused, again=%v err=%v", again, err)
	}

	// Restart (boot-2) before review started can reclaim the pending wake.
	reclaimedGrant, reclaimed, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-2")
	if err != nil || !reclaimed || reclaimedGrant.QADispatchOwner != "boot-2" {
		t.Fatalf("expected boot-2 startup recovery claim, reclaimed=%v err=%v g=%+v", reclaimed, err, reclaimedGrant)
	}

	// Acquiring the review run marks Grant RUNNING + REVIEW_STARTED atomically.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-1",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); err != nil {
		t.Fatalf("AcquireHarnessRun: %v", err)
	}

	// Subsequent claims (even after boot-3 restart) and HasPostApprovalRoundOnRevision confirm QA already started.
	if afterStart, c3, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-3"); err != nil || c3 || afterStart.QADispatchStatus != sqlitestore.HarnessQADispatchReviewStarted {
		t.Fatalf("expected claim after run started to be blocked, c3=%v err=%v g=%+v", c3, err, afterStart)
	}
	if hasRound, err := s.HasPostApprovalRoundOnRevision(ctx, sid, "rev-1"); err != nil || !hasRound {
		t.Fatalf("expected HasPostApprovalRoundOnRevision=true, got %v err=%v", hasRound, err)
	}
}
