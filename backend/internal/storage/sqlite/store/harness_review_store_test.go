package store_test

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func seedHarnessReviewSession(t *testing.T, s *sqlitestore.Store, projectID string) domain.SessionID {
	t.Helper()
	seedProject(t, s, projectID)
	created, err := s.CreateSession(context.Background(), sampleRecord(projectID))
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	return created.ID
}

func TestHarnessRoleConfigThreeTierInheritance(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	if _, err := s.ResolveRoleConfig(ctx, "proj-1", "sess-1", "EXECUTOR"); !errors.Is(err, sqlitestore.ErrHarnessRoleConfigNotFound) {
		t.Fatalf("expected ErrHarnessRoleConfigNotFound, got %v", err)
	}

	// Tier 1: APP default
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "openai",
		Model:     "gpt-5.4",
		Effort:    "high",
		Fallbacks: []string{"anthropic/claude-sonnet-4-5"},
	}); err != nil {
		t.Fatalf("upsert APP role config: %v", err)
	}

	resolved, err := s.ResolveRoleConfig(ctx, "proj-1", "sess-1", "EXECUTOR")
	if err != nil {
		t.Fatalf("resolve APP fallback: %v", err)
	}
	if resolved.Provider != "openai" || resolved.Model != "gpt-5.4" || resolved.Effort != "high" {
		t.Fatalf("unexpected APP resolved config: %+v", resolved)
	}

	// Tier 2: PROJECT overrides model + fallbacks, inherits effort from APP.
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject,
		ScopeID:   "proj-1",
		Role:      "EXECUTOR",
		Provider:  "anthropic",
		Model:     "claude-sonnet-4-5",
		Fallbacks: []string{"openai/gpt-5.4"},
	}); err != nil {
		t.Fatalf("upsert PROJECT role config: %v", err)
	}

	resolved, err = s.ResolveRoleConfig(ctx, "proj-1", "sess-1", "EXECUTOR")
	if err != nil {
		t.Fatalf("resolve PROJECT inheritance: %v", err)
	}
	if resolved.ScopeType != sqlitestore.HarnessRoleScopeProject || resolved.Provider != "anthropic" || resolved.Model != "claude-sonnet-4-5" || resolved.Effort != "high" {
		t.Fatalf("unexpected PROJECT resolved config: %+v", resolved)
	}

	// Tier 3: SESSION overrides effort only, inherits provider + model from PROJECT.
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeSession,
		ScopeID:   "sess-1",
		Role:      "EXECUTOR",
		Effort:    "medium",
	}); err != nil {
		t.Fatalf("upsert SESSION role config: %v", err)
	}

	resolved, err = s.ResolveRoleConfig(ctx, "proj-1", "sess-1", "EXECUTOR")
	if err != nil {
		t.Fatalf("resolve SESSION inheritance: %v", err)
	}
	if resolved.ScopeType != sqlitestore.HarnessRoleScopeSession ||
		resolved.Provider != "anthropic" ||
		resolved.Model != "claude-sonnet-4-5" ||
		resolved.Effort != "medium" ||
		len(resolved.Fallbacks) != 1 ||
		resolved.Fallbacks[0] != "openai/gpt-5.4" {
		t.Fatalf("unexpected SESSION resolved config: %+v", resolved)
	}

	listed, err := s.ListRoleConfigs(ctx, sqlitestore.HarnessRoleScopeProject, "proj-1")
	if err != nil {
		t.Fatalf("list project role configs: %v", err)
	}
	if len(listed) != 1 || listed[0].Role != "EXECUTOR" {
		t.Fatalf("unexpected listed configs: %+v", listed)
	}
}

func TestHarnessRoleIndependenceCheck(t *testing.T) {
	if err := sqlitestore.CheckRoleIndependence("OpenAI", "GPT-5.4", "openai", "gpt-5.4"); !errors.Is(err, sqlitestore.ErrHarnessRoleSameModel) {
		t.Fatalf("expected ErrHarnessRoleSameModel for identical provider+model, got %v", err)
	}
	if err := sqlitestore.CheckRoleIndependence("openai", "gpt-5.4", "anthropic", "claude-sonnet-4-5"); err != nil {
		t.Fatalf("expected different provider+model to pass, got %v", err)
	}
	if err := sqlitestore.CheckRoleIndependence("openai", "gpt-5.4", "openai", "gpt-5.4-mini"); err != nil {
		t.Fatalf("expected different model on same provider to pass, got %v", err)
	}
	if err := sqlitestore.CheckRoleIndependence("openai", "gpt-5.4", "anthropic", "gpt-5.4"); err != nil {
		t.Fatalf("expected different provider to pass, got %v", err)
	}
}

func TestHarnessReviewConcurrentAcquireSingleWinner(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sessionID := seedHarnessReviewSession(t, s, "proj-concurrent")

	var (
		wg        sync.WaitGroup
		mu        sync.Mutex
		successes int
		busyErrs  int
		otherErrs []error
	)

	start := make(chan struct{})
	for i, runID := range []string{"run-a", "run-b"} {
		wg.Add(1)
		go func(idx int, id string) {
			defer wg.Done()
			<-start
			_, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
				SessionID:        sessionID,
				RunID:            id,
				Stage:            sqlitestore.HarnessStageReview,
				Revision:         "rev-1",
				PID:              1000 + idx,
				ExecutorProvider: "openai",
				ExecutorModel:    "gpt-5.4",
				ReviewerProvider: "anthropic",
				ReviewerModel:    "claude-sonnet-4-5",
			})
			mu.Lock()
			defer mu.Unlock()
			switch {
			case err == nil:
				successes++
			case errors.Is(err, sqlitestore.ErrHarnessRunBusy):
				busyErrs++
			default:
				otherErrs = append(otherErrs, err)
			}
		}(i, runID)
	}

	close(start)
	wg.Wait()

	if len(otherErrs) > 0 {
		t.Fatalf("unexpected errors: %v", otherErrs)
	}
	if successes != 1 || busyErrs != 1 {
		t.Fatalf("expected 1 success and 1 ErrHarnessRunBusy, got successes=%d busy=%d", successes, busyErrs)
	}
}

func TestHarnessReviewReconcileInterruptedRuns(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	liveSession := seedHarnessReviewSession(t, s, "proj-live")
	deadSession := seedHarnessReviewSession(t, s, "proj-dead")

	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: liveSession,
		RunID:     "run-live",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-live",
		PID:       4242,
	}); err != nil {
		t.Fatalf("acquire live run: %v", err)
	}
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: deadSession,
		RunID:     "run-dead",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-dead",
		PID:       9999,
	}); err != nil {
		t.Fatalf("acquire dead run: %v", err)
	}

	reconciled, err := s.ReconcileInterruptedHarnessRuns(ctx, func(pid int) bool {
		return pid == 9999
	})
	if err != nil {
		t.Fatalf("reconcile interrupted runs: %v", err)
	}
	if len(reconciled) != 1 || reconciled[0] != deadSession {
		t.Fatalf("expected only %s reconciled, got %v", deadSession, reconciled)
	}

	// Live PID must remain locked and RUNNING.
	liveSnap, err := s.GetHarnessReviewSnapshot(ctx, liveSession)
	if err != nil {
		t.Fatalf("get live snapshot: %v", err)
	}
	if liveSnap.State.ActiveRunID != "run-live" || liveSnap.State.ActivePID != 4242 {
		t.Fatalf("expected live run lock preserved, got %+v", liveSnap.State)
	}
	if len(liveSnap.Rounds) != 1 || liveSnap.Rounds[0].Status != sqlitestore.HarnessRoundStatusRunning {
		t.Fatalf("expected live round still RUNNING, got %+v", liveSnap.Rounds)
	}

	// Stopped PID must be unlocked and marked INTERRUPTED.
	deadSnap, err := s.GetHarnessReviewSnapshot(ctx, deadSession)
	if err != nil {
		t.Fatalf("get dead snapshot: %v", err)
	}
	if deadSnap.State.ActiveRunID != "" || deadSnap.State.ActivePID != 0 || deadSnap.State.ActiveStage != sqlitestore.HarnessStageIdle {
		t.Fatalf("expected dead run lock cleared, got %+v", deadSnap.State)
	}
	if len(deadSnap.Rounds) != 1 || deadSnap.Rounds[0].Status != sqlitestore.HarnessRoundStatusInterrupted || deadSnap.Rounds[0].FinishedAt == nil {
		t.Fatalf("expected dead round marked INTERRUPTED with finishedAt, got %+v", deadSnap.Rounds)
	}
}

func TestHarnessReviewStaleResultLintPersistenceAndEscalationCap(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sessionID := seedHarnessReviewSession(t, s, "proj-lifecycle")

	// Lint attempt 1 fails on rev-1.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "lint-1",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
		PID:       101,
		LintCmd:   "go vet ./...",
		TestCmd:   "go test ./...",
	}); err != nil {
		t.Fatalf("acquire lint-1: %v", err)
	}

	// Stale revision or wrong runID must be rejected.
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "lint-1",
		ExpectedRevision: "rev-0",
		Status:           sqlitestore.HarnessRoundStatusLintFail,
	}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun for revision mismatch, got %v", err)
	}
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "wrong-run",
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusLintFail,
	}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun for runID mismatch, got %v", err)
	}

	state, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "lint-1",
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusLintFail,
		Summary:          "vet failed",
		LintOutput:       "unused var x",
		LintDigest:       "digest-1",
	})
	if err != nil {
		t.Fatalf("complete lint-1: %v", err)
	}
	if state.LintAttempts != 1 || state.LastLintDigest != "digest-1" {
		t.Fatalf("expected lint_attempts=1, got %+v", state)
	}

	// New commit rev-2 must NOT reset lint_attempts.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "lint-2",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-2",
		PID:       102,
	}); err != nil {
		t.Fatalf("acquire lint-2 on rev-2: %v", err)
	}
	state, err = s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "lint-2",
		ExpectedRevision: "rev-2",
		Status:           sqlitestore.HarnessRoundStatusLintFail,
		LintDigest:       "digest-2",
	})
	if err != nil {
		t.Fatalf("complete lint-2: %v", err)
	}
	if state.LintAttempts != 2 {
		t.Fatalf("expected lint_attempts=2 persisted across rev-2, got %+v", state)
	}

	// Even a 3rd lint fail caps lint_attempts at 2.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "lint-3",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-3",
		PID:       103,
	}); err != nil {
		t.Fatalf("acquire lint-3: %v", err)
	}
	state, err = s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "lint-3",
		ExpectedRevision: "rev-3",
		Status:           sqlitestore.HarnessRoundStatusLintFail,
	})
	if err != nil {
		t.Fatalf("complete lint-3: %v", err)
	}
	if state.LintAttempts != 2 {
		t.Fatalf("expected lint_attempts capped at 2, got %d", state.LintAttempts)
	}

	// QA fail 1 -> qa_fail_count=1, escalation_locked=false.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "qa-1",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-3",
		PID:       201,
	}); err != nil {
		t.Fatalf("acquire qa-1: %v", err)
	}
	state, err = s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "qa-1",
		ExpectedRevision: "rev-3",
		Status:           sqlitestore.HarnessRoundStatusQAFail,
		Summary:          "missing edge case",
		Findings: []sqlitestore.HarnessReviewFinding{
			{ID: "F-1", Severity: "HIGH", Tier: "TIER_B", Title: "Edge case"},
		},
	})
	if err != nil {
		t.Fatalf("complete qa-1: %v", err)
	}
	if state.QAFailCount != 1 || state.EscalationLocked {
		t.Fatalf("expected qa_fail_count=1 and escalation_locked=false, got %+v", state)
	}

	// QA fail 2 -> qa_fail_count=2, escalation_locked=true (Escalation Cap = 2).
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "qa-2",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-4",
		PID:       202,
	}); err != nil {
		t.Fatalf("acquire qa-2: %v", err)
	}
	state, err = s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "qa-2",
		ExpectedRevision: "rev-4",
		Status:           sqlitestore.HarnessRoundStatusQAFail,
		Summary:          "still failing",
	})
	if err != nil {
		t.Fatalf("complete qa-2: %v", err)
	}
	if state.QAFailCount != 2 || !state.EscalationLocked {
		t.Fatalf("expected qa_fail_count=2 and escalation_locked=true, got %+v", state)
	}

	snap, err := s.GetHarnessReviewSnapshot(ctx, sessionID)
	if err != nil {
		t.Fatalf("get snapshot: %v", err)
	}
	if snap.State.CurrentRevision != "rev-4" || !snap.State.EscalationLocked || snap.State.LintAttempts != 2 {
		t.Fatalf("unexpected snapshot state: %+v", snap.State)
	}
	if len(snap.Rounds) != 5 {
		t.Fatalf("expected 5 rounds in snapshot, got %d", len(snap.Rounds))
	}
	if len(snap.Rounds[3].Findings) != 1 || snap.Rounds[3].Findings[0].ID != "F-1" {
		t.Fatalf("expected persisted finding F-1 on qa-1 round, got %+v", snap.Rounds[3].Findings)
	}
}
