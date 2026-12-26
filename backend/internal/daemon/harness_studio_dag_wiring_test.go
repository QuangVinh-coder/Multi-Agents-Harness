package daemon

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestHarnessFullAutoAndStudioDAGRunner_QuarantineOnStuckAndProtectedBranch(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	now := time.Now().UTC().Truncate(time.Second)
	const pid = domain.ProjectID("proj-studio-dag-wiring")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         worktree,
		RegisteredAt: now,
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}
	if err := store.SetProjectHarnessCommands(ctx, pid, "go version", "go version"); err != nil {
		t.Fatalf("set project commands: %v", err)
	}
	if err := store.SetProjectRealAppTestCommand(ctx, pid, "go version"); err != nil {
		t.Fatalf("set project real_app_test_cmd: %v", err)
	}

	// Configure 4-polar independent roles.
	for _, rc := range []sqlitestore.UpsertRoleConfigInput{
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "EXECUTOR", Provider: "codex", Model: "gpt-6.2-sol"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "RED_TEAM", Provider: "claude-code", Model: "claude-sonnet-4-6"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "CTO", Provider: "codex", Model: "gpt-6-luna"},
	} {
		if _, err := store.UpsertRoleConfig(ctx, rc); err != nil {
			t.Fatalf("upsert role %s: %v", rc.Role, err)
		}
	}

	if _, err := store.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: sqlitestore.HarnessVerificationProfileGoDaemon,
	}); err != nil {
		t.Fatalf("upsert policy: %v", err)
	}

	createWorker := func(name, scope, guild string) domain.SessionRecord {
		t.Helper()
		s, cErr := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID:   pid,
			DisplayName: name,
			Kind:        domain.KindWorker,
			Harness:     domain.HarnessCodex,
			Activity:    domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
			Metadata:    domain.SessionMetadata{Branch: "feat/studio-dag", WorkspacePath: worktree, Model: "gpt-6.2-sol"},
			CreatedAt:   now,
			UpdatedAt:   now,
		})
		if cErr != nil {
			t.Fatalf("create session %s: %v", name, cErr)
		}
		if _, gErr := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
			SessionID: s.ID,
			Scope:     scope,
			Role:      "EXECUTOR",
			Model:     "gpt-6.2-sol",
			OwnerOLID: "OL-DAG-WIRING",
			Phase:     sqlitestore.HarnessPhase2,
			GuildID:   guild,
		}); gErr != nil {
			t.Fatalf("upsert grant %s: %v", name, gErr)
		}
		if _, aErr := store.ApproveHarnessGrantWithBaseRevision(ctx, s.ID, "approved", baseRev); aErr != nil {
			t.Fatalf("approve grant %s: %v", name, aErr)
		}
		return s
	}

	stuckSess := createWorker("Stuck Netcode", "Tools/**", sqlitestore.HarnessGuildPipelineTooling)
	depSess := createWorker("Downstream Wiring", "scripts/**", sqlitestore.HarnessGuildPipelineTooling)
	okSess := createWorker("Healthy Economy", "docs/design/**", sqlitestore.HarnessGuildDesignEconomy)

	if _, err := store.UpsertHarnessProductionDAGNodes(ctx, pid, "batch-wiring-1", []sqlitestore.UpsertHarnessProductionDAGNodeInput{
		{
			ID:                "node-stuck",
			BatchID:           "batch-wiring-1",
			ProjectID:         pid,
			SessionID:         stuckSess.ID,
			PhaseNo:           sqlitestore.HarnessDAGPhaseNoSpecialistExec,
			PhaseKind:         "SPECIALIST_EXEC",
			GuildID:           sqlitestore.HarnessGuildPipelineTooling,
			Title:             "Broken Tooling",
			TaskPrompt:        "Write broken tool",
			AllowedFilesScope: "Tools/**",
			SeqOrder:          1,
		},
		{
			ID:                "node-down",
			BatchID:           "batch-wiring-1",
			ProjectID:         pid,
			SessionID:         depSess.ID,
			PhaseNo:           sqlitestore.HarnessDAGPhaseNoSpecialistExec,
			PhaseKind:         "SPECIALIST_EXEC",
			GuildID:           sqlitestore.HarnessGuildPipelineTooling,
			Title:             "Downstream Script",
			TaskPrompt:        "Depends on node-stuck",
			DependsOnNodeIDs:  []string{"node-stuck"},
			AllowedFilesScope: "scripts/**",
			SeqOrder:          2,
		},
		{
			ID:                "node-ok",
			BatchID:           "batch-wiring-1",
			ProjectID:         pid,
			SessionID:         okSess.ID,
			PhaseNo:           sqlitestore.HarnessDAGPhaseNoSpecialistExec,
			PhaseKind:         "SPECIALIST_EXEC",
			GuildID:           sqlitestore.HarnessGuildDesignEconomy,
			Title:             "Healthy Spec",
			TaskPrompt:        "Write design spec",
			AllowedFilesScope: "docs/design/**",
			SeqOrder:          3,
		},
	}); err != nil {
		t.Fatalf("upsert DAG nodes: %v", err)
	}

	// Verify scoped rollback fails closed on protected branch (master/main) first!
	rollbackFn := buildHarnessScopedRollbackFn(store, slog.New(slog.DiscardHandler))
	if rbErr := rollbackFn(ctx, harnessloop.NodeRollbackRequest{
		ProjectID:         pid,
		BatchID:           "batch-wiring-1",
		NodeID:            "node-stuck",
		WorkspaceRoot:     worktree,
		AllowedFilesScope: "Tools/**",
		BaseRevision:      baseRev,
	}); !errors.Is(rbErr, sqlitestore.ErrHarnessProtectedBranchLease) {
		t.Fatalf("expected rollback on protected branch to fail closed with ErrHarnessProtectedBranchLease, got %v", rbErr)
	}

	// Build Coordinator + StudioDAGRunner and verify protected branch blocks StartBatchRun with ErrHarnessProtectedBranchLease!
	gateCh := make(chan struct{})
	specQACalled := make(chan struct{}, 1)
	bc := cdc.NewBroadcaster()
	coord := &harnessloop.Coordinator{
		Store:           store,
		Broadcaster:     bc,
		CDCSource:       store,
		ReadOnlyChecker: fakeReadOnlyChecker{},
		LeaseManager:    &harnessloop.WorkspaceLeaseManager{Store: store},
		Experience:      &harnessloop.ExperienceEngine{Store: store},
		DefaultInitialExecFn: func(_ context.Context, req harnessloop.InitialExecRequest) error {
			if req.SessionID == stuckSess.ID {
				_ = os.MkdirAll(filepath.Join(worktree, "Tools"), 0o755)
				return os.WriteFile(filepath.Join(worktree, "Tools", "broken.go"), []byte("package tools\n"), 0o644)
			}
			_ = os.MkdirAll(filepath.Join(worktree, "docs", "design"), 0o755)
			return os.WriteFile(filepath.Join(worktree, "docs", "design", "spec.json"), []byte(`{"ok":true}`), 0o644)
		},
		AutoFixFreshSessionFn: func(_ context.Context, _ harnessloop.FreshSessionFixRequest) error {
			return harnessloop.ErrCTOFallbackExhausted
		},
		DefaultAutoQAFn: func(_ context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
			if req.SessionID == stuckSess.ID {
				return harnessloop.QAResult{
					Status:  sqlitestore.HarnessRoundStatusQAFail,
					Summary: "repeated auth failure",
					Findings: []sqlitestore.HarnessReviewFinding{
						{ID: "AC-1", File: "Tools/broken.go", Title: "Broken tool"},
					},
				}, nil
			}
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "spec verified"}, nil
		},
		DefaultAutoCTOFn: func(_ context.Context, _ harnessloop.CTORequest) (harnessloop.CTOResult, error) {
			return harnessloop.CTOResult{
				Decision: harnessloop.CTODecisionRetryFix,
				Reason:   "stuck error",
				Guidance: "fix tools",
				Provider: "codex",
				Model:    "gpt-6-luna",
			}, nil
		},
	}

	defaults, err := buildHarnessStudioDAGDefaults(store, coord, nil, fakeReadOnlyChecker{}, nil, nil)
	if err != nil {
		t.Fatalf("buildHarnessStudioDAGDefaults: %v", err)
	}
	defaults.specQAFn = func(_ context.Context, inv harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
		select {
		case specQACalled <- struct{}{}:
		default:
		}
		<-gateCh
		return harnessloop.SpecQAOutput{
			ContractID:         "qc-wiring-1",
			NormalizedBrief:    inv.Brief,
			AcceptanceCriteria: []sqlitestore.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Deliver clean studio batch"}},
			ArchitectProvider:  "agy",
			ArchitectModel:     "gemini-4-carbon-high",
		}, nil
	}
	defaults.redTeamFn = nil

	dagSvc := buildHarnessStudioDAGRunner(ctx, store, coord, defaults, nil, nil, slog.New(slog.DiscardHandler))
	if dagSvc == nil {
		t.Fatal("expected non-nil dagSvc")
	}
	defer dagSvc.WaitAll()

	// Protected branch check (currently on master/main from initTestGitWorktree) -> ErrHarnessProtectedBranchLease (maps to HTTP 409).
	if _, err := dagSvc.StartBatchRun(ctx, controllers.RunHarnessStudioDAGInput{
		ProjectID: pid,
		BatchID:   "batch-wiring-1",
	}); !errors.Is(err, sqlitestore.ErrHarnessProtectedBranchLease) {
		t.Fatalf("expected StartBatchRun on protected branch to fail with ErrHarnessProtectedBranchLease, got %v", err)
	}

	// Switch repo off protected branch onto feat/studio-dag.
	if out, cErr := exec.Command("git", "-C", worktree, "checkout", "-b", "feat/studio-dag").CombinedOutput(); cErr != nil {
		t.Fatalf("git checkout -b feat/studio-dag: %v\n%s", cErr, string(out))
	}

	// Start async batch -> RUNNING, second concurrent start -> ErrStudioDAGBatchBusy (maps to HTTP 409).
	started, err := dagSvc.StartBatchRun(ctx, controllers.RunHarnessStudioDAGInput{
		ProjectID: pid,
		BatchID:   "batch-wiring-1",
	})
	if err != nil {
		t.Fatalf("StartBatchRun on feat/studio-dag: %v", err)
	}
	if started.Status != harnessloop.StudioDAGBatchStatusRunning {
		t.Fatalf("expected RUNNING status, got %q", started.Status)
	}
	select {
	case <-specQACalled:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for async SPEC_QA phase to start")
	}
	if _, busyErr := dagSvc.StartBatchRun(ctx, controllers.RunHarnessStudioDAGInput{
		ProjectID: pid,
		BatchID:   "batch-wiring-1",
	}); !errors.Is(busyErr, harnessloop.ErrStudioDAGBatchBusy) {
		t.Fatalf("expected concurrent StartBatchRun to return ErrStudioDAGBatchBusy, got %v", busyErr)
	}
	close(gateCh)

	finalState, err := dagSvc.WaitBatchRun(ctx, "batch-wiring-1")
	if err != nil {
		t.Fatalf("WaitBatchRun: %v", err)
	}
	if finalState.Status != harnessloop.StudioDAGBatchStatusCompletedWithQuarantine {
		t.Fatalf("expected COMPLETED_WITH_QUARANTINE, got %+v", finalState)
	}
	if _, statErr := os.Stat(filepath.Join(worktree, "Tools", "broken.go")); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("expected quarantined node's Tools/broken.go to be rolled back, statErr=%v", statErr)
	}
	if raw, rErr := os.ReadFile(filepath.Join(worktree, "docs", "design", "spec.json")); rErr != nil || string(raw) != `{"ok":true}` {
		t.Fatalf("expected healthy sibling file preserved, err=%v content=%q", rErr, string(raw))
	}

	// Verify policyAwareFullAutoService automatically enables QuarantineOnStuck under ZERO_TOUCH_DEV_LEASE
	// while keeping MANUAL_GRANTS backward-compatible (commit node-ok's file first so the FullAuto baseline is clean).
	if out, cErr := exec.Command("git", "-C", worktree, "add", "docs/design/spec.json").CombinedOutput(); cErr != nil {
		t.Fatalf("git add spec.json: %v\n%s", cErr, string(out))
	}
	if out, cErr := exec.Command("git", "-C", worktree, "commit", "-m", "checkpoint studio dag output").CombinedOutput(); cErr != nil {
		t.Fatalf("git commit spec.json: %v\n%s", cErr, string(out))
	}
	faBaseRev, _, revErr := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, worktree, nil)
	if revErr != nil {
		t.Fatalf("compute full-auto base rev: %v", revErr)
	}
	baseRev = faBaseRev
	faStuckSess := createWorker("FullAuto Stuck", "Tools/**", sqlitestore.HarnessGuildPipelineTooling)
	faOkSess := createWorker("FullAuto Healthy", "docs/notes/**", sqlitestore.HarnessGuildDesignEconomy)
	coord.DefaultInitialExecFn = func(_ context.Context, req harnessloop.InitialExecRequest) error {
		if req.SessionID == faStuckSess.ID {
			_ = os.MkdirAll(filepath.Join(worktree, "Tools"), 0o755)
			return os.WriteFile(filepath.Join(worktree, "Tools", "fa_broken.go"), []byte("package tools\n"), 0o644)
		}
		_ = os.MkdirAll(filepath.Join(worktree, "docs", "notes"), 0o755)
		return os.WriteFile(filepath.Join(worktree, "docs", "notes", "ok.md"), []byte("ok\n"), 0o644)
	}
	coord.DefaultAutoQAFn = func(_ context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
		if req.SessionID == faStuckSess.ID {
			return harnessloop.QAResult{
				Status:  sqlitestore.HarnessRoundStatusQAFail,
				Summary: "repeated full-auto failure",
				Findings: []sqlitestore.HarnessReviewFinding{
					{ID: "AC-FA", File: "Tools/fa_broken.go", Title: "Broken full-auto tool"},
				},
			}, nil
		}
		return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "notes verified"}, nil
	}

	fullAutoCompat := &harnessloop.UnifiedFullAutoCompat{
		Store:                 store,
		Coordinator:           coord,
		RollbackNodeChangesFn: rollbackFn,
	}
	fullAutoSvc := buildHarnessFullAutoService(store, fullAutoCompat)
	if _, err := fullAutoSvc.Start(ctx, harnessloop.StartFullAutoInput{
		ProjectID:  pid,
		Mode:       sqlitestore.FullAutoModeUntilDone,
		SessionIDs: []domain.SessionID{faStuckSess.ID, faOkSess.ID},
		// Intentionally omit QuarantineOnStuck: policyAwareFullAutoService must infer true from ZERO_TOUCH_DEV_LEASE!
	}); err != nil {
		t.Fatalf("policyAwareFullAutoService.Start under ZERO_TOUCH_DEV_LEASE: %v", err)
	}
	var faSnap sqlitestore.HarnessFullAutoSnapshot
	var lastSnap sqlitestore.HarnessFullAutoSnapshot
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		snap, gErr := fullAutoSvc.GetLatest(ctx, pid)
		if gErr == nil {
			lastSnap = snap
		}
		if gErr == nil && snap.Run != nil && snap.Run.Status != sqlitestore.FullAutoStatusRunning && snap.Run.Status != sqlitestore.FullAutoStatusStopping {
			faSnap = snap
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if faSnap.Run == nil || faSnap.Run.Status != sqlitestore.FullAutoStatusCompleted {
		s1, _ := store.GetHarnessReviewSnapshot(ctx, stuckSess.ID)
		s2, _ := store.GetHarnessReviewSnapshot(ctx, faStuckSess.ID)
		s3, _ := store.GetHarnessReviewSnapshot(ctx, faOkSess.ID)
		t.Fatalf("expected FullAuto under ZERO_TOUCH_DEV_LEASE to complete with quarantine, got lastSnap=%+v run=%+v stuckSess=%+v faStuck=%+v faOk=%+v", lastSnap, lastSnap.Run, s1.State, s2.State, s3.State)
	}
	if _, statErr := os.Stat(filepath.Join(worktree, "Tools", "fa_broken.go")); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("expected FullAuto quarantined session's Tools/fa_broken.go to be rolled back, statErr=%v", statErr)
	}
	if raw, rErr := os.ReadFile(filepath.Join(worktree, "docs", "notes", "ok.md")); rErr != nil || string(raw) != "ok\n" {
		t.Fatalf("expected FullAuto healthy sibling docs/notes/ok.md preserved, err=%v content=%q", rErr, string(raw))
	}
	var sawQuarantinedReason bool
	for _, item := range faSnap.Items {
		if item.SessionID == faStuckSess.ID && strings.Contains(strings.ToLower(item.BlockReason), "quarantined") {
			sawQuarantinedReason = true
		}
	}
	if !sawQuarantinedReason {
		t.Fatalf("expected stuck FullAuto item to carry quarantine block reason, items=%+v", faSnap.Items)
	}
}

func TestHarnessStudioDAGBridge_C8FailClosedAndH7SurfaceManifest(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, _ := initTestGitWorktree(t)
	now := time.Now().UTC().Truncate(time.Second)
	const pid = domain.ProjectID("proj-c8-h7")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: worktree, RegisteredAt: now}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}
	if _, err := store.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
	}); err != nil {
		t.Fatalf("upsert policy: %v", err)
	}

	// C8: buildHarnessIntegratedUATFn MUST fail closed when real_app_test_cmd is unset and no reviewer is wired.
	uatFn := buildHarnessIntegratedUATFn(store)
	uatOut, uatErr := uatFn(ctx, harnessloop.IntegratedUATInvocation{
		ProjectID:           pid,
		BatchID:             "batch-c8",
		RunID:               "uat-c8",
		WorkspaceRoot:       worktree,
		VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
	})
	if uatErr != nil {
		t.Fatalf("unexpected uat error: %v", uatErr)
	}
	if uatOut.Passed {
		t.Fatalf("C8 regression: Phase 4 Integrated UAT auto-passed when real_app_test_cmd was empty: %+v", uatOut)
	}

	// H7: buildSurfaceManifestFn aggregates Phase 3 & Phase 4 completed node handoff payloads (not empty Phase 5 node).
	if _, err := store.UpsertHarnessProductionDAGNodes(ctx, pid, "batch-h7", []sqlitestore.UpsertHarnessProductionDAGNodeInput{
		{
			ID:                "p3-net",
			BatchID:           "batch-h7",
			ProjectID:         pid,
			PhaseNo:           sqlitestore.HarnessDAGPhaseNoSpecialistExec,
			GuildID:           sqlitestore.HarnessGuildNetcodeBackend,
			Title:             "API Server",
			TaskPrompt:        "Build API",
			AllowedFilesScope: "backend/**",
			Status:            sqlitestore.HarnessDAGNodeDone,
			HandoffPayload: map[string]any{
				"serverEndpoints": []string{"http://127.0.0.1:8080/health"},
				"ports":           []int{8080},
				"buildPath":       filepath.Join(t.TempDir(), "server.exe"),
			},
			SeqOrder: 1,
		},
		{
			ID:                "p4-uat",
			BatchID:           "batch-h7",
			ProjectID:         pid,
			PhaseNo:           sqlitestore.HarnessDAGPhaseNoIntegratedUAT,
			GuildID:           sqlitestore.HarnessGuildQAPerfRedTeam,
			Title:             "Integrated UAT",
			TaskPrompt:        "Run UAT",
			AllowedFilesScope: "QA_Artifacts/**",
			Status:            sqlitestore.HarnessDAGNodeDone,
			HandoffPayload: map[string]any{
				"playtestRpcAddr": "127.0.0.1:19999",
				"inputControls":   []map[string]any{{"name": "Attack", "binding": "Mouse0"}},
			},
			SeqOrder: 2,
		},
		{
			ID:                "p5-rt",
			BatchID:           "batch-h7",
			ProjectID:         pid,
			PhaseNo:           sqlitestore.HarnessDAGPhaseNoBlackboxRedTeam,
			GuildID:           sqlitestore.HarnessGuildQAPerfRedTeam,
			Title:             "Red Team",
			TaskPrompt:        "Attack build",
			AllowedFilesScope: "QA_Artifacts/**",
			Status:            sqlitestore.HarnessDAGNodePending,
			SeqOrder:          3,
		},
	}); err != nil {
		t.Fatalf("upsert H7 nodes: %v", err)
	}

	svc := &harnessStudioDAGService{store: store}
	manifest, mErr := svc.buildSurfaceManifestFn(pid, "batch-h7", worktree)(ctx, "rev-1")
	if mErr != nil {
		t.Fatalf("buildSurfaceManifestFn: %v", mErr)
	}
	if len(manifest.ServerEndpoints) != 1 || manifest.ServerEndpoints[0] != "http://127.0.0.1:8080/health" {
		t.Fatalf("expected Phase 3 ServerEndpoints aggregated, got %+v", manifest)
	}
	if len(manifest.Ports) != 1 || manifest.Ports[0] != 8080 {
		t.Fatalf("expected Phase 3 Ports aggregated, got %+v", manifest)
	}
	if manifest.PlaytestRPCAddr != "127.0.0.1:19999" || len(manifest.InputControls) != 1 {
		t.Fatalf("expected Phase 4 RPC & InputControls aggregated, got %+v", manifest)
	}
}

func TestHarnessUnifiedBridge_FreshRunsBriefFallbackAndZeroNodeContinueReplay(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, _ := initTestGitWorktree(t)
	if out, cErr := exec.Command("git", "-C", worktree, "checkout", "-b", "feat/unified-1b").CombinedOutput(); cErr != nil {
		t.Fatalf("git checkout -b: %v\n%s", cErr, string(out))
	}
	now := time.Now().UTC().Truncate(time.Second)
	const pid = domain.ProjectID("proj-unified-1b")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: worktree, RegisteredAt: now}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}
	for _, rc := range []sqlitestore.UpsertRoleConfigInput{
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "EXECUTOR", Provider: "codex", Model: "gpt-6.2-sol"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "RED_TEAM", Provider: "claude-code", Model: "claude-sonnet-4-6"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "CTO", Provider: "codex", Model: "gpt-6-luna"},
	} {
		if _, err := store.UpsertRoleConfig(ctx, rc); err != nil {
			t.Fatalf("upsert role %s: %v", rc.Role, err)
		}
	}

	coord := &harnessloop.Coordinator{
		Store:           store,
		ReadOnlyChecker: fakeReadOnlyChecker{},
		LeaseManager:    &harnessloop.WorkspaceLeaseManager{Store: store},
		Experience:      &harnessloop.ExperienceEngine{Store: store},
	}
	defaults, err := buildHarnessStudioDAGDefaults(store, coord, nil, fakeReadOnlyChecker{}, nil, nil)
	if err != nil {
		t.Fatalf("buildHarnessStudioDAGDefaults: %v", err)
	}
	specQACalls := 0
	failSpecQA := false
	var lastSpecQABrief string
	defaults.specQAFn = func(_ context.Context, inv harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
		specQACalls++
		lastSpecQABrief = inv.Brief
		if failSpecQA {
			return harnessloop.SpecQAOutput{}, errors.New("simulated phase 2 SPEC_QA failure")
		}
		return harnessloop.SpecQAOutput{
			ContractID:         "qc-1b-" + inv.BatchID,
			NormalizedBrief:    inv.Brief,
			AcceptanceCriteria: []sqlitestore.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Contract locked"}},
			ArchitectProvider:  "agy",
			ArchitectModel:     "gemini-4-carbon-high",
		}, nil
	}
	defaults.redTeamFn = nil

	dagSvc := buildHarnessStudioDAGRunner(ctx, store, coord, defaults, nil, nil, slog.New(slog.DiscardHandler))
	if dagSvc == nil {
		t.Fatal("expected non-nil dagSvc")
	}
	defer dagSvc.WaitAll()

	// 1. Negative Proof: fresh standard / full-studio run with 0 DAG nodes, no brief, and no Orchestrator prompt -> ErrHarnessBriefRequired (NOT ErrStudioDAGBatchNotFound!).
	for _, preset := range []string{sqlitestore.HarnessUnifiedPresetStandard, sqlitestore.HarnessUnifiedPresetFullStudio} {
		if _, err := dagSvc.StartUnifiedRun(ctx, controllers.StartUnifiedRunInput{
			ProjectID: pid,
			Preset:    preset,
			RunMode:   sqlitestore.HarnessUnifiedRunModeStep,
		}); !errors.Is(err, controllers.ErrHarnessBriefRequired) {
			t.Fatalf("StartUnifiedRun(%s) without brief/prompt = %v, want ErrHarnessBriefRequired", preset, err)
		}
	}

	// 2. Positive Proof: fresh full-studio run with explicit Brief and 0 DAG nodes starts & pauses cleanly after Phase 1.
	explicitSt, err := dagSvc.StartUnifiedRun(ctx, controllers.StartUnifiedRunInput{
		ProjectID: pid,
		Preset:    sqlitestore.HarnessUnifiedPresetFullStudio,
		RunMode:   sqlitestore.HarnessUnifiedRunModeStep,
		Brief:     "Build inventory crafting loop",
	})
	if err != nil {
		t.Fatalf("StartUnifiedRun(full-studio explicit brief): %v", err)
	}
	paused1, err := dagSvc.WaitUnifiedRun(ctx, explicitSt.BatchID)
	if err != nil {
		t.Fatalf("WaitUnifiedRun phase 1: %v", err)
	}
	if paused1.Status != sqlitestore.HarnessUnifiedStatusAwaitingStepApproval || paused1.CompletedPhase != 1 {
		t.Fatalf("expected paused after phase 1, got %+v", paused1)
	}

	// 3. ContinueUnifiedRun on a 0-node batch paused after Phase 1 MUST NOT fail with ErrStudioDAGBatchNotFound and MUST rebuild hooks cleanly!
	failSpecQA = true
	if _, err := dagSvc.ContinueUnifiedRun(ctx, pid, explicitSt.BatchID); err != nil {
		t.Fatalf("ContinueUnifiedRun after phase 1 (0 DAG nodes): %v", err)
	}
	failed2, err := dagSvc.WaitUnifiedRun(ctx, explicitSt.BatchID)
	if err != nil {
		t.Fatalf("WaitUnifiedRun phase 2 fail: %v", err)
	}
	if failed2.Status != sqlitestore.HarnessUnifiedStatusFailed || !strings.Contains(failed2.ErrorMessage, "simulated phase 2 SPEC_QA failure") {
		t.Fatalf("expected phase 2 failure with rebuilt SpecQAFn, got %+v", failed2)
	}
	if specQACalls != 1 {
		t.Fatalf("expected SpecQAFn called once on ContinueUnifiedRun, got %d", specQACalls)
	}

	// 4. ReplayUnifiedRun after Phase 2 failure with 0 DAG nodes MUST NOT fail with ErrStudioDAGBatchNotFound and MUST rebuild SpecQAFn!
	failSpecQA = false
	if _, err := dagSvc.ReplayUnifiedRun(ctx, controllers.ReplayUnifiedRunInput{
		ProjectID: pid,
		BatchID:   explicitSt.BatchID,
		FromPhase: sqlitestore.HarnessDAGPhaseNoQualityContract,
		RunMode:   sqlitestore.HarnessUnifiedRunModeStep,
		Note:      "retry phase 2 after fix",
	}); err != nil {
		t.Fatalf("ReplayUnifiedRun fromPhase=2 (0 DAG nodes): %v", err)
	}
	replayed2, err := dagSvc.WaitUnifiedRun(ctx, explicitSt.BatchID)
	if err != nil {
		t.Fatalf("WaitUnifiedRun replay phase 2: %v", err)
	}
	if replayed2.Status != sqlitestore.HarnessUnifiedStatusAwaitingStepApproval || replayed2.CompletedPhase != 2 {
		t.Fatalf("expected phase 2 completed & paused after replay, got %+v (err=%q)", replayed2, replayed2.ErrorMessage)
	}
	if specQACalls != 2 {
		t.Fatalf("expected SpecQAFn called twice after replay, got %d", specQACalls)
	}

	// 5. Positive Proof: fresh standard run with NO explicit brief falls back to active Orchestrator session Metadata.Prompt!
	orchSess, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/unified-1b", WorkspacePath: worktree, Prompt: "Orchestrator goblin raid spec"},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatalf("create orchestrator: %v", err)
	}
	orchRun, err := dagSvc.StartUnifiedRun(ctx, controllers.StartUnifiedRunInput{
		ProjectID: pid,
		Preset:    sqlitestore.HarnessUnifiedPresetStandard,
		RunMode:   sqlitestore.HarnessUnifiedRunModeStep,
	})
	if err != nil {
		t.Fatalf("StartUnifiedRun(standard with orchestrator prompt fallback): %v", err)
	}
	if _, err := dagSvc.WaitUnifiedRun(ctx, orchRun.BatchID); err != nil {
		t.Fatalf("WaitUnifiedRun orch phase 1: %v", err)
	}
	if _, err := dagSvc.ContinueUnifiedRun(ctx, pid, orchRun.BatchID); err != nil {
		t.Fatalf("ContinueUnifiedRun orch phase 2: %v", err)
	}
	orchPaused2, err := dagSvc.WaitUnifiedRun(ctx, orchRun.BatchID)
	if err != nil {
		t.Fatalf("WaitUnifiedRun orch phase 2: %v", err)
	}
	if orchPaused2.Status != sqlitestore.HarnessUnifiedStatusAwaitingStepApproval || orchPaused2.CompletedPhase != 2 {
		t.Fatalf("expected orch standard run paused after phase 2, got %+v", orchPaused2)
	}
	if lastSpecQABrief != "Orchestrator goblin raid spec" {
		t.Fatalf("expected SpecQAFn brief from Orchestrator %s prompt, got %q", orchSess.ID, lastSpecQABrief)
	}
}

func TestHarnessUnifiedBridge_RequestIntegrity(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	store, err := openStore(config.Config{DataDir: t.TempDir()}, log)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	const pid = domain.ProjectID("request-integrity")
	worktree := t.TempDir()
	now := time.Now().UTC()
	for id, path := range map[string]string{string(pid): worktree, "other": t.TempDir()} {
		if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: id, Path: path, RegisteredAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	for role, model := range map[string]string{"EXECUTOR": "model-1", "TESTER": "model-2", "RED_TEAM": "model-3", "CTO": "model-4"} {
		if _, err := store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
			ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: role, Provider: "codex", Model: model,
		}); err != nil {
			t.Fatal(err)
		}
	}
	newRoot := func(project domain.ProjectID, prompt string) domain.SessionID {
		t.Helper()
		sess, err := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID: project, Kind: domain.KindOrchestrator, Harness: domain.HarnessCodex,
			Activity: domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
			Metadata: domain.SessionMetadata{Prompt: prompt}, CreatedAt: now, UpdatedAt: now,
		})
		if err != nil {
			t.Fatal(err)
		}
		return sess.ID
	}
	root := newRoot(pid, "session prompt")
	coord := &harnessloop.Coordinator{Store: store, ReadOnlyChecker: fakeReadOnlyChecker{}}
	defaults, err := buildHarnessStudioDAGDefaults(store, coord, nil, fakeReadOnlyChecker{}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var seen harnessloop.SpecQAInvocation
	defaults.specQAFn = func(_ context.Context, inv harnessloop.SpecQAInvocation) (harnessloop.SpecQAOutput, error) {
		seen = inv
		return harnessloop.SpecQAOutput{}, errors.New("stop before locking a contract")
	}
	svc := buildHarnessStudioDAGRunner(ctx, store, coord, defaults, nil, nil, log)
	defer svc.WaitAll()
	in := controllers.StartUnifiedRunInput{ProjectID: pid, RootSessionID: root, Brief: "original task", Preset: "standard", RunMode: "step"}
	t.Run("F07_root_project", func(t *testing.T) {
		req := in
		req.Brief = ""
		if got, err := svc.buildUnifiedRunRequest(ctx, req); err != nil || got.RootSessionID != root || got.Brief != "session prompt" {
			t.Fatalf("same project root = %q, brief = %q, err = %v", got.RootSessionID, got.Brief, err)
		}
		for _, sid := range []domain.SessionID{newRoot("other", "foreign prompt"), "missing"} {
			req.RootSessionID = sid
			if _, err := svc.buildUnifiedRunRequest(ctx, req); err == nil || !strings.Contains(err.Error(), "rootSessionId") {
				t.Errorf("invalid root %q must fail validation, got %v", sid, err)
			}
		}
	})
	for _, action := range []string{"continue", "replay_after_restart", "blank_override", "explicit_override"} {
		t.Run("F06_"+action, func(t *testing.T) {
			st, err := svc.StartUnifiedRun(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			if paused, err := svc.WaitUnifiedRun(ctx, st.BatchID); err != nil || paused.CompletedPhase != 1 {
				t.Fatalf("phase 1: %s, %v", paused.ErrorMessage, err)
			}
			seen = harnessloop.SpecQAInvocation{}
			wantBrief, wantRoot := in.Brief, root
			switch action {
			case "continue":
				_, err = svc.ContinueUnifiedRun(ctx, pid, st.BatchID)
			case "replay_after_restart":
				now = now.Add(time.Minute)
				newRoot(pid, "unrelated newer session")
				svc.defaults.batchRunner = harnessloop.NewStudioDAGBatchRunner(defaults.orchestrator)
				_, err = svc.ReplayUnifiedRun(ctx, controllers.ReplayUnifiedRunInput{ProjectID: pid, BatchID: st.BatchID, FromPhase: 2})
			default:
				override := harnessloop.UnifiedRunRequest{Brief: "  \t", SpecQAFn: defaults.specQAFn}
				if action == "explicit_override" {
					wantBrief, wantRoot = "replacement", newRoot(pid, "replacement prompt")
					override.Brief, override.RootSessionID = wantBrief, wantRoot
				}
				_, err = svc.defaults.batchRunner.ContinueBatchRunWithRequest(ctx, pid, st.BatchID, &override)
			}
			if err != nil {
				t.Fatal(err)
			}
			if _, err := svc.WaitUnifiedRun(ctx, st.BatchID); err != nil || seen.Brief != wantBrief || seen.RootSessionID != wantRoot {
				t.Fatalf("SPEC_QA brief/root = %q/%q, want %q/%q, err = %v", seen.Brief, seen.RootSessionID, wantBrief, wantRoot, err)
			}
		})
	}
	t.Run("F10_pack_validation", func(t *testing.T) {
		st, err := svc.StartUnifiedRun(ctx, in)
		if err != nil {
			t.Fatal(err)
		}
		if paused, err := svc.WaitUnifiedRun(ctx, st.BatchID); err != nil || paused.CompletedPhase != 1 {
			t.Fatalf("phase 1: %s, %v", paused.ErrorMessage, err)
		}
		dir := filepath.Join(worktree, ".agents", "packs")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct {
			yaml string
			want error
		}{
			{"id: generic\ndisplayName: Custom", nil},
			{"id: [", packs.ErrPackInvalid},
			{"id: generic\nallowProtectedVerificationWrite: true", packs.ErrPackProtectedWriteNotAllowed},
			{"id: generic\nverification:\n  protectedVerificationGlobs: ['src/**']", packs.ErrPackScopeConflict},
		} {
			if err := os.WriteFile(filepath.Join(dir, "local.yaml"), []byte(tc.yaml), 0o644); err != nil {
				t.Fatal(err)
			}
			got, err := svc.buildUnifiedRunRequest(ctx, in)
			if !errors.Is(err, tc.want) || (tc.want == nil && got.PackID != "generic") {
				t.Errorf("pack %q: ID = %q, err = %v, want %v", tc.yaml, got.PackID, err, tc.want)
			}
		}
		if _, err := svc.ContinueUnifiedRun(ctx, pid, st.BatchID); !errors.Is(err, packs.ErrPackScopeConflict) {
			t.Errorf("continue with conflicting pack = %v", err)
			svc.WaitAll()
		}
		if _, err := svc.ReplayUnifiedRun(ctx, controllers.ReplayUnifiedRunInput{ProjectID: pid, BatchID: st.BatchID, FromPhase: 2}); !errors.Is(err, packs.ErrPackScopeConflict) {
			t.Errorf("replay with conflicting pack = %v", err)
			svc.WaitAll()
		}
		if cur, err := store.GetHarnessUnifiedRun(ctx, st.BatchID); err != nil || cur.Status != sqlitestore.HarnessUnifiedStatusAwaitingStepApproval {
			t.Fatalf("invalid pack must preserve paused state, got %s, %v", cur.Status, err)
		}
	})
}
