package store_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func seedHarnessReviewSession(t *testing.T, s *sqlitestore.Store, projectID string) domain.SessionID {
	t.Helper()
	seedProject(t, s, projectID)
	rec := sampleRecord(projectID)
	rec.Metadata.WorkspacePath = t.TempDir()
	created, err := s.CreateSession(context.Background(), rec)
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

	// Tier 2: PROJECT changes provider to anthropic with model + fallbacks; must NOT inherit effort from APP's openai provider.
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
	if resolved.ScopeType != sqlitestore.HarnessRoleScopeProject || resolved.Provider != "anthropic" || resolved.Model != "claude-sonnet-4-5" || resolved.Effort != "" {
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

func TestHarnessRoleConfigProviderChangeClearsModelAndEffort(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	// APP: codex with explicit model & effort
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-6-luna",
		Effort:    "medium",
	}); err != nil {
		t.Fatalf("upsert APP role config: %v", err)
	}

	// PROJECT switches provider to agy with empty model/effort -> must clear codex model/effort
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject,
		ScopeID:   "proj-switch",
		Role:      "EXECUTOR",
		Provider:  "agy",
		Model:     "",
		Effort:    "",
	}); err != nil {
		t.Fatalf("upsert PROJECT role config: %v", err)
	}
	resolved, err := s.ResolveRoleConfig(ctx, "proj-switch", "sess-switch", "EXECUTOR")
	if err != nil {
		t.Fatalf("resolve PROJECT switch: %v", err)
	}
	if resolved.Provider != "agy" || resolved.Model != "" || resolved.Effort != "" {
		t.Fatalf("expected agy with cleared model/effort, got %+v", resolved)
	}

	// SESSION switches back to codex with empty model/effort -> clears anything inherited
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeSession,
		ScopeID:   "sess-switch",
		Role:      "EXECUTOR",
		Provider:  "codex",
	}); err != nil {
		t.Fatalf("upsert SESSION switch: %v", err)
	}
	resolved, err = s.ResolveRoleConfig(ctx, "proj-switch", "sess-switch", "EXECUTOR")
	if err != nil {
		t.Fatalf("resolve SESSION switch: %v", err)
	}
	if resolved.Provider != "codex" || resolved.Model != "" || resolved.Effort != "" {
		t.Fatalf("expected codex with cleared model/effort, got %+v", resolved)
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
	if state.NeedsYouReason != "unused var x" {
		t.Fatalf("expected failed check in the Board reason, got %q", state.NeedsYouReason)
	}

	// Same revision rev-1 across restarts must NOT reset lint_attempts.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "lint-2",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
		PID:       102,
	}); err != nil {
		t.Fatalf("acquire lint-2 on rev-1: %v", err)
	}
	state, err = s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "lint-2",
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusLintFail,
		LintDigest:       "digest-2",
	})
	if err != nil {
		t.Fatalf("complete lint-2: %v", err)
	}
	if state.LintAttempts != 2 {
		t.Fatalf("expected lint_attempts=2 persisted across rev-1, got %+v", state)
	}

	// Even a 3rd lint fail on same revision caps lint_attempts at 2.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "lint-3",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
		PID:       103,
	}); err != nil {
		t.Fatalf("acquire lint-3: %v", err)
	}
	state, err = s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "lint-3",
		ExpectedRevision: "rev-1",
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
		Revision:  "rev-1",
		PID:       201,
	}); err != nil {
		t.Fatalf("acquire qa-1: %v", err)
	}
	state, err = s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "qa-1",
		ExpectedRevision: "rev-1",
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
	if snap.State.CurrentRevision != "rev-4" || !snap.State.EscalationLocked || snap.State.LintAttempts != 0 {
		t.Fatalf("unexpected snapshot state: %+v", snap.State)
	}
	if len(snap.Rounds) != 5 {
		t.Fatalf("expected 5 rounds in snapshot, got %d", len(snap.Rounds))
	}
	if len(snap.Rounds[3].Findings) != 1 || snap.Rounds[3].Findings[0].ID != "F-1" {
		t.Fatalf("expected persisted finding F-1 on qa-1 round, got %+v", snap.Rounds[3].Findings)
	}
}

func TestHarnessGrantApprovalLocksRoleConfigsBaseRevisionAndEmitsCDC(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sessionID := seedHarnessReviewSession(t, s, "proj-grant-lock")

	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject,
		ScopeID:   "proj-grant-lock",
		Role:      "EXECUTOR",
		Provider:  "openai",
		Model:     "gpt-5.4",
		Effort:    "high",
		Fallbacks: []string{"anthropic/claude-sonnet-4-5"},
	}); err != nil {
		t.Fatalf("upsert executor role config: %v", err)
	}
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject,
		ScopeID:   "proj-grant-lock",
		Role:      "TESTER",
		Provider:  "anthropic",
		Model:     "claude-sonnet-4-5",
		Effort:    "medium",
	}); err != nil {
		t.Fatalf("upsert tester role config: %v", err)
	}

	seqBefore, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	if _, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sessionID,
		Scope:     "backend/internal/storage/sqlite/store",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-08-A01",
		Phase:     sqlitestore.HarnessPhase2,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}

	approved, err := s.ApproveHarnessGrantWithBaseRevision(ctx, sessionID, "approved M2", "sha-base-123")
	if err != nil {
		t.Fatalf("approve grant: %v", err)
	}
	if approved.BaseRevision != "sha-base-123" {
		t.Fatalf("expected baseRevision sha-base-123, got %q", approved.BaseRevision)
	}
	if approved.LockedRoleConfigs["EXECUTOR"].Provider != "openai" ||
		approved.LockedRoleConfigs["EXECUTOR"].Model != "gpt-5.4" ||
		approved.LockedRoleConfigs["EXECUTOR"].Effort != "high" ||
		len(approved.LockedRoleConfigs["EXECUTOR"].Fallbacks) != 1 {
		t.Fatalf("unexpected locked EXECUTOR config: %+v", approved.LockedRoleConfigs["EXECUTOR"])
	}
	if approved.LockedRoleConfigs["TESTER"].Provider != "anthropic" ||
		approved.LockedRoleConfigs["TESTER"].Model != "claude-sonnet-4-5" {
		t.Fatalf("unexpected locked TESTER config: %+v", approved.LockedRoleConfigs["TESTER"])
	}

	events, err := s.EventsAfter(ctx, seqBefore, 20)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	var grantEvents int
	for _, ev := range events {
		if string(ev.Type) == sqlitestore.ChangeLogEventHarnessGrantUpdated && ev.SessionID == string(sessionID) {
			grantEvents++
		}
	}
	if grantEvents < 2 {
		t.Fatalf("expected at least 2 harness_grant_updated CDC events, got %d", grantEvents)
	}
}

func TestHarnessReviewStageLocksCoalesceMarkStaleNeedsYouAndProjectCommands(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sessionID := seedHarnessReviewSession(t, s, "proj-m2-guards")

	if err := s.SetProjectHarnessCommands(ctx, "proj-m2-guards", "go vet ./...", "go test ./..."); err != nil {
		t.Fatalf("set project harness commands: %v", err)
	}
	lintCmd, testCmd, err := s.GetProjectHarnessCommands(ctx, "proj-m2-guards")
	if err != nil {
		t.Fatalf("get project harness commands: %v", err)
	}
	if lintCmd != "go vet ./..." || testCmd != "go test ./..." {
		t.Fatalf("unexpected project commands: lint=%q test=%q", lintCmd, testCmd)
	}

	startedAt := time.Now().UTC().Truncate(time.Millisecond)
	round, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:    sessionID,
		RunID:        "run-m2-1",
		Stage:        sqlitestore.HarnessStageLint,
		Revision:     "rev-1",
		PID:          5150,
		PIDStartedAt: &startedAt,
		LintCmd:      lintCmd,
		TestCmd:      testCmd,
	})
	if err != nil {
		t.Fatalf("acquire run-m2-1: %v", err)
	}

	// Duplicate trigger with CoalesceDuplicate=true returns existing active round.
	coalesced, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:         sessionID,
		RunID:             "run-m2-1",
		Stage:             sqlitestore.HarnessStageLint,
		Revision:          "rev-1",
		CoalesceDuplicate: true,
	})
	if err != nil {
		t.Fatalf("coalesce duplicate trigger: %v", err)
	}
	if coalesced.ID != round.ID {
		t.Fatalf("expected coalesced round %s, got %s", round.ID, coalesced.ID)
	}

	// Transition LINT -> QA under the same active_run_id lock.
	state, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:        sessionID,
		RunID:            "run-m2-1",
		NextStage:        sqlitestore.HarnessStageQA,
		ExpectedRevision: "rev-1",
		PID:              5151,
	})
	if err != nil {
		t.Fatalf("transition LINT -> QA: %v", err)
	}
	if state.ActiveRunID != "run-m2-1" || state.ActiveStage != sqlitestore.HarnessStageQA || state.ActivePID != 5151 || state.ActivePIDStartedAt == nil {
		t.Fatalf("unexpected state after stage transition: %+v", state)
	}

	// Complete QA_PASS.
	state, err = s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "run-m2-1",
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "all checks pass",
	})
	if err != nil {
		t.Fatalf("complete QA_PASS: %v", err)
	}
	if state.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass || state.QAFailCount != 0 {
		t.Fatalf("expected QA_PASS with qaFailCount=0, got %+v", state)
	}

	// MarkStale clears QA_PASS -> STALE without incrementing qa_fail_count.
	seqBeforeStale, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq before stale: %v", err)
	}
	staleState, err := s.MarkStale(ctx, sessionID, "rev-2", "worktree modified after QA_PASS")
	if err != nil {
		t.Fatalf("mark stale: %v", err)
	}
	if staleState.ReviewStatus != sqlitestore.HarnessReviewStatusStale ||
		staleState.CurrentRevision != "rev-2" ||
		staleState.StaleReason != "worktree modified after QA_PASS" ||
		staleState.QAFailCount != 0 {
		t.Fatalf("unexpected stale state: %+v", staleState)
	}

	// MarkNeedsYou sets NEEDS_YOU with violatingFiles without incrementing qa_fail_count.
	needsYouState, err := s.MarkNeedsYou(ctx, sessionID, "scope violation", []string{"backend/outside.go"})
	if err != nil {
		t.Fatalf("mark needs you: %v", err)
	}
	if needsYouState.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou ||
		needsYouState.NeedsYouReason != "scope violation" ||
		len(needsYouState.ViolatingFiles) != 1 ||
		needsYouState.ViolatingFiles[0] != "backend/outside.go" ||
		needsYouState.QAFailCount != 0 {
		t.Fatalf("unexpected needs_you state: %+v", needsYouState)
	}

	events, err := s.EventsAfter(ctx, seqBeforeStale, 20)
	if err != nil {
		t.Fatalf("events after stale: %v", err)
	}
	var reviewEvents int
	for _, ev := range events {
		if string(ev.Type) == sqlitestore.ChangeLogEventHarnessReviewUpdated && ev.SessionID == string(sessionID) {
			reviewEvents++
		}
	}
	if reviewEvents < 2 {
		t.Fatalf("expected at least 2 harness_review_updated CDC events, got %d", reviewEvents)
	}
}

func TestHarnessReviewCoalesceAcrossAnyStageAndStaleRelease(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sessionID := seedHarnessReviewSession(t, s, "proj-coalesce-stale")

	// Start run in LINT, transition to QA, then FIX, keeping same active_run_id.
	r1, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "run-single-lock",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	})
	if err != nil {
		t.Fatalf("acquire run: %v", err)
	}

	if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sessionID,
		RunID:                "run-single-lock",
		NextStage:            sqlitestore.HarnessStageQA,
		ExpectedRevision:     "rev-1",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusPass,
		PreviousRoundSummary: "lint ok",
	}); err != nil {
		t.Fatalf("transition LINT -> QA: %v", err)
	}

	// CoalesceDuplicate during QA must return active round with same RunID without opening a new run.
	coalescedQA, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:         sessionID,
		RunID:             "run-dup-qa",
		Stage:             sqlitestore.HarnessStageLint,
		Revision:          "rev-1",
		CoalesceDuplicate: true,
	})
	if err != nil {
		t.Fatalf("coalesce during QA: %v", err)
	}
	if coalescedQA.RunID != r1.RunID || coalescedQA.Stage != sqlitestore.HarnessStageQA {
		t.Fatalf("expected coalesced QA round on %s, got %+v", r1.RunID, coalescedQA)
	}

	// Transition QA -> FIX with QA_FAIL finding; qa_fail_count becomes 1.
	if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sessionID,
		RunID:                "run-single-lock",
		NextStage:            sqlitestore.HarnessStageFix,
		ExpectedRevision:     "rev-1",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusQAFail,
		PreviousRoundSummary: "missing guard",
		PreviousFindings: []sqlitestore.HarnessReviewFinding{
			{ID: "F-1", Severity: "major", Title: "Guard missing"},
		},
	}); err != nil {
		t.Fatalf("transition QA -> FIX: %v", err)
	}

	// CoalesceDuplicate during FIX must still return same RunID.
	coalescedFix, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:         sessionID,
		RunID:             "run-dup-fix",
		Stage:             sqlitestore.HarnessStageLint,
		Revision:          "rev-2",
		CoalesceDuplicate: true,
	})
	if err != nil {
		t.Fatalf("coalesce during FIX: %v", err)
	}
	if coalescedFix.RunID != r1.RunID {
		t.Fatalf("expected coalesced FIX runID %s, got %s", r1.RunID, coalescedFix.RunID)
	}

	// Transition FIX -> LINT -> QA on rev-2.
	if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:   sessionID,
		RunID:       "run-single-lock",
		NextStage:   sqlitestore.HarnessStageLint,
		NewRevision: "rev-2",
	}); err != nil {
		t.Fatalf("transition FIX -> LINT: %v", err)
	}
	if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sessionID,
		RunID:                "run-single-lock",
		NextStage:            sqlitestore.HarnessStageQA,
		ExpectedRevision:     "rev-2",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusPass,
		PreviousRoundSummary: "lint ok",
	}); err != nil {
		t.Fatalf("transition LINT -> QA on rev-2: %v", err)
	}

	// MarkStale during QA_REVIEW; late CompleteHarnessRun must be rejected with ErrHarnessStaleRun.
	if _, err := s.MarkStale(ctx, sessionID, "rev-3", "worktree edited during QA"); err != nil {
		t.Fatalf("mark stale: %v", err)
	}
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "run-single-lock",
		ExpectedRevision: "rev-3",
		Status:           sqlitestore.HarnessRoundStatusPass,
	}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun for late verdict on STALE run, got %v", err)
	}

	// ReleaseStaleHarnessRun unlocks active_run_id while keeping STALE, qa_fail_count=1, and old findings.
	released, err := s.ReleaseStaleHarnessRun(ctx, sessionID, "run-single-lock")
	if err != nil {
		t.Fatalf("release stale run: %v", err)
	}
	if released.ActiveRunID != "" || released.ActiveStage != sqlitestore.HarnessStageIdle ||
		released.ReviewStatus != sqlitestore.HarnessReviewStatusStale || released.QAFailCount != 1 {
		t.Fatalf("unexpected state after ReleaseStaleHarnessRun: %+v", released)
	}

	snap, err := s.GetHarnessReviewSnapshot(ctx, sessionID)
	if err != nil {
		t.Fatalf("get snapshot: %v", err)
	}
	if len(snap.Rounds) != 4 || len(snap.Rounds[1].Findings) != 1 || snap.Rounds[1].Findings[0].ID != "F-1" {
		t.Fatalf("expected old findings preserved in history, got %+v", snap.Rounds)
	}
}

func TestHarnessReviewReconcileWithState_KeepsLockWhenPIDZeroNotConfirmedStopped(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sid := seedHarnessReviewSession(t, s, "proj-reconcile-state")

	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-qa-nopid",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-1",
		PID:       0,
	}); err != nil {
		t.Fatalf("acquire run: %v", err)
	}

	var seenState sqlitestore.HarnessReviewState
	reconciled, err := s.ReconcileInterruptedHarnessRunsWithStartTime(ctx, func(state sqlitestore.HarnessReviewState) (bool, string) {
		seenState = state
		return false, "QA chat handle still active"
	})
	if err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	if len(reconciled) != 0 {
		t.Fatalf("expected 0 reconciled sessions when not confirmed stopped, got %v", reconciled)
	}
	if seenState.ActiveRunID != "run-qa-nopid" || seenState.ActiveStage != sqlitestore.HarnessStageQA {
		t.Fatalf("expected full HarnessReviewState passed to confirmStopped, got %+v", seenState)
	}

	snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("get snapshot: %v", err)
	}
	if snap.State.ActiveRunID != "run-qa-nopid" || snap.State.NeedsYouReason != "QA chat handle still active" {
		t.Fatalf("expected lock kept and needsYouReason recorded, got %+v", snap.State)
	}

	// Now confirm stopped -> lock is cleared and needsYouReason is cleared.
	reconciled, err = s.ReconcileInterruptedHarnessRunsWithStartTime(ctx, func(state sqlitestore.HarnessReviewState) (bool, string) {
		return true, ""
	})
	if err != nil {
		t.Fatalf("reconcile second pass: %v", err)
	}
	if len(reconciled) != 1 || reconciled[0] != sid {
		t.Fatalf("expected %s reconciled, got %v", sid, reconciled)
	}
	snap, err = s.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("get snapshot after unlock: %v", err)
	}
	if snap.State.ActiveRunID != "" || snap.State.NeedsYouReason != "" {
		t.Fatalf("expected lock and needsYouReason cleared, got %+v", snap.State)
	}
}

func TestHarnessReviewUpdateActiveHarnessRuntime(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sid := seedHarnessReviewSession(t, s, "proj-runtime-handles")

	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-rt-1",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-rt-1",
	}); err != nil {
		t.Fatalf("acquire run: %v", err)
	}

	if err := s.UpdateActiveHarnessRuntime(ctx, sid, "run-rt-1", "handle-abc", "launch-xyz", "rev-sess-9"); err != nil {
		t.Fatalf("update active harness runtime: %v", err)
	}

	snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("get snapshot: %v", err)
	}
	if snap.State.ActiveReviewerHandle != "handle-abc" ||
		snap.State.ActiveLaunchID != "launch-xyz" ||
		snap.State.ActiveReviewSessionID != "rev-sess-9" {
		t.Fatalf("expected persisted runtime handles, got %+v", snap.State)
	}

	if err := s.UpdateActiveHarnessRuntime(ctx, sid, "wrong-run", "h", "l", "r"); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun for mismatched runID, got %v", err)
	}

	state, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sid,
		RunID:                "run-rt-1",
		NextStage:            sqlitestore.HarnessStageFix,
		ExpectedRevision:     "rev-rt-1",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusQAFail,
		PreviousRoundSummary: "qa failed",
	})
	if err != nil {
		t.Fatalf("transition to FIX: %v", err)
	}
	if state.ActiveRunID != "run-rt-1" || state.ActiveStage != sqlitestore.HarnessStageFix || state.ReviewStatus != sqlitestore.HarnessReviewStatusExecutorFix {
		t.Fatalf("expected locked FIX state, got %+v", state)
	}
	if state.ActiveReviewerHandle != "" || state.ActiveLaunchID != "" || state.ActiveReviewSessionID != "" {
		t.Fatalf("expected runtime handles cleared on stage transition, got %+v", state)
	}
}

func TestHarnessReviewQARoundIdempotencyConflictAndLateRejection(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sid := seedHarnessReviewSession(t, s, "proj-qa-verdict-race")

	round, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-vr-1",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-vr-1",
	})
	if err != nil {
		t.Fatalf("acquire run: %v", err)
	}

	snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("get snapshot: %v", err)
	}
	if snap.State.ActiveQARoundID != round.ID {
		t.Fatalf("expected ActiveQARoundID=%s, got %q", round.ID, snap.State.ActiveQARoundID)
	}

	findings := []sqlitestore.HarnessReviewFinding{
		{ID: "F-1", Severity: "HIGH", Tier: "TIER_B", Title: "Missing nil check"},
	}

	// Two rapid concurrent identical submits must keep qa_fail_count == 1 and succeed idempotently.
	var (
		wg        sync.WaitGroup
		mu        sync.Mutex
		results   []sqlitestore.HarnessReviewState
		submitErr []error
	)
	start := make(chan struct{})
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			st, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
				SessionID:        sid,
				RunID:            "run-vr-1",
				QARoundID:        round.ID,
				ExpectedRevision: "rev-vr-1",
				Status:           sqlitestore.HarnessRoundStatusQAFail,
				Summary:          "nil check missing",
				Findings:         findings,
			})
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				submitErr = append(submitErr, err)
			} else {
				results = append(results, st)
			}
		}()
	}
	close(start)
	wg.Wait()

	if len(submitErr) != 0 {
		t.Fatalf("expected both identical submits to succeed idempotently, got errors: %v", submitErr)
	}
	if len(results) != 2 {
		t.Fatalf("expected 2 results, got %d", len(results))
	}
	for i, st := range results {
		if st.QAFailCount != 1 || st.ReviewStatus != sqlitestore.HarnessReviewStatusQAFail {
			t.Fatalf("result %d: expected qaFailCount=1 and QA_FAIL, got %+v", i, st)
		}
	}

	// Conflicting verdict on the same QARoundID must fail with ErrHarnessVerdictConflict.
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-vr-1",
		QARoundID:        round.ID,
		ExpectedRevision: "rev-vr-1",
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "actually passed",
	}); !errors.Is(err, sqlitestore.ErrHarnessVerdictConflict) {
		t.Fatalf("expected ErrHarnessVerdictConflict for conflicting status, got %v", err)
	}

	// Conflicting findings on the same QARoundID must fail with ErrHarnessVerdictConflict.
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-vr-1",
		QARoundID:        round.ID,
		ExpectedRevision: "rev-vr-1",
		Status:           sqlitestore.HarnessRoundStatusQAFail,
		Summary:          "nil check missing",
		Findings: []sqlitestore.HarnessReviewFinding{
			{ID: "F-2", Severity: "LOW", Tier: "TIER_A", Title: "Different finding"},
		},
	}); !errors.Is(err, sqlitestore.ErrHarnessVerdictConflict) {
		t.Fatalf("expected ErrHarnessVerdictConflict for conflicting findings, got %v", err)
	}

	// Start a new QA round on rev-vr-2; late verdict for closed round 1 must fail with ErrHarnessStaleRun.
	round2, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-vr-2",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-vr-2",
	})
	if err != nil {
		t.Fatalf("acquire run-vr-2: %v", err)
	}
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-vr-1",
		QARoundID:        round.ID,
		ExpectedRevision: "rev-vr-1",
		Status:           sqlitestore.HarnessRoundStatusQAFail,
		Summary:          "nil check missing",
		Findings:         findings,
	}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun for late verdict while run-vr-2 active, got %v", err)
	}

	// TransitionHarnessStage with QARoundID must also be idempotent on replay and reject conflict.
	trState, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sid,
		RunID:                "run-vr-2",
		QARoundID:            round2.ID,
		NextStage:            sqlitestore.HarnessStageFix,
		ExpectedRevision:     "rev-vr-2",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusQAFail,
		PreviousRoundSummary: "still failing",
		PreviousFindings:     findings,
	})
	if err != nil {
		t.Fatalf("transition QA -> FIX: %v", err)
	}
	if trState.QAFailCount != 2 || trState.ActiveQARoundID != "" {
		t.Fatalf("expected qaFailCount=2 and empty ActiveQARoundID in FIX, got %+v", trState)
	}
	replayedTr, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sid,
		RunID:                "run-vr-2",
		QARoundID:            round2.ID,
		NextStage:            sqlitestore.HarnessStageFix,
		ExpectedRevision:     "rev-vr-2",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusQAFail,
		PreviousRoundSummary: "still failing",
		PreviousFindings:     findings,
	})
	if err != nil {
		t.Fatalf("replay transition QA -> FIX: %v", err)
	}
	if replayedTr.QAFailCount != 2 {
		t.Fatalf("expected qaFailCount to remain 2 on transition replay, got %d", replayedTr.QAFailCount)
	}
	if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sid,
		RunID:                "run-vr-2",
		QARoundID:            round2.ID,
		NextStage:            sqlitestore.HarnessStageFix,
		ExpectedRevision:     "rev-vr-2",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusPass,
		PreviousRoundSummary: "conflict",
	}); !errors.Is(err, sqlitestore.ErrHarnessVerdictConflict) {
		t.Fatalf("expected ErrHarnessVerdictConflict on conflicting transition, got %v", err)
	}
}

func TestHarnessReviewKeepLockAndReleaseHarnessRunLock(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sid := seedHarnessReviewSession(t, s, "proj-keep-lock")

	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-kl-1",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-kl-1",
		PID:       7777,
	}); err != nil {
		t.Fatalf("acquire run-kl-1: %v", err)
	}
	if err := s.UpdateActiveHarnessRuntime(ctx, sid, "run-kl-1", "handle-kl", "launch-kl", "rev-sess-kl"); err != nil {
		t.Fatalf("update runtime handles: %v", err)
	}

	// MarkStaleKeepLock must set STALE while preserving lock and runtime handles.
	staleState, err := s.MarkStaleKeepLock(ctx, sid, "run-kl-1", "rev-kl-2", "revision drifted during QA")
	if err != nil {
		t.Fatalf("MarkStaleKeepLock: %v", err)
	}
	if staleState.ReviewStatus != sqlitestore.HarnessReviewStatusStale ||
		staleState.ActiveRunID != "run-kl-1" ||
		staleState.ActiveReviewerHandle != "handle-kl" ||
		staleState.ActiveLaunchID != "launch-kl" ||
		staleState.ActiveReviewSessionID != "rev-sess-kl" ||
		staleState.ActivePID != 7777 {
		t.Fatalf("expected STALE with lock and handles preserved, got %+v", staleState)
	}

	// MarkNeedsYouKeepLock must set NEEDS_YOU while preserving lock and runtime handles.
	needsYouState, err := s.MarkNeedsYouKeepLock(ctx, sid, "run-kl-1", "worktree missing", []string{"a.go"})
	if err != nil {
		t.Fatalf("MarkNeedsYouKeepLock: %v", err)
	}
	if needsYouState.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou ||
		needsYouState.NeedsYouReason != "worktree missing" ||
		needsYouState.ActiveRunID != "run-kl-1" ||
		needsYouState.ActiveReviewerHandle != "handle-kl" ||
		len(needsYouState.ViolatingFiles) != 1 {
		t.Fatalf("expected NEEDS_YOU with lock and handles preserved, got %+v", needsYouState)
	}

	// ReleaseHarnessRunLock with wrong runID must be a no-op and keep run-kl-1 locked.
	unchanged, err := s.ReleaseHarnessRunLock(ctx, sid, "wrong-run")
	if err != nil {
		t.Fatalf("ReleaseHarnessRunLock wrong-run: %v", err)
	}
	if unchanged.ActiveRunID != "run-kl-1" || unchanged.ActiveReviewerHandle != "handle-kl" {
		t.Fatalf("expected lock untouched for wrong runID, got %+v", unchanged)
	}

	// ReleaseHarnessRunLock with exact runID clears lock and handles while preserving NEEDS_YOU.
	released, err := s.ReleaseHarnessRunLock(ctx, sid, "run-kl-1")
	if err != nil {
		t.Fatalf("ReleaseHarnessRunLock run-kl-1: %v", err)
	}
	if released.ActiveRunID != "" ||
		released.ActivePID != 0 ||
		released.ActiveReviewerHandle != "" ||
		released.ActiveLaunchID != "" ||
		released.ActiveReviewSessionID != "" ||
		released.ActiveStage != sqlitestore.HarnessStageIdle ||
		released.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou {
		t.Fatalf("expected lock and handles released while preserving NEEDS_YOU, got %+v", released)
	}
}

func TestHarnessReviewBlocksVerdictResubmissionWhenNeedsYou(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sid := seedHarnessReviewSession(t, s, "proj-needs-you-block")

	round, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-ny-1",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-ny-1",
	})
	if err != nil {
		t.Fatalf("acquire run-ny-1: %v", err)
	}

	if _, err := s.MarkNeedsYouKeepLock(ctx, sid, "run-ny-1", "scope violation", []string{"outside.go"}); err != nil {
		t.Fatalf("MarkNeedsYouKeepLock: %v", err)
	}

	// round.Status == RUNNING + NEEDS_YOU must reject both TransitionHarnessStage and CompleteHarnessRun.
	if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:           sid,
		RunID:               "run-ny-1",
		QARoundID:           round.ID,
		ExpectedRevision:    "rev-ny-1",
		NextStage:           sqlitestore.HarnessStageFix,
		PreviousRoundStatus: sqlitestore.HarnessRoundStatusQAFail,
	}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun from TransitionHarnessStage, got %v", err)
	}
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-ny-1",
		QARoundID:        round.ID,
		ExpectedRevision: "rev-ny-1",
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "late pass",
	}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun from CompleteHarnessRun (qaRoundID), got %v", err)
	}
	// CompleteHarnessRun else branch (no QARoundID) must also reject NEEDS_YOU.
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-ny-1",
		ExpectedRevision: "rev-ny-1",
		Status:           sqlitestore.HarnessRoundStatusPass,
	}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun from CompleteHarnessRun (no qaRoundID), got %v", err)
	}

	// round.Status != RUNNING + NEEDS_YOU must also reject replay in checkQARoundVerdictTx.
	sid2 := seedHarnessReviewSession(t, s, "proj-needs-you-replay")
	round2, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid2,
		RunID:     "run-ny-2",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-ny-2",
	})
	if err != nil {
		t.Fatalf("acquire run-ny-2: %v", err)
	}
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid2,
		RunID:            "run-ny-2",
		QARoundID:        round2.ID,
		ExpectedRevision: "rev-ny-2",
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "passed",
	}); err != nil {
		t.Fatalf("complete run-ny-2: %v", err)
	}
	if _, err := s.MarkNeedsYou(ctx, sid2, "post-pass violation", nil); err != nil {
		t.Fatalf("MarkNeedsYou: %v", err)
	}
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid2,
		RunID:            "run-ny-2",
		QARoundID:        round2.ID,
		ExpectedRevision: "rev-ny-2",
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "passed",
	}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
		t.Fatalf("expected ErrHarnessStaleRun on replay after NEEDS_YOU, got %v", err)
	}
}

func TestHarnessReviewReconcileDoesNotBlockConcurrentQAPass(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sidA := seedHarnessReviewSession(t, s, "proj-reconcile-a")
	sidB := seedHarnessReviewSession(t, s, "proj-reconcile-b")

	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sidA,
		RunID:     "run-rec-a",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  "rev-a",
		PID:       11111,
	}); err != nil {
		t.Fatalf("acquire sidA: %v", err)
	}

	inConfirm := make(chan struct{})
	releaseConfirm := make(chan struct{})
	reconcileDone := make(chan struct{})
	var (
		reconciled   []domain.SessionID
		reconcileErr error
	)

	go func() {
		defer close(reconcileDone)
		reconciled, reconcileErr = s.ReconcileInterruptedHarnessRunsWithStartTime(ctx, func(state sqlitestore.HarnessReviewState) (bool, string) {
			if state.SessionID == sidA {
				close(inConfirm)
				<-releaseConfirm
			}
			return true, ""
		})
	}()

	select {
	case <-inConfirm:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for confirmStopped")
	}

	// While session A is waiting inside confirmStopped, session B must acquire and complete QA_PASS without blocking.
	type bResult struct {
		state sqlitestore.HarnessReviewState
		err   error
	}
	bDone := make(chan bResult, 1)
	go func() {
		roundB, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sidB,
			RunID:     "run-rec-b",
			Stage:     sqlitestore.HarnessStageQA,
			Revision:  "rev-b",
		})
		if err != nil {
			bDone <- bResult{err: err}
			return
		}
		st, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
			SessionID:        sidB,
			RunID:            "run-rec-b",
			QARoundID:        roundB.ID,
			ExpectedRevision: "rev-b",
			Status:           sqlitestore.HarnessRoundStatusPass,
			Summary:          "all checks passed",
		})
		bDone <- bResult{state: st, err: err}
	}()

	select {
	case res := <-bDone:
		if res.err != nil {
			close(releaseConfirm)
			t.Fatalf("session B concurrent QA_PASS failed: %v", res.err)
		}
		if res.state.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass || res.state.ActiveRunID != "" {
			close(releaseConfirm)
			t.Fatalf("expected session B QA_PASS with lock released, got %+v", res.state)
		}
	case <-time.After(5 * time.Second):
		close(releaseConfirm)
		t.Fatal("session B blocked while session A waited inside confirmStopped")
	}

	close(releaseConfirm)
	select {
	case <-reconcileDone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for reconcile completion")
	}
	if reconcileErr != nil {
		t.Fatalf("ReconcileInterruptedHarnessRunsWithStartTime: %v", reconcileErr)
	}
	if len(reconciled) != 1 || reconciled[0] != sidA {
		t.Fatalf("expected [%s] reconciled, got %v", sidA, reconciled)
	}
}

func TestHarnessReviewLintAcquireTransitionReconcileAndLateStaleVerdicts(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	sid := seedHarnessReviewSession(t, s, "proj-lint-reconcile-stale")

	if _, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sid,
		Scope:        "READ_ONLY",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-REVIEW-LINT-1",
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: "rev-1",
	}); err != nil {
		t.Fatalf("UpsertHarnessGrant: %v", err)
	}
	if _, err := s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", "rev-1"); err != nil {
		t.Fatalf("ApproveHarnessGrantWithBaseRevision: %v", err)
	}
	if _, claimed, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-1"); err != nil || !claimed {
		t.Fatalf("ClaimHarnessGrantQADispatch: claimed=%v err=%v", claimed, err)
	}

	// Acquire LINT: Grant moves to RUNNING, but qa_dispatch_status must remain WAKING (not REVIEW_STARTED).
	lintRound, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-lint-1",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
		PID:       8181,
	})
	if err != nil {
		t.Fatalf("AcquireHarnessRun(LINT): %v", err)
	}
	g, err := s.GetHarnessGrant(ctx, sid)
	if err != nil {
		t.Fatalf("GetHarnessGrant: %v", err)
	}
	if g.ApprovalStatus != sqlitestore.HarnessGrantRunning || g.QADispatchStatus != sqlitestore.HarnessQADispatchWaking || g.QADispatchOwner != "boot-1" {
		t.Fatalf("expected RUNNING + WAKING(boot-1) on LINT acquire, got %+v", g)
	}

	// Duplicate trigger without CoalesceDuplicate returns ErrHarnessRunBusy without corrupting Grant or rounds.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-lint-dup",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); !errors.Is(err, sqlitestore.ErrHarnessRunBusy) {
		t.Fatalf("expected ErrHarnessRunBusy on duplicate acquire, got %v", err)
	}
	// Duplicate trigger with CoalesceDuplicate returns existing LINT round.
	coalesced, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:         sid,
		RunID:             "run-lint-coalesce",
		Stage:             sqlitestore.HarnessStageLint,
		Revision:          "rev-1",
		CoalesceDuplicate: true,
	})
	if err != nil || coalesced.ID != lintRound.ID {
		t.Fatalf("expected coalesced round %s, got %+v err=%v", lintRound.ID, coalesced, err)
	}

	// Reconcile interrupted LINT run on boot-2 clears lock and preserves approved Grant for recovery.
	candidates, err := s.SnapshotActiveHarnessRuns(ctx)
	if err != nil || len(candidates) != 1 {
		t.Fatalf("SnapshotActiveHarnessRuns: %+v err=%v", candidates, err)
	}
	reconciled, err := s.ReconcileHarnessRunsSnapshot(ctx, candidates, func(st sqlitestore.HarnessReviewState) (bool, string) {
		return st.ActiveRunID == "run-lint-1" && st.ActiveStage == sqlitestore.HarnessStageLint, ""
	})
	if err != nil || len(reconciled) != 1 || reconciled[0] != sid {
		t.Fatalf("ReconcileHarnessRunsSnapshot: %v err=%v", reconciled, err)
	}

	// Reclaim in boot-2, acquire LINT run-2, then transition to QA -> marks REVIEW_STARTED.
	if _, ok, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-2"); err != nil || !ok {
		t.Fatalf("ClaimHarnessGrantQADispatch(boot-2): ok=%v err=%v", ok, err)
	}
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-lint-2",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); err != nil {
		t.Fatalf("AcquireHarnessRun(run-lint-2): %v", err)
	}
	qaState, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sid,
		RunID:                "run-lint-2",
		NextStage:            sqlitestore.HarnessStageQA,
		ExpectedRevision:     "rev-1",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusPass,
		PreviousRoundSummary: "lint ok",
	})
	if err != nil || qaState.ActiveQARoundID == "" {
		t.Fatalf("TransitionHarnessStage(QA): state=%+v err=%v", qaState, err)
	}
	g, err = s.GetHarnessGrant(ctx, sid)
	if err != nil {
		t.Fatalf("GetHarnessGrant after QA transition: %v", err)
	}
	if g.QADispatchStatus != sqlitestore.HarnessQADispatchReviewStarted || g.QADispatchOwner != "" {
		t.Fatalf("expected REVIEW_STARTED with cleared owner after QA transition, got %+v", g)
	}

	// Late stale verdicts (wrong runId, wrong qaRoundId, wrong expectedRevision) -> ErrHarnessStaleRun without corrupting state/counters/Grant.
	for _, tc := range []struct {
		name string
		in   sqlitestore.CompleteHarnessRunInput
	}{
		{
			name: "stale_run_id",
			in: sqlitestore.CompleteHarnessRunInput{
				SessionID:        sid,
				RunID:            "run-lint-1",
				QARoundID:        qaState.ActiveQARoundID,
				ExpectedRevision: "rev-1",
				Status:           sqlitestore.HarnessRoundStatusQAFail,
			},
		},
		{
			name: "stale_qa_round_id",
			in: sqlitestore.CompleteHarnessRunInput{
				SessionID:        sid,
				RunID:            "run-lint-2",
				QARoundID:        lintRound.ID,
				ExpectedRevision: "rev-1",
				Status:           sqlitestore.HarnessRoundStatusQAFail,
			},
		},
		{
			name: "stale_expected_revision",
			in: sqlitestore.CompleteHarnessRunInput{
				SessionID:        sid,
				RunID:            "run-lint-2",
				QARoundID:        qaState.ActiveQARoundID,
				ExpectedRevision: "rev-0",
				Status:           sqlitestore.HarnessRoundStatusPass,
			},
		},
	} {
		if _, err := s.CompleteHarnessRun(ctx, tc.in); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
			t.Fatalf("%s: expected ErrHarnessStaleRun, got %v", tc.name, err)
		}
	}

	snapAfterStale, err := s.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("GetHarnessReviewSnapshot: %v", err)
	}
	if snapAfterStale.State.ActiveRunID != "run-lint-2" ||
		snapAfterStale.State.ActiveStage != sqlitestore.HarnessStageQA ||
		snapAfterStale.State.QAFailCount != 0 ||
		snapAfterStale.State.LintAttempts != 0 {
		t.Fatalf("late stale verdicts corrupted state/counters: %+v", snapAfterStale.State)
	}

	// Valid verdict completes cleanly.
	doneState, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-lint-2",
		QARoundID:        qaState.ActiveQARoundID,
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "verified",
	})
	if err != nil || doneState.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("expected QA_PASS on valid verdict, got %+v err=%v", doneState, err)
	}
}

func TestHarnessReviewFencedPostQAChecks(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	t.Run("same revision newer QA_PASS round rejects late Round 1 checks without CDC", func(t *testing.T) {
		sid := seedHarnessReviewSession(t, s, "proj-fenced-same-rev")

		round1, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sid,
			RunID:     "run-r1",
			Stage:     sqlitestore.HarnessStageQA,
			Revision:  "rev-1",
		})
		if err != nil {
			t.Fatalf("acquire round 1: %v", err)
		}
		st1, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
			SessionID:        sid,
			RunID:            "run-r1",
			QARoundID:        round1.ID,
			ExpectedRevision: "rev-1",
			Status:           sqlitestore.HarnessRoundStatusPass,
			Summary:          "round 1 pass",
		})
		if err != nil || st1.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
			t.Fatalf("complete round 1: state=%+v err=%v", st1, err)
		}

		// Round 2 later runs and reaches QA_PASS on the exact same revision "rev-1".
		round2, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sid,
			RunID:     "run-r2",
			Stage:     sqlitestore.HarnessStageQA,
			Revision:  "rev-1",
		})
		if err != nil {
			t.Fatalf("acquire round 2: %v", err)
		}
		st2, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
			SessionID:        sid,
			RunID:            "run-r2",
			QARoundID:        round2.ID,
			ExpectedRevision: "rev-1",
			Status:           sqlitestore.HarnessRoundStatusPass,
			Summary:          "round 2 pass",
		})
		if err != nil || st2.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
			t.Fatalf("complete round 2: state=%+v err=%v", st2, err)
		}

		seqBefore, err := s.LatestSeq(ctx)
		if err != nil {
			t.Fatalf("latest seq: %v", err)
		}

		if _, err := s.MarkStaleIfMatches(ctx, sqlitestore.MarkStaleIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     "run-r1",
			ExpectedQARoundID: round1.ID,
			ExpectedRevision:  "rev-1",
			CurrentRevision:   "rev-dirty",
			Reason:            "late round 1 stale check",
		}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
			t.Fatalf("expected ErrHarnessStaleRun for late MarkStaleIfMatches, got %v", err)
		}

		if _, err := s.MarkNeedsYouIfMatches(ctx, sqlitestore.MarkNeedsYouIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     "run-r1",
			ExpectedQARoundID: round1.ID,
			ExpectedRevision:  "rev-1",
			Reason:            "late round 1 needs-you check",
			ViolatingFiles:    []string{"late.go"},
		}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
			t.Fatalf("expected ErrHarnessStaleRun for late MarkNeedsYouIfMatches, got %v", err)
		}

		// Round 2 QA_PASS state must remain intact and zero CDC events emitted.
		snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
		if err != nil {
			t.Fatalf("get snapshot: %v", err)
		}
		if snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass ||
			snap.State.CurrentRevision != "rev-1" ||
			snap.State.ActiveRunID != "" ||
			snap.State.StaleReason != "" ||
			snap.State.NeedsYouReason != "" {
			t.Fatalf("late round 1 checks mutated round 2 QA_PASS state: %+v", snap.State)
		}
		events, err := s.EventsAfter(ctx, seqBefore, 10)
		if err != nil {
			t.Fatalf("events after: %v", err)
		}
		if len(events) != 0 {
			t.Fatalf("expected 0 CDC events on rejected fenced checks, got %d", len(events))
		}

		// Matching Round 2 IDs must succeed.
		stale2, err := s.MarkStaleIfMatches(ctx, sqlitestore.MarkStaleIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     "run-r2",
			ExpectedQARoundID: round2.ID,
			ExpectedRevision:  "rev-1",
			CurrentRevision:   "rev-dirty",
			Reason:            "worktree modified after round 2 QA_PASS",
		})
		if err != nil {
			t.Fatalf("expected MarkStaleIfMatches for round 2 to succeed, got %v", err)
		}
		if stale2.ReviewStatus != sqlitestore.HarnessReviewStatusStale || stale2.CurrentRevision != "rev-dirty" {
			t.Fatalf("unexpected state after round 2 MarkStaleIfMatches: %+v", stale2)
		}
	})

	t.Run("active Round 2 rejects late Round 1 MarkStaleIfMatches and MarkNeedsYouIfMatches", func(t *testing.T) {
		sid := seedHarnessReviewSession(t, s, "proj-fenced-active-r2")

		round1, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sid,
			RunID:     "run-active-1",
			Stage:     sqlitestore.HarnessStageQA,
			Revision:  "rev-1",
		})
		if err != nil {
			t.Fatalf("acquire round 1: %v", err)
		}
		if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
			SessionID:        sid,
			RunID:            "run-active-1",
			QARoundID:        round1.ID,
			ExpectedRevision: "rev-1",
			Status:           sqlitestore.HarnessRoundStatusPass,
			Summary:          "round 1 pass",
		}); err != nil {
			t.Fatalf("complete round 1: %v", err)
		}

		// Round 2 is actively running on rev-1.
		if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sid,
			RunID:     "run-active-2",
			Stage:     sqlitestore.HarnessStageQA,
			Revision:  "rev-1",
		}); err != nil {
			t.Fatalf("acquire active round 2: %v", err)
		}

		seqBefore, err := s.LatestSeq(ctx)
		if err != nil {
			t.Fatalf("latest seq: %v", err)
		}

		if _, err := s.MarkStaleIfMatches(ctx, sqlitestore.MarkStaleIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     "run-active-1",
			ExpectedQARoundID: round1.ID,
			ExpectedRevision:  "rev-1",
			CurrentRevision:   "rev-dirty",
			Reason:            "late stale",
		}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
			t.Fatalf("expected ErrHarnessStaleRun while round 2 active, got %v", err)
		}
		if _, err := s.MarkNeedsYouIfMatches(ctx, sqlitestore.MarkNeedsYouIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     "run-active-1",
			ExpectedQARoundID: round1.ID,
			ExpectedRevision:  "rev-1",
			Reason:            "late needs you",
		}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
			t.Fatalf("expected ErrHarnessStaleRun while round 2 active, got %v", err)
		}

		snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
		if err != nil {
			t.Fatalf("get snapshot: %v", err)
		}
		if snap.State.ActiveRunID != "run-active-2" || snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAReview {
			t.Fatalf("expected active round 2 preserved, got %+v", snap.State)
		}
		events, err := s.EventsAfter(ctx, seqBefore, 10)
		if err != nil {
			t.Fatalf("events after: %v", err)
		}
		if len(events) != 0 {
			t.Fatalf("expected 0 CDC events while round 2 active, got %d", len(events))
		}
	})

	t.Run("matching MarkNeedsYouIfMatches transitions QA_PASS to NEEDS_YOU once", func(t *testing.T) {
		sid := seedHarnessReviewSession(t, s, "proj-fenced-needs-you")

		round1, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sid,
			RunID:     "run-ny-match",
			Stage:     sqlitestore.HarnessStageQA,
			Revision:  "rev-ny",
		})
		if err != nil {
			t.Fatalf("acquire: %v", err)
		}
		if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
			SessionID:        sid,
			RunID:            "run-ny-match",
			QARoundID:        round1.ID,
			ExpectedRevision: "rev-ny",
			Status:           sqlitestore.HarnessRoundStatusPass,
			Summary:          "pass",
		}); err != nil {
			t.Fatalf("complete: %v", err)
		}

		nyState, err := s.MarkNeedsYouIfMatches(ctx, sqlitestore.MarkNeedsYouIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     "run-ny-match",
			ExpectedQARoundID: round1.ID,
			ExpectedRevision:  "rev-ny",
			Reason:            "worktree unreadable",
			ViolatingFiles:    []string{"broken.go"},
		})
		if err != nil {
			t.Fatalf("MarkNeedsYouIfMatches: %v", err)
		}
		if nyState.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou ||
			nyState.NeedsYouReason != "worktree unreadable" ||
			len(nyState.ViolatingFiles) != 1 ||
			nyState.ViolatingFiles[0] != "broken.go" {
			t.Fatalf("unexpected NEEDS_YOU state: %+v", nyState)
		}

		// Follow-up MarkStaleIfMatches must fail because status is now NEEDS_YOU, not QA_PASS.
		if _, err := s.MarkStaleIfMatches(ctx, sqlitestore.MarkStaleIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     "run-ny-match",
			ExpectedQARoundID: round1.ID,
			ExpectedRevision:  "rev-ny",
			CurrentRevision:   "rev-other",
			Reason:            "should not overwrite NEEDS_YOU",
		}); !errors.Is(err, sqlitestore.ErrHarnessStaleRun) {
			t.Fatalf("expected ErrHarnessStaleRun after NEEDS_YOU, got %v", err)
		}
	})
}

func TestHarnessReview_AcquireHarnessRunResetsLintAttemptsOnNewRevision(t *testing.T) {
	ctx := context.Background()
	s := newTestStore(t)
	sid := seedHarnessReviewSession(t, s, "proj-lint-reset")

	// Run 1 on rev-1 hits LintAttempts = 2 and LINT_FAIL.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-1",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
		LintCmd:   "echo lint",
		TestCmd:   "echo test",
	}); err != nil {
		t.Fatalf("acquire run-1: %v", err)
	}
	for i := 1; i <= 2; i++ {
		if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
			SessionID:            sid,
			RunID:                "run-1",
			NextStage:            sqlitestore.HarnessStageFix,
			ExpectedRevision:     "rev-1",
			PreviousRoundStatus:  sqlitestore.HarnessRoundStatusLintFail,
			PreviousRoundSummary: "lint failed",
			PreviousLintDigest:   "digest-1",
		}); err != nil {
			t.Fatalf("transition to FIX #%d: %v", i, err)
		}
		if i == 1 {
			if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
				SessionID:        sid,
				RunID:            "run-1",
				NextStage:        sqlitestore.HarnessStageLint,
				ExpectedRevision: "rev-1",
			}); err != nil {
				t.Fatalf("transition back to LINT: %v", err)
			}
		}
	}
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-1",
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusLintFail,
		Summary:          "max lint attempts",
		LintDigest:       "digest-1",
	}); err != nil {
		t.Fatalf("complete run-1: %v", err)
	}

	// Acquiring on the SAME revision rev-1 must preserve LintAttempts=2 and LastLintDigest.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-2",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); err != nil {
		t.Fatalf("acquire run-2 same rev: %v", err)
	}
	snapSame, err := s.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("snapshot same rev: %v", err)
	}
	if snapSame.State.LintAttempts != 2 || snapSame.State.LastLintDigest != "digest-1" {
		t.Fatalf("expected preserved LintAttempts=2 and LastLintDigest=digest-1 on same rev, got %+v", snapSame.State)
	}
	if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-2",
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusLintFail,
		Summary:          "still failing on rev-1",
		LintDigest:       "digest-1",
	}); err != nil {
		t.Fatalf("complete run-2: %v", err)
	}

	// Acquiring on a DIFFERENT revision rev-2 must reset LintAttempts=0 and LastLintDigest="".
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-3",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-2",
	}); err != nil {
		t.Fatalf("acquire run-3 new rev: %v", err)
	}
	snapNew, err := s.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("snapshot new rev: %v", err)
	}
	if snapNew.State.LintAttempts != 0 || snapNew.State.LastLintDigest != "" {
		t.Fatalf("expected reset LintAttempts=0 and LastLintDigest=\"\" on new rev, got %+v", snapNew.State)
	}
}

func TestHarnessReviewFourPolarIndependenceAndStudioRoundStateColumns(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	// Fix #9: Valid 4-polar tuple across (Executor, QAVerifier, BlackBoxHacker, CTO).
	validTuple := sqlitestore.HarnessFourPolarRoles{
		Executor:       sqlitestore.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-5.4"},
		QAVerifier:     sqlitestore.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-hydrogen-medium"},
		BlackBoxHacker: sqlitestore.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-sonnet-4-5"},
		CTO:            sqlitestore.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"},
	}
	if err := sqlitestore.CheckFourPolarRoleIndependence(validTuple); err != nil {
		t.Fatalf("expected distinct 4-polar tuple to pass, got %v", err)
	}

	// Every pairwise collision among the 4 poles must fail with ErrHarnessRoleSameModel.
	collisions := []struct {
		name   string
		mutate func(*sqlitestore.HarnessFourPolarRoles)
	}{
		{"executor_vs_qa", func(r *sqlitestore.HarnessFourPolarRoles) { r.QAVerifier = r.Executor }},
		{"executor_vs_hacker", func(r *sqlitestore.HarnessFourPolarRoles) { r.BlackBoxHacker = r.Executor }},
		{"executor_vs_cto", func(r *sqlitestore.HarnessFourPolarRoles) { r.CTO = r.Executor }},
		{"qa_vs_hacker", func(r *sqlitestore.HarnessFourPolarRoles) { r.BlackBoxHacker = r.QAVerifier }},
		{"qa_vs_cto", func(r *sqlitestore.HarnessFourPolarRoles) { r.CTO = r.QAVerifier }},
		{"hacker_vs_cto", func(r *sqlitestore.HarnessFourPolarRoles) { r.CTO = r.BlackBoxHacker }},
	}
	for _, tc := range collisions {
		dup := validTuple
		tc.mutate(&dup)
		if err := sqlitestore.CheckFourPolarRoleIndependence(dup); !errors.Is(err, sqlitestore.ErrHarnessRoleSameModel) {
			t.Fatalf("%s: expected ErrHarnessRoleSameModel, got %v", tc.name, err)
		}
	}

	// ValidateProjectFourPolarRoleIndependence resolves scoped configs from SQLite and detects collision.
	for _, rc := range []sqlitestore.UpsertRoleConfigInput{
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: "proj-4p", Role: "EXECUTOR", Provider: "codex", Model: "gpt-5.4"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: "proj-4p", Role: "QA_VERIFIER", Provider: "agy", Model: "gemini-4-hydrogen-medium"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: "proj-4p", Role: "RED_TEAM", Provider: "claude-code", Model: "claude-sonnet-4-5"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: "proj-4p", Role: "CTO", Provider: "agy", Model: "gemini-4-hydrogen-medium"},
	} {
		if _, err := s.UpsertRoleConfig(ctx, rc); err != nil {
			t.Fatalf("upsert role config %s: %v", rc.Role, err)
		}
	}
	if _, err := s.ValidateProjectFourPolarRoleIndependence(ctx, "proj-4p", ""); !errors.Is(err, sqlitestore.ErrHarnessRoleSameModel) {
		t.Fatalf("expected QA_VERIFIER vs CTO same-model collision in ValidateProjectFourPolarRoleIndependence, got %v", err)
	}
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: "proj-4p", Role: "CTO", Provider: "claude-code", Model: "claude-opus-4-6",
	}); err != nil {
		t.Fatalf("fix CTO role config: %v", err)
	}
	if _, err := s.ValidateProjectFourPolarRoleIndependence(ctx, "proj-4p", ""); err != nil {
		t.Fatalf("expected distinct project 4-polar configs to pass, got %v", err)
	}

	// Studio review state & Red-Team round columns round-trip.
	sid := seedHarnessReviewSession(t, s, "proj-4p")
	phase5 := 5
	mutexKey := "gpu:host"
	contractID := "qc-redteam-1"
	stMeta, err := s.UpdateHarnessReviewStudioMetadata(ctx, sid, &phase5, &mutexKey, &contractID)
	if err != nil {
		t.Fatalf("UpdateHarnessReviewStudioMetadata: %v", err)
	}
	if stMeta.CurrentPhase != 5 || stMeta.ActiveMutexKey != "gpu:host" || stMeta.QualityContractID != "qc-redteam-1" {
		t.Fatalf("unexpected studio review metadata: %+v", stMeta)
	}

	antiMockFalse := false
	rtRound, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:         sid,
		RunID:             "run-rt-1",
		Stage:             sqlitestore.HarnessStageRedTeam,
		Revision:          "rev-rt-1",
		GuildID:           sqlitestore.HarnessGuildGameplayUI,
		ReviewerRole:      sqlitestore.HarnessReviewerRoleRedTeam,
		AntiMockPassed:    &antiMockFalse,
		AttackSurfaceJSON: `{"port":18890,"controls":["Jump","Slash"]}`,
		ExecutorProvider:  "codex",
		ExecutorModel:     "gpt-5.4",
		ReviewerProvider:  "claude-code",
		ReviewerModel:     "claude-sonnet-4-5",
	})
	if err != nil {
		t.Fatalf("AcquireHarnessRun(RED_TEAM): %v", err)
	}
	if rtRound.ReviewerRole != sqlitestore.HarnessReviewerRoleRedTeam || rtRound.AntiMockPassed {
		t.Fatalf("unexpected red-team round metadata: %+v", rtRound)
	}

	doneState, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-rt-1",
		QARoundID:        rtRound.ID,
		ExpectedRevision: "rev-rt-1",
		Status:           sqlitestore.HarnessRoundStatusRedTeamFail,
		Summary:          "Reproducible animation cancel infinite DPS exploit",
		Findings: []sqlitestore.HarnessReviewFinding{
			{
				ID:           "RT-1",
				Severity:     "CRITICAL",
				GuildID:      sqlitestore.HarnessGuildGameplayUI,
				Title:        "Slash cancel bypasses cooldown",
				AttackVector: "Spam Jump + Slash within 16ms frame window",
				PoCSteps:     []string{"Start PlayMode", "Send Slash input at t=0ms", "Send Jump+Slash at t=12ms"},
			},
		},
	})
	if err != nil {
		t.Fatalf("CompleteHarnessRun(REDTEAM_FAIL): %v", err)
	}
	if doneState.RedteamFailCount != 1 || doneState.ReviewStatus != sqlitestore.HarnessReviewStatusRedTeamFail {
		t.Fatalf("expected RedteamFailCount=1 and REDTEAM_FAIL, got %+v", doneState)
	}
	snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil || len(snap.Rounds) != 1 {
		t.Fatalf("GetHarnessReviewSnapshot: rounds=%d err=%v", len(snap.Rounds), err)
	}
	gotRound := snap.Rounds[0]
	if gotRound.GuildID != sqlitestore.HarnessGuildGameplayUI ||
		gotRound.ReviewerRole != sqlitestore.HarnessReviewerRoleRedTeam ||
		gotRound.AntiMockPassed ||
		len(gotRound.Findings) != 1 ||
		gotRound.Findings[0].AttackVector == "" ||
		len(gotRound.Findings[0].PoCSteps) != 3 {
		t.Fatalf("unexpected persisted red-team round/findings: %+v", gotRound)
	}

	// Fenced MarkStaleKeepLockForRound + ReleaseHarnessRunLockForRound must also recognize RED_TEAM stage.
	rtRound2, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:    sid,
		RunID:        "run-rt-2",
		Stage:        sqlitestore.HarnessStageRedTeam,
		Revision:     "rev-rt-2",
		GuildID:      sqlitestore.HarnessGuildGameplayUI,
		ReviewerRole: sqlitestore.HarnessReviewerRoleRedTeam,
	})
	if err != nil {
		t.Fatalf("AcquireHarnessRun(RED_TEAM #2): %v", err)
	}
	staleRT, err := s.MarkStaleKeepLockForRound(ctx, sid, "run-rt-2", rtRound2.ID, "rev-rt-2", "rev-rt-dirty", "worktree changed during red-team")
	if err != nil {
		t.Fatalf("MarkStaleKeepLockForRound(RED_TEAM): %v", err)
	}
	if staleRT.ReviewStatus != sqlitestore.HarnessReviewStatusStale || staleRT.ActiveRunID != "run-rt-2" {
		t.Fatalf("expected STALE with lock retained on RED_TEAM, got %+v", staleRT)
	}
	releasedRT, err := s.ReleaseHarnessRunLockForRound(ctx, sid, "run-rt-2", rtRound2.ID)
	if err != nil || releasedRT.ActiveRunID != "" {
		t.Fatalf("ReleaseHarnessRunLockForRound(RED_TEAM) failed: state=%+v err=%v", releasedRT, err)
	}
}
