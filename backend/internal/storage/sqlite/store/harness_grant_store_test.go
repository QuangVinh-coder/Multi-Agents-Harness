package store_test

import (
	"context"
	"errors"
	"strings"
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

	// Acquiring LINT moves Grant to RUNNING without marking REVIEW_STARTED; duplicate wake is still blocked while active.
	if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-1",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); err != nil {
		t.Fatalf("AcquireHarnessRun(LINT): %v", err)
	}
	if whileLint, cLint, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-3"); err != nil || cLint || whileLint.QADispatchStatus != sqlitestore.HarnessQADispatchWaking {
		t.Fatalf("expected active LINT run to block claim without setting REVIEW_STARTED, c=%v err=%v g=%+v", cLint, err, whileLint)
	}
	if hasRound, err := s.HasPostApprovalRoundOnRevision(ctx, sid, "rev-1"); err != nil || hasRound {
		t.Fatalf("expected HasPostApprovalRoundOnRevision=false when only LINT started, got %v err=%v", hasRound, err)
	}

	// Transitioning to QA marks REVIEW_STARTED and clears qa_dispatch_owner atomically.
	if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:            sid,
		RunID:                "run-1",
		NextStage:            sqlitestore.HarnessStageQA,
		ExpectedRevision:     "rev-1",
		PreviousRoundStatus:  sqlitestore.HarnessRoundStatusPass,
		PreviousRoundSummary: "lint passed",
	}); err != nil {
		t.Fatalf("TransitionHarnessStage(QA): %v", err)
	}

	// Subsequent claims (even after boot-3 restart) and HasPostApprovalRoundOnRevision confirm QA already started.
	if afterStart, c3, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-3"); err != nil || c3 || afterStart.QADispatchStatus != sqlitestore.HarnessQADispatchReviewStarted {
		t.Fatalf("expected claim after QA started to be blocked, c3=%v err=%v g=%+v", c3, err, afterStart)
	}
	if hasRound, err := s.HasPostApprovalRoundOnRevision(ctx, sid, "rev-1"); err != nil || !hasRound {
		t.Fatalf("expected HasPostApprovalRoundOnRevision=true, got %v err=%v", hasRound, err)
	}
}

func TestHarnessGrantQADispatch_LINTBeforeQAEdges(t *testing.T) {
	ctx := context.Background()

	seedApproved := func(t *testing.T, s *sqlitestore.Store, olID, rev string) sqlitestore.HarnessGrant {
		t.Helper()
		seedProject(t, s, "proj-lint-qa")
		rec := sampleRecord("proj-lint-qa")
		created, err := s.CreateSession(ctx, rec)
		if err != nil {
			t.Fatalf("create session: %v", err)
		}
		if _, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
			SessionID:    created.ID,
			Scope:        "READ_ONLY",
			Role:         "EXECUTOR",
			Model:        "gpt-6.2-sol",
			OwnerOLID:    olID,
			Phase:        sqlitestore.HarnessPhase2,
			BaseRevision: rev,
		}); err != nil {
			t.Fatalf("upsert grant: %v", err)
		}
		approved, err := s.ApproveHarnessGrantWithBaseRevision(ctx, created.ID, "ok", rev)
		if err != nil {
			t.Fatalf("approve grant: %v", err)
		}
		return approved
	}

	t.Run("interrupted_LINT_run_cleared_on_boot_reclaims_without_reapproval", func(t *testing.T) {
		s := newTestStore(t)
		approved := seedApproved(t, s, "OL-LINT-INT-1", "rev-lint-int")
		sid := approved.SessionID

		if _, claimed, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-1"); err != nil || !claimed {
			t.Fatalf("claim boot-1: claimed=%v err=%v", claimed, err)
		}
		if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sid,
			RunID:     "run-lint-int",
			Stage:     sqlitestore.HarnessStageLint,
			Revision:  "rev-lint-int",
			PID:       4242,
		}); err != nil {
			t.Fatalf("AcquireHarnessRun(LINT): %v", err)
		}

		// Reconcile clears interrupted LINT run on boot-2.
		reconciled, err := s.ReconcileInterruptedHarnessRuns(ctx, func(pid int) bool { return pid == 4242 })
		if err != nil || len(reconciled) != 1 || reconciled[0] != sid {
			t.Fatalf("expected [%s] reconciled, got %v err=%v", sid, reconciled, err)
		}

		gAfterRec, err := s.GetHarnessGrant(ctx, sid)
		if err != nil {
			t.Fatalf("GetHarnessGrant: %v", err)
		}
		if gAfterRec.ApprovalStatus != sqlitestore.HarnessGrantRunning ||
			gAfterRec.QADispatchStatus != sqlitestore.HarnessQADispatchWaking ||
			gAfterRec.OwnerOLID != "OL-LINT-INT-1" ||
			gAfterRec.BaseRevision != "rev-lint-int" {
			t.Fatalf("expected preserved approved grant in WAKING after LINT interrupt, got %+v", gAfterRec)
		}
		if hasRound, err := s.HasPostApprovalRoundOnRevision(ctx, sid, "rev-lint-int"); err != nil || hasRound {
			t.Fatalf("expected HasPostApprovalRoundOnRevision=false after interrupted LINT, got %v err=%v", hasRound, err)
		}

		reclaimed, ok, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-2")
		if err != nil || !ok || reclaimed.QADispatchOwner != "boot-2" {
			t.Fatalf("expected boot-2 reclaim after interrupted LINT, ok=%v err=%v g=%+v", ok, err, reclaimed)
		}
	})

	t.Run("LINT_PASS_recorded_before_QA_opened_does_not_block_recovery", func(t *testing.T) {
		s := newTestStore(t)
		approved := seedApproved(t, s, "OL-LINT-PASS-1", "rev-lint-pass")
		sid := approved.SessionID

		if _, claimed, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-1"); err != nil || !claimed {
			t.Fatalf("claim boot-1: claimed=%v err=%v", claimed, err)
		}
		if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sid,
			RunID:     "run-lint-pass",
			Stage:     sqlitestore.HarnessStageLint,
			Revision:  "rev-lint-pass",
		}); err != nil {
			t.Fatalf("AcquireHarnessRun(LINT): %v", err)
		}
		if _, err := s.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
			SessionID:        sid,
			RunID:            "run-lint-pass",
			ExpectedRevision: "rev-lint-pass",
			Status:           sqlitestore.HarnessRoundStatusPass,
			Summary:          "lint passed before QA opened",
		}); err != nil {
			t.Fatalf("CompleteHarnessRun(LINT PASS): %v", err)
		}

		pending, err := s.ListPendingGrantQADispatches(ctx)
		if err != nil || len(pending) != 1 || pending[0].SessionID != sid {
			t.Fatalf("expected Grant still pending QA dispatch after LINT PASS, got %+v err=%v", pending, err)
		}
		if hasRound, err := s.HasPostApprovalRoundOnRevision(ctx, sid, "rev-lint-pass"); err != nil || hasRound {
			t.Fatalf("expected HasPostApprovalRoundOnRevision=false after LINT PASS before QA, got %v err=%v", hasRound, err)
		}

		reclaimed, ok, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-2")
		if err != nil || !ok || reclaimed.QADispatchOwner != "boot-2" {
			t.Fatalf("expected boot-2 claim after LINT PASS before QA, ok=%v err=%v g=%+v", ok, err, reclaimed)
		}
		if _, dup, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-2"); err != nil || dup {
			t.Fatalf("expected duplicate claim in boot-2 blocked, dup=%v err=%v", dup, err)
		}
	})

	t.Run("active_QA_round_still_alive_blocks_claim_and_marks_review_started", func(t *testing.T) {
		s := newTestStore(t)
		approved := seedApproved(t, s, "OL-QA-ALIVE-1", "rev-qa-alive")
		sid := approved.SessionID

		if _, err := s.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID: sid,
			RunID:     "run-qa-alive",
			Stage:     sqlitestore.HarnessStageLint,
			Revision:  "rev-qa-alive",
		}); err != nil {
			t.Fatalf("AcquireHarnessRun(LINT): %v", err)
		}
		if _, err := s.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
			SessionID:            sid,
			RunID:                "run-qa-alive",
			NextStage:            sqlitestore.HarnessStageQA,
			ExpectedRevision:     "rev-qa-alive",
			PreviousRoundStatus:  sqlitestore.HarnessRoundStatusPass,
			PreviousRoundSummary: "lint ok",
		}); err != nil {
			t.Fatalf("TransitionHarnessStage(QA): %v", err)
		}

		pending, err := s.ListPendingGrantQADispatches(ctx)
		if err != nil || len(pending) != 0 {
			t.Fatalf("expected no pending grant QA dispatch once QA opened, got %+v err=%v", pending, err)
		}
		afterQA, ok, err := s.ClaimHarnessGrantQADispatch(ctx, sid, "boot-2")
		if err != nil || ok || afterQA.QADispatchStatus != sqlitestore.HarnessQADispatchReviewStarted {
			t.Fatalf("expected claim blocked with REVIEW_STARTED while QA alive, ok=%v err=%v g=%+v", ok, err, afterQA)
		}
		if hasRound, err := s.HasPostApprovalRoundOnRevision(ctx, sid, "rev-qa-alive"); err != nil || !hasRound {
			t.Fatalf("expected HasPostApprovalRoundOnRevision=true while QA alive, got %v err=%v", hasRound, err)
		}
	})
}

func TestHarnessGrantAutoFillOLAndLiveExecutorModelSync(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	seedProject(t, s, "proj-sync")
	rec := sampleRecord("proj-sync")
	created, err := s.CreateSession(ctx, rec)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	sid := created.ID

	// Direct ValidatePhase2 on struct must still reject empty ownerOlId.
	if err := (sqlitestore.HarnessGrant{
		Scope: "backend/internal", Role: "EXECUTOR", Model: "gemini-4-hydrogen-medium", Phase: "PHASE_2",
	}).ValidatePhase2(); !errors.Is(err, sqlitestore.ErrHarnessGrantIncomplete) {
		t.Fatalf("expected direct ValidatePhase2 to reject empty ownerOlId, got %v", err)
	}

	// Upsert PENDING_APPROVAL grant with stale model and empty ownerOlId/role.
	if _, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sid,
		Scope:     "backend/internal/httpd",
		Role:      "",
		Model:     "gpt-6.2-sol",
		OwnerOLID: "",
		Phase:     sqlitestore.HarnessPhase2,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}

	// Switch live Settings EXECUTOR role config to agy / gemini-4-hydrogen-medium.
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "agy",
		Model:     "gemini-4-hydrogen-medium",
		Effort:    "medium",
	}); err != nil {
		t.Fatalf("upsert role config: %v", err)
	}

	// Pending Grant reads/lists must reflect live EXECUTOR model without locking yet.
	got, err := s.GetHarnessGrant(ctx, sid)
	if err != nil {
		t.Fatalf("GetHarnessGrant: %v", err)
	}
	if got.Model != "gemini-4-hydrogen-medium" || got.Role != "EXECUTOR" || len(got.LockedRoleConfigs) != 0 {
		t.Fatalf("expected live synced model & unlocked pending grant, got %+v", got)
	}
	listed, err := s.ListHarnessGrants(ctx)
	if err != nil || len(listed) != 1 || listed[0].Model != "gemini-4-hydrogen-medium" {
		t.Fatalf("expected ListHarnessGrants to sync pending model, got %+v err=%v", listed, err)
	}

	// Approve with empty ownerOlId must auto-fill OL-YYYY-MM-DD-<sessionId> and lock role configs.
	approved, err := s.ApproveHarnessGrant(ctx, sid, "ok")
	if err != nil {
		t.Fatalf("ApproveHarnessGrant: %v", err)
	}
	if approved.ApprovalStatus != sqlitestore.HarnessGrantApproved {
		t.Fatalf("expected APPROVED_WAITING_RUN, got %s", approved.ApprovalStatus)
	}
	if !strings.HasPrefix(approved.OwnerOLID, "OL-") {
		t.Fatalf("expected auto-generated OL- prefix, got %q", approved.OwnerOLID)
	}
	if approved.Model != "gemini-4-hydrogen-medium" {
		t.Fatalf("expected approved model gemini-4-hydrogen-medium, got %q", approved.Model)
	}
	if locked, ok := approved.LockedRoleConfig("EXECUTOR"); !ok || locked.Provider != "agy" || locked.Model != "gemini-4-hydrogen-medium" {
		t.Fatalf("expected locked EXECUTOR role config, got ok=%v cfg=%+v", ok, locked)
	}

	// Subsequent Settings change must NOT mutate an already-approved/locked Grant.
	if _, err := s.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-9.9",
	}); err != nil {
		t.Fatalf("update role config: %v", err)
	}
	reloaded, err := s.GetHarnessGrant(ctx, sid)
	if err != nil {
		t.Fatalf("reload approved grant: %v", err)
	}
	if reloaded.Model != "gemini-4-hydrogen-medium" {
		t.Fatalf("expected approved grant to keep locked model, got %q", reloaded.Model)
	}
}

func TestHarnessGrantStudioColumnsAndFix8NoRootWildcardAutoGrant(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid := "proj-fix8"
	seedProject(t, s, pid)

	makeWorker := func() sqlitestore.HarnessGrant {
		rec := sampleRecord(pid)
		created, err := s.CreateSession(ctx, rec)
		if err != nil {
			t.Fatalf("create session: %v", err)
		}
		return sqlitestore.HarnessGrant{SessionID: created.ID}
	}

	// 1. Studio columns round-trip and partial update preserves linked studio IDs.
	w1 := makeWorker().SessionID
	g1, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:         w1,
		Scope:             "Assets/Scripts/Gameplay/**",
		Role:              "EXECUTOR",
		Model:             "gpt-5.4",
		OwnerOLID:         "OL-2026-12-18-S1",
		Phase:             sqlitestore.HarnessPhase2,
		GuildID:           sqlitestore.HarnessGuildGameplayUI,
		DAGNodeID:         "dag-node-1",
		QualityContractID: "qc-1",
		WorkspaceMode:     sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		AutonomyLeaseID:   "lease-1",
	})
	if err != nil {
		t.Fatalf("upsert studio grant: %v", err)
	}
	if g1.GuildID != sqlitestore.HarnessGuildGameplayUI ||
		g1.DAGNodeID != "dag-node-1" ||
		g1.QualityContractID != "qc-1" ||
		g1.WorkspaceMode != sqlitestore.HarnessWorkspaceModeInPlaceBranchLease ||
		g1.AutonomyLeaseID != "lease-1" {
		t.Fatalf("studio columns did not round-trip: %+v", g1)
	}
	g1Edited, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: w1,
		Scope:     "Assets/Scripts/UI/**",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-18-S1",
	})
	if err != nil || g1Edited.GuildID != sqlitestore.HarnessGuildGameplayUI || g1Edited.DAGNodeID != "dag-node-1" {
		t.Fatalf("partial upsert must preserve studio links, got %+v err=%v", g1Edited, err)
	}

	// M-03: Explicit ClearGuildID clears guild_id while keeping other studio links intact.
	g1Cleared, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    w1,
		Scope:        "Assets/Scripts/UI/**",
		Role:         "EXECUTOR",
		Model:        "gpt-5.4",
		OwnerOLID:    "OL-2026-12-18-S1",
		ClearGuildID: true,
	})
	if err != nil {
		t.Fatalf("upsert clear guild: %v", err)
	}
	if g1Cleared.GuildID != "" || g1Cleared.DAGNodeID != "dag-node-1" {
		t.Fatalf("expected cleared guild_id with preserved dagNodeId, got %+v", g1Cleared)
	}
	g1Reloaded, err := s.GetHarnessGrant(ctx, w1)
	if err != nil || g1Reloaded.GuildID != "" {
		t.Fatalf("expected persisted empty guild_id after reload, got %+v err=%v", g1Reloaded, err)
	}

	// 2. Fix #8: Missing grant with no DAG node or Guild MUST fail closed (never auto-assign scope = ".").
	wUnbounded := makeWorker().SessionID
	if _, _, err := s.AutoApproveGrantForFullAuto(ctx, wUnbounded); !errors.Is(err, sqlitestore.ErrHarnessGrantScopeUnbounded) {
		t.Fatalf("expected ErrHarnessGrantScopeUnbounded for unscoped session without DAG/Guild, got %v", err)
	}

	// 3. Fix #8: Pending grant with wildcard "." or "./**" MUST also fail closed when no DAG/Guild narrows it.
	wDot := makeWorker().SessionID
	if _, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: wDot,
		Scope:     ".",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
	}); err != nil {
		t.Fatalf("upsert dot grant: %v", err)
	}
	if _, _, err := s.AutoApproveGrantForFullAuto(ctx, wDot); !errors.Is(err, sqlitestore.ErrHarnessGrantScopeUnbounded) {
		t.Fatalf("expected ErrHarnessGrantScopeUnbounded for scope='.', got %v", err)
	}

	// 4. Fix #8: Session linked to a DAG node derives narrow AllowedFilesScope strictly from the DAG node.
	wDAG := makeWorker().SessionID
	if _, err := s.UpsertHarnessProductionDAGNode(ctx, sqlitestore.UpsertHarnessProductionDAGNodeInput{
		ID:                "node-shader-5",
		BatchID:           "batch-fix8",
		ProjectID:         "proj-fix8",
		SessionID:         wDAG,
		PhaseNo:           3,
		PhaseKind:         sqlitestore.HarnessDAGPhaseSpecialistExec,
		GuildID:           sqlitestore.HarnessGuildVFXRendering,
		Title:             "Compile URP Slash Shader",
		TaskPrompt:        "Write URP slash shader",
		AllowedFilesScope: "Assets/Shaders/Combat/**",
	}); err != nil {
		t.Fatalf("upsert DAG node: %v", err)
	}
	approvedDAG, changed, err := s.AutoApproveGrantForFullAuto(ctx, wDAG)
	if err != nil || !changed {
		t.Fatalf("auto-approve from DAG node failed: changed=%v err=%v", changed, err)
	}
	if approvedDAG.Scope != "Assets/Shaders/Combat/**" ||
		approvedDAG.DAGNodeID != "node-shader-5" ||
		approvedDAG.GuildID != sqlitestore.HarnessGuildVFXRendering {
		t.Fatalf("expected derived DAG scope + guild link, got %+v", approvedDAG)
	}

	// 5. Fix #8: Zero-Touch Dev Lease derives scope from GuildProfile.AllowedWriteGlobs when no explicit scope is set.
	wGuild := makeWorker().SessionID
	approvedGuild, changed, err := s.AutoApproveGrantForZeroTouchLease(
		ctx,
		wGuild,
		"",
		sqlitestore.HarnessGuildAudio,
		"qc-audio-1",
		sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		"lease-audio-1",
	)
	if err != nil || !changed {
		t.Fatalf("zero-touch auto-approve from guild failed: changed=%v err=%v", changed, err)
	}
	if approvedGuild.Scope == "" || approvedGuild.Scope == "." || !strings.Contains(approvedGuild.Scope, "Assets/Audio/**") {
		t.Fatalf("expected derived guild.audio globs (never '.'), got %q", approvedGuild.Scope)
	}
	if approvedGuild.AutonomyLeaseID != "lease-audio-1" || approvedGuild.QualityContractID != "qc-audio-1" {
		t.Fatalf("expected lease & contract metadata persisted, got %+v", approvedGuild)
	}
}
