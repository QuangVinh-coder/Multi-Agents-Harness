package store_test

import (
	"context"
	"database/sql"
	stderrors "errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/pressly/goose/v3"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestHarnessV2MigrationUpDownAndReUp(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "v2-mig.db")
	db, err := sql.Open("ao-sqlite", "file:"+filepath.ToSlash(dbPath)+"?_pragma=foreign_keys(ON)")
	if err != nil {
		t.Fatalf("open sqlite db: %v", err)
	}
	defer func() { _ = db.Close() }()

	provider, err := goose.NewProvider(goose.DialectSQLite3, db, os.DirFS("../migrations"))
	if err != nil {
		t.Fatalf("goose NewProvider: %v", err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("goose Up: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	// Verify V2 schema accepts new change_log event types, dept > 12 guild, custom evidence kind + producer,
	// and rejects invalid producer / preset at the SQLite CHECK layer.
	if _, err := db.ExecContext(ctx, `
		INSERT INTO projects (id, path, registered_at, config)
		VALUES ('p-mig', '/tmp/p-mig', ?, '{}')
	`, now); err != nil {
		t.Fatalf("seed project: %v", err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO change_log (project_id, session_id, event_type, payload, created_at)
		VALUES ('p-mig', NULL, 'harness_unified_run_updated', '{}', ?),
		       ('p-mig', NULL, 'harness_trace_appended', '{}', ?)
	`, now, now); err != nil {
		t.Fatalf("insert v2 change_log events: %v", err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO harness_studio_guilds (
			scope_type, scope_id, guild_id, pack_id, department_no, display_name, updated_at
		) VALUES ('PROJECT', 'p-mig', 'guild.custom_15', 'rust-embedded', 15, '15 - Custom', ?)
	`, now); err != nil {
		t.Fatalf("insert dept > 12 guild: %v", err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO sessions (id, project_id, num, harness, activity_last_at, workspace_path, branch, created_at, updated_at)
		VALUES ('s-mig-1', 'p-mig', 1, 'codex', ?, '/tmp/ws', 'feat/x', ?, ?);
		INSERT INTO harness_session_grants (
			session_id, scope, role, model, owner_ol_id, phase, approval_status, allow_protected_verification_write, updated_at
		) VALUES ('s-mig-1', 'scripts/**', 'EXECUTOR', 'gpt-5.4', 'OL-1', 'PHASE_2', 'PENDING_APPROVAL', 1, ?)
	`, now, now, now, now); err != nil {
		t.Fatalf("insert grant with allow_protected_verification_write: %v", err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO harness_evidence_artifacts (
			id, project_id, session_id, run_id, kind, producer, file_path, sha256, verified_revision, created_at
		) VALUES ('ev-custom-1', 'p-mig', 's-1', 'r-1', 'http_transcript', 'harness_runner', 'QA_Artifacts/http.json', 'abc', 'rev-1', ?)
	`, now); err != nil {
		t.Fatalf("insert custom kind + harness_runner evidence: %v", err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO harness_evidence_artifacts (
			id, project_id, session_id, run_id, kind, producer, file_path, sha256, verified_revision, created_at
		) VALUES ('ev-bad-prod', 'p-mig', 's-1', 'r-1', 'http_transcript', 'spoofed_client', 'QA_Artifacts/bad.json', 'abc', 'rev-1', ?)
	`, now); err == nil {
		t.Fatalf("expected SQLite CHECK to reject invalid producer 'spoofed_client'")
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO harness_unified_runs (batch_id, project_id, preset, run_mode, started_at, updated_at)
		VALUES ('b-bad', 'p-mig', 'invalid-preset', 'step', ?, ?)
	`, now, now); err == nil {
		t.Fatalf("expected SQLite CHECK to reject invalid preset")
	}

	// Verify existing CDC triggers on sessions/pr remain intact after writable_schema update.
	var triggerCount int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND instr(sql, 'change_log') > 0`).Scan(&triggerCount); err != nil || triggerCount == 0 {
		t.Fatalf("expected existing change_log CDC triggers preserved, count=%d err=%v", triggerCount, err)
	}

	// Roll back V2 migration cleanly to 20261218140217516.
	if _, err := provider.DownTo(ctx, 20261218140217516); err != nil {
		t.Fatalf("goose DownTo 20261218140217516: %v", err)
	}
	for _, dropped := range []string{"harness_unified_runs", "harness_batch_traces"} {
		var exists int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?`, dropped).Scan(&exists); err != nil || exists != 0 {
			t.Fatalf("expected table %s dropped on Down, exists=%d err=%v", dropped, exists, err)
		}
	}
	// Legacy constraints restored after Down.
	if _, err := db.ExecContext(ctx, `
		INSERT INTO harness_studio_guilds (scope_type, scope_id, guild_id, department_no, display_name, updated_at)
		VALUES ('PROJECT', 'p-mig', 'guild.too_high', 15, '15', ?)
	`, now); err == nil {
		t.Fatalf("expected restored BETWEEN 1 AND 12 CHECK to reject department_no=15 after Down")
	}

	// Re-apply Up cleanly after Down.
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("goose re-Up after Down: %v", err)
	}
}

func TestHarnessUnifiedRunCRUDLifecycleAndCDC(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid := "proj-unified"
	seedProject(t, s, pid)

	beforeSeq, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	// Invalid preset/runMode/status fail cleanly.
	if _, err := s.UpsertHarnessUnifiedRun(ctx, sqlitestore.UpsertHarnessUnifiedRunInput{
		ProjectID: domain.ProjectID(pid),
		Preset:    "turbo",
	}); err == nil {
		t.Fatalf("expected invalid preset to fail")
	}
	if _, err := s.UpsertHarnessUnifiedRun(ctx, sqlitestore.UpsertHarnessUnifiedRunInput{
		ProjectID: domain.ProjectID(pid),
		RunMode:   "yolo",
	}); err == nil {
		t.Fatalf("expected invalid runMode to fail")
	}

	deadline := time.Now().UTC().Add(4 * time.Hour).Truncate(time.Millisecond)
	run1, err := s.UpsertHarnessUnifiedRun(ctx, sqlitestore.UpsertHarnessUnifiedRunInput{
		BatchID:              "batch-quick-1",
		ProjectID:            domain.ProjectID(pid),
		PackID:               "go-daemon",
		Preset:               sqlitestore.HarnessUnifiedPresetQuick,
		RunMode:              sqlitestore.HarnessUnifiedRunModeStep,
		SelectedSessionIDs:   []domain.SessionID{"sess-1", "sess-2"},
		IntegrationSessionID: "sess-int",
		DeadlineAt:           &deadline,
		MaxRepairIterations:  4,
		MaxTokenBudget:       500000,
		QuarantineOnStuck:    true,
		RoleSummary: map[string]sqlitestore.HarnessRoleConfig{
			"EXECUTOR": {Role: "EXECUTOR", Provider: "codex", Model: "gpt-5.4"},
		},
	})
	if err != nil {
		t.Fatalf("upsert unified run: %v", err)
	}
	if run1.CurrentPhase != 3 || run1.Status != sqlitestore.HarnessUnifiedStatusRunning || !run1.QuarantineOnStuck {
		t.Fatalf("unexpected initial quick run: %+v", run1)
	}
	if len(run1.SelectedSessionIDs) != 2 || run1.SelectedSessionIDs[0] != "sess-1" || run1.IntegrationSessionID != "sess-int" {
		t.Fatalf("unexpected selected/integration sessions: %+v", run1)
	}

	// Transition to AWAITING_STEP_APPROVAL with token accounting.
	awaitStatus := sqlitestore.HarnessUnifiedStatusAwaitingStepApproval
	pausedPhase := 3
	completedPhase := 3
	updated, err := s.UpdateHarnessUnifiedRunState(ctx, sqlitestore.UpdateHarnessUnifiedRunStateInput{
		BatchID:        run1.BatchID,
		Status:         &awaitStatus,
		CompletedPhase: &completedPhase,
		PausedAtPhase:  &pausedPhase,
		AddTokensUsed:  12500,
	})
	if err != nil {
		t.Fatalf("update unified run state: %v", err)
	}
	if updated.Status != sqlitestore.HarnessUnifiedStatusAwaitingStepApproval || updated.PausedAtPhase != 3 || updated.TokensUsed != 12500 {
		t.Fatalf("unexpected updated unified run: %+v", updated)
	}

	active, err := s.ListActiveHarnessUnifiedRuns(ctx, domain.ProjectID(pid))
	if err != nil || len(active) != 1 || active[0].BatchID != run1.BatchID {
		t.Fatalf("expected 1 active unified run while AWAITING_STEP_APPROVAL, got %+v err=%v", active, err)
	}

	// Complete run -> no longer returned by ListActiveHarnessUnifiedRuns.
	doneStatus := sqlitestore.HarnessUnifiedStatusCompletedWithQuarantine
	finalRev := "rev-final-99"
	finTime := time.Now().UTC().Truncate(time.Millisecond)
	_, err = s.UpdateHarnessUnifiedRunState(ctx, sqlitestore.UpdateHarnessUnifiedRunStateInput{
		BatchID:       run1.BatchID,
		Status:        &doneStatus,
		FinalRevision: &finalRev,
		FinishedAt:    &finTime,
		AddTokensUsed: 7500,
	})
	if err != nil {
		t.Fatalf("finalize unified run: %v", err)
	}
	reloaded, err := s.GetHarnessUnifiedRun(ctx, run1.BatchID)
	if err != nil {
		t.Fatalf("get unified run: %v", err)
	}
	if reloaded.TokensUsed != 20000 || reloaded.FinalRevision != finalRev || reloaded.FinishedAt == nil {
		t.Fatalf("unexpected finalized unified run: %+v", reloaded)
	}

	activeAfter, err := s.ListActiveHarnessUnifiedRuns(ctx, domain.ProjectID(pid))
	if err != nil || len(activeAfter) != 0 {
		t.Fatalf("expected 0 active runs after completion, got %+v err=%v", activeAfter, err)
	}
	listed, err := s.ListHarnessUnifiedRuns(ctx, domain.ProjectID(pid), 10)
	if err != nil || len(listed) != 1 {
		t.Fatalf("expected 1 listed run, got %+v err=%v", listed, err)
	}
	if _, err := s.GetHarnessUnifiedRun(ctx, "missing-batch"); !stderrors.Is(err, sqlitestore.ErrHarnessUnifiedRunNotFound) {
		t.Fatalf("expected ErrHarnessUnifiedRunNotFound, got %v", err)
	}

	events, err := s.EventsAfter(ctx, beforeSeq, 30)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	var unifiedEvents int
	for _, ev := range events {
		if ev.Type == cdc.EventType(sqlitestore.ChangeLogEventHarnessUnifiedRunUpdated) && ev.ProjectID == pid {
			unifiedEvents++
		}
	}
	if unifiedEvents < 3 {
		t.Fatalf("expected >= 3 %s CDC events, got %d", sqlitestore.ChangeLogEventHarnessUnifiedRunUpdated, unifiedEvents)
	}
}

func TestHarnessBatchTracesAppendOnlyAndCDCSeqReplay(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid := "proj-traces"
	seedProject(t, s, pid)

	beforeSeq, err := s.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("latest seq: %v", err)
	}

	t1, err := s.AppendHarnessBatchTrace(ctx, sqlitestore.AppendHarnessBatchTraceInput{
		ID:         "trace-1",
		ProjectID:  domain.ProjectID(pid),
		BatchID:    "batch-trace-1",
		NodeID:     "p3-backend",
		SessionID:  "sess-1",
		RunID:      "run-1",
		PhaseNo:    3,
		StepKind:   "PROTECTED_PATH_GATE",
		Status:     "PASS",
		ActorRole:  "HARNESS_RUNNER",
		Revision:   "rev-1",
		DurationMs: 42,
		Payload:    map[string]any{"checkedFiles": 4},
	})
	if err != nil {
		t.Fatalf("append trace 1: %v", err)
	}
	t2, err := s.AppendHarnessBatchTrace(ctx, sqlitestore.AppendHarnessBatchTraceInput{
		ID:         "trace-2",
		ProjectID:  domain.ProjectID(pid),
		BatchID:    "batch-trace-1",
		NodeID:     "p3-backend",
		SessionID:  "sess-1",
		RunID:      "run-1",
		RoundID:    "round-qa-1",
		PhaseNo:    3,
		StepKind:   "QA_REVIEW",
		Status:     "PASS",
		ActorRole:  "QA_VERIFIER",
		Provider:   "codex",
		Model:      "gpt-5.4",
		Revision:   "rev-1",
		DurationMs: 1200,
		Payload:    map[string]any{"findings": 0},
	})
	if err != nil {
		t.Fatalf("append trace 2: %v", err)
	}
	t3, err := s.AppendHarnessBatchTrace(ctx, sqlitestore.AppendHarnessBatchTraceInput{
		ID:        "trace-3",
		ProjectID: domain.ProjectID(pid),
		BatchID:   "batch-trace-1",
		NodeID:    "p4-uat",
		PhaseNo:   4,
		StepKind:  "INTEGRATED_UAT",
		Status:    "PASS",
	})
	if err != nil {
		t.Fatalf("append trace 3: %v", err)
	}

	if !(t1.Seq < t2.Seq && t2.Seq < t3.Seq) {
		t.Fatalf("expected strictly monotonic seq, got %d, %d, %d", t1.Seq, t2.Seq, t3.Seq)
	}

	// Strictly INSERT-only: reusing an existing trace ID must fail (never overwrite!).
	if _, err := s.AppendHarnessBatchTrace(ctx, sqlitestore.AppendHarnessBatchTraceInput{
		ID:        "trace-1",
		ProjectID: domain.ProjectID(pid),
		BatchID:   "batch-trace-1",
		StepKind:  "TAMPER",
		Status:    "PASS",
	}); err == nil {
		t.Fatalf("expected duplicate trace ID to fail on append-only table")
	}

	// Filter by AfterSeq (replay), NodeID, and PhaseNo.
	replayed, err := s.ListHarnessBatchTraces(ctx, sqlitestore.ListHarnessBatchTracesFilter{
		ProjectID: domain.ProjectID(pid),
		BatchID:   "batch-trace-1",
		AfterSeq:  t1.Seq,
	})
	if err != nil || len(replayed) != 2 || replayed[0].ID != "trace-2" || replayed[1].ID != "trace-3" {
		t.Fatalf("expected 2 traces after seq %d, got %+v err=%v", t1.Seq, replayed, err)
	}

	byNode, err := s.ListHarnessBatchTraces(ctx, sqlitestore.ListHarnessBatchTracesFilter{
		BatchID:  "batch-trace-1",
		NodeID:   "p3-backend",
		StepKind: "QA_REVIEW",
	})
	if err != nil || len(byNode) != 1 || byNode[0].ID != "trace-2" {
		t.Fatalf("expected 1 QA_REVIEW trace for p3-backend, got %+v err=%v", byNode, err)
	}

	events, err := s.EventsAfter(ctx, beforeSeq, 30)
	if err != nil {
		t.Fatalf("events after: %v", err)
	}
	var traceEvents int
	for _, ev := range events {
		if ev.Type == cdc.EventType(sqlitestore.ChangeLogEventHarnessTraceAppended) && ev.ProjectID == pid {
			traceEvents++
		}
	}
	if traceEvents != 3 {
		t.Fatalf("expected 3 %s CDC events, got %d", sqlitestore.ChangeLogEventHarnessTraceAppended, traceEvents)
	}
}

func TestHarnessV2EvidenceProducerCustomKindExtendedPolicyAndGuildDeptOver12(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	pid := "proj-v2-ext"
	sid := seedHarnessReviewSession(t, s, pid)

	// 1. Extended project policy fields + mandatory main/master preservation.
	pol, err := s.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:                  domain.ProjectID(pid),
		AutonomyMode:               sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:              sqlitestore.HarnessWorkspaceModeWorktree,
		ProtectedBranches:          []string{"release"},
		VerificationProfile:        sqlitestore.HarnessVerificationProfileGoDaemon,
		PackID:                     "go-daemon",
		ProtectedVerificationGlobs: []string{"test/e2e/**", "scripts/*verify*"},
		HoldoutVerificationDir:     `D:\ExternalHoldout\suite`,
		HoldoutVerificationCmd:     "go test ./...",
		MaxFilesPerNode:            10,
		MaxDiffLines:               450,
		SliceEnforcement:           sqlitestore.HarnessSliceEnforcementEnforce,
	})
	if err != nil {
		t.Fatalf("upsert v2 policy: %v", err)
	}
	reloadedPol, err := s.GetHarnessProjectPolicy(ctx, domain.ProjectID(pid))
	if err != nil {
		t.Fatalf("get v2 policy: %v", err)
	}
	if reloadedPol.PackID != "go-daemon" ||
		!slices.Equal(reloadedPol.ProtectedVerificationGlobs, []string{"test/e2e/**", "scripts/*verify*"}) ||
		reloadedPol.HoldoutVerificationDir != `D:\ExternalHoldout\suite` ||
		reloadedPol.HoldoutVerificationCmd != "go test ./..." ||
		reloadedPol.MaxFilesPerNode != 10 ||
		reloadedPol.MaxDiffLines != 450 ||
		reloadedPol.SliceEnforcement != sqlitestore.HarnessSliceEnforcementEnforce {
		t.Fatalf("unexpected reloaded v2 policy: %+v", reloadedPol)
	}
	for _, mustBranch := range []string{"main", "master", "release"} {
		if !slices.Contains(pol.ProtectedBranches, mustBranch) {
			t.Fatalf("expected protected branch %q preserved, got %v", mustBranch, pol.ProtectedBranches)
		}
	}
	if _, err := s.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:        domain.ProjectID(pid),
		SliceEnforcement: "invalid-mode",
	}); err == nil {
		t.Fatalf("expected invalid sliceEnforcement to fail")
	}

	// 2. Guild with departmentNo > 12 and PackID (no guild-level allowProtectedVerificationWrite).
	g15, err := s.UpsertHarnessStudioGuild(ctx, sqlitestore.UpsertHarnessStudioGuildInput{
		ScopeType:         sqlitestore.HarnessRoleScopeProject,
		ScopeID:           pid,
		GuildID:           "guild.verification_maintainers",
		PackID:            "go-daemon",
		DepartmentNo:      15,
		DisplayName:       "15 - Verification Maintainers",
		AllowedWriteGlobs: []string{"scripts/**", "test/e2e/**"},
		AllowedMCPServers: []string{"ao"},
	})
	if err != nil {
		t.Fatalf("upsert dept 15 guild: %v", err)
	}
	if g15.DepartmentNo != 15 || g15.PackID != "go-daemon" {
		t.Fatalf("unexpected dept 15 guild: %+v", g15)
	}
	resolvedG15, err := s.ResolveHarnessStudioGuild(ctx, pid, "", "guild.verification_maintainers")
	if err != nil || resolvedG15.DepartmentNo != 15 || resolvedG15.PackID != "go-daemon" {
		t.Fatalf("unexpected resolved dept 15 guild: %+v err=%v", resolvedG15, err)
	}

	// 2b. Per-grant AllowProtectedVerificationWrite: default false, preserved on manual Owner approve,
	//     and NEVER enabled by Full Auto or Zero-Touch auto-approve.
	sidDefault := seedHarnessReviewSession(t, s, pid)
	gDefault, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sidDefault, Scope: "backend/**", Role: "EXECUTOR", Model: "gpt-5.4", OwnerOLID: "OL-DEF-1",
	})
	if err != nil || gDefault.AllowProtectedVerificationWrite {
		t.Fatalf("expected default allowProtectedVerificationWrite=false, got %+v err=%v", gDefault, err)
	}
	sidManual := seedHarnessReviewSession(t, s, pid)
	gManual, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sidManual, Scope: "scripts/**", Role: "EXECUTOR", Model: "gpt-5.4",
		OwnerOLID: "OL-MANUAL-1", Phase: sqlitestore.HarnessPhase2, AllowProtectedVerificationWrite: true,
	})
	if err != nil || !gManual.AllowProtectedVerificationWrite {
		t.Fatalf("expected manual grant allowProtectedVerificationWrite=true, got %+v err=%v", gManual, err)
	}
	gApproved, err := s.ApproveHarnessGrant(ctx, sidManual, "Owner approved protected test edit")
	if err != nil || !gApproved.AllowProtectedVerificationWrite {
		t.Fatalf("expected manual Owner approval to preserve allowProtectedVerificationWrite=true, got %+v err=%v", gApproved, err)
	}
	sidAuto := seedHarnessReviewSession(t, s, pid)
	if _, err := s.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sidAuto, Scope: "scripts/**", Role: "EXECUTOR", Model: "gpt-5.4",
		OwnerOLID: "OL-AUTO-1", Phase: sqlitestore.HarnessPhase2, AllowProtectedVerificationWrite: true,
	}); err != nil {
		t.Fatalf("seed pending grant for auto-approve: %v", err)
	}
	gAuto, changed, err := s.AutoApproveGrantForZeroTouchLease(ctx, sidAuto, "", "guild.pipeline_tooling", "", "", "")
	if err != nil || !changed || gAuto.AllowProtectedVerificationWrite {
		t.Fatalf("auto-approve/zero-touch MUST force allowProtectedVerificationWrite=false, got changed=%v grant=%+v err=%v", changed, gAuto, err)
	}

	// 3. Evidence producer defaults to executor, accepts harness_runner/independent_qa, rejects spoofed producer,
	//    and accepts custom Domain Pack evidence slugs while rejecting invalid slugs.
	evExec, err := s.RegisterHarnessEvidenceArtifact(ctx, sqlitestore.RegisterHarnessEvidenceArtifactInput{
		ID: "ev-exec-default", ProjectID: domain.ProjectID(pid), SessionID: sid, RunID: "run-v2",
		Kind: "http_transcript", FilePath: "QA_Artifacts/http.json",
		SHA256: "1111111111111111111111111111111111111111111111111111111111111111", VerifiedRevision: "rev-v2",
	})
	if err != nil || evExec.Producer != sqlitestore.HarnessEvidenceProducerExecutor {
		t.Fatalf("expected default producer=executor, got %+v err=%v", evExec, err)
	}
	evRunner, err := s.RegisterHarnessEvidenceArtifact(ctx, sqlitestore.RegisterHarnessEvidenceArtifactInput{
		ID: "ev-runner-custom", ProjectID: domain.ProjectID(pid), SessionID: sid, RunID: "run-v2",
		Kind: "firmware-elf_checksum", Producer: sqlitestore.HarnessEvidenceProducerHarnessRunner, FilePath: "QA_Artifacts/fw.json",
		SHA256: "2222222222222222222222222222222222222222222222222222222222222222", VerifiedRevision: "rev-v2",
	})
	if err != nil || evRunner.Producer != sqlitestore.HarnessEvidenceProducerHarnessRunner || evRunner.Kind != "firmware-elf_checksum" {
		t.Fatalf("expected harness_runner custom kind artifact, got %+v err=%v", evRunner, err)
	}
	if _, err := s.RegisterHarnessEvidenceArtifact(ctx, sqlitestore.RegisterHarnessEvidenceArtifactInput{
		ProjectID: domain.ProjectID(pid), SessionID: sid, RunID: "run-v2", Kind: "test_report",
		Producer: "client_spoof", FilePath: "QA_Artifacts/spoof.json", SHA256: "3333", VerifiedRevision: "rev-v2",
	}); err == nil {
		t.Fatalf("expected invalid producer to fail")
	}
	for _, badKind := range []string{"", "a", "-leading", "has space", "../escape"} {
		if sqlitestore.IsValidHarnessEvidenceKind(badKind) {
			t.Errorf("expected IsValidHarnessEvidenceKind(%q) == false", badKind)
		}
	}
	if !sqlitestore.IsValidHarnessEvidenceProducer(sqlitestore.HarnessEvidenceProducerIndependentQA) {
		t.Errorf("expected independent_qa to be a valid producer")
	}
}
