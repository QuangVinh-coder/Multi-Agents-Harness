package harnessloop

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// Compile-time assertions confirming *store.Store satisfies V2 Unified & Trace interfaces.
var (
	_ UnifiedRunStore = (*store.Store)(nil)
	_ BatchTraceStore = (*store.Store)(nil)
)

func writeTestReportArtifact(t *testing.T, ws, name string) EvidenceArtifactInput {
	t.Helper()
	rel := "QA_Artifacts/" + name + "_test_report.json"
	body := []byte(`{"total":2,"passed":2}` + "\n")
	full := filepath.Join(ws, filepath.FromSlash(rel))
	require.NoError(t, os.MkdirAll(filepath.Dir(full), 0o755))
	require.NoError(t, os.WriteFile(full, body, 0o644))
	return EvidenceArtifactInput{
		Kind: "test_report", Producer: store.HarnessEvidenceProducerHarnessRunner,
		FilePath: rel, SHA256: sha256Hex(string(body)),
	}
}

func testFourPolarRolesV2() store.HarnessFourPolarRoles {
	return store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}
}

func TestUnifiedRunner_QuickPreset_SelectedSessionsSharedWorktreeSerializationAndIntegration(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)

	wtA := initV2TestRepo(t, "feat-a", map[string]string{"src/base.txt": "base\n"})
	wtB := initV2TestRepo(t, "feat-b", map[string]string{"src/base.txt": "base\n"})
	wtInt := initV2TestRepo(t, "integration", map[string]string{"src/base.txt": "base\n"})

	pid := domain.ProjectID("proj-unified-quick")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: wtA, RegisteredAt: now}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "echo lint", "echo test"))
	_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: pid, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeWorktree,
	})
	require.NoError(t, err)

	revA, _, err := ComputeWorktreeRevision(ctx, wtA)
	require.NoError(t, err)
	revB, _, err := ComputeWorktreeRevision(ctx, wtB)
	require.NoError(t, err)
	revInt, _, err := ComputeWorktreeRevision(ctx, wtInt)
	require.NoError(t, err)

	// s1 and s2 share wtA (MUST serialize); s3 uses wtB (runs concurrently with wtA); sInt merges after all.
	s1 := createV2SessionWithGrant(t, st, pid, "Quick A1", "feat-a", wtA, "src/**", revA, false)
	s2 := createV2SessionWithGrant(t, st, pid, "Quick A2", "feat-a", wtA, "src/**", revA, false)
	s3 := createV2SessionWithGrant(t, st, pid, "Quick B1", "feat-b", wtB, "src/**", revB, false)
	sInt := createV2SessionWithGrant(t, st, pid, "Quick Int", "integration", wtInt, "src/**", revInt, false)

	var (
		activeWTA     atomic.Int32
		maxActiveWTA  atomic.Int32
		activeTotal   atomic.Int32
		maxActiveTot  atomic.Int32
		mergeCalled   atomic.Bool
		mergedWTCount atomic.Int32
		orderMu       sync.Mutex
		order         []domain.SessionID
	)
	updateMax := func(target *atomic.Int32, cur int32) {
		for {
			old := target.Load()
			if cur <= old || target.CompareAndSwap(old, cur) {
				return
			}
		}
	}

	coord := &Coordinator{
		Store: st,
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "quick qa pass"}, nil
		},
	}
	orch, err := coord.NewStudioDAGOrchestrator()
	require.NoError(t, err)

	_, err = orch.StartUnifiedRun(ctx, UnifiedRunRequest{
		ProjectID:            pid,
		BatchID:              "batch-quick-1",
		PackID:               packs.PackIDGeneric,
		Preset:               store.HarnessUnifiedPresetQuick,
		RunMode:              store.HarnessUnifiedRunModeUnattended,
		SessionIDs:           []domain.SessionID{s1.ID, s2.ID, s3.ID},
		IntegrationSessionID: sInt.ID,
		MaxParallel:          2,
		InitialExecFn: func(_ context.Context, req InitialExecRequest) error {
			tot := activeTotal.Add(1)
			updateMax(&maxActiveTot, tot)
			defer activeTotal.Add(-1)

			if worktreeQueueKey(req.WorktreePath) == worktreeQueueKey(wtA) {
				curA := activeWTA.Add(1)
				updateMax(&maxActiveWTA, curA)
				defer activeWTA.Add(-1)
			}
			time.Sleep(120 * time.Millisecond)
			orderMu.Lock()
			order = append(order, req.SessionID)
			orderMu.Unlock()
			return os.WriteFile(filepath.Join(req.WorktreePath, "src", string(req.SessionID)+".txt"), []byte("done-"+string(req.SessionID)+"\n"), 0o644)
		},
		MergeBranchesFn: func(_ context.Context, _ domain.ProjectID, readyWorktrees []string, _ InitialExecRequest) error {
			mergeCalled.Store(true)
			mergedWTCount.Store(int32(len(readyWorktrees)))
			return nil
		},
	})
	require.NoError(t, err)

	waitCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	finalState, err := orch.WaitUnifiedRun(waitCtx, "batch-quick-1")
	require.NoError(t, err)
	require.Equal(t, store.HarnessUnifiedStatusCompleted, finalState.Status, "err=%q", finalState.ErrorMessage)
	require.Equal(t, store.HarnessDAGPhaseNoSpecialistExec, finalState.CompletedPhase)
	require.Equal(t, int32(1), maxActiveWTA.Load(), "shared worktree wtA MUST serialize strictly")
	require.GreaterOrEqual(t, maxActiveTot.Load(), int32(2), "distinct worktrees wtA & wtB MUST run in parallel")
	require.True(t, mergeCalled.Load(), "integration session MUST invoke MergeBranchesFn")
	require.Equal(t, int32(2), mergedWTCount.Load(), "both wtA and wtB must be passed to integration merge")
	require.Len(t, order, 4)
	require.Equal(t, sInt.ID, order[len(order)-1], "integration session MUST execute last")
}

func TestUnifiedRunner_StandardStepMode_AndFullStudio6Phases(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)
	roles := testFourPolarRolesV2()

	t.Run("standard_preset_with_step_mode_pauses_and_stops_after_phase_4", func(t *testing.T) {
		dir := initV2TestRepo(t, "dev", map[string]string{"README.md": "std\n"})
		pid := domain.ProjectID("proj-unified-std-step")
		require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
		_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
			ProjectID: pid, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
		})
		require.NoError(t, err)

		var redTeamCalled, releaseCalled atomic.Bool
		orch := &StudioDAGOrchestrator{Store: st}
		_, err = orch.StartUnifiedRun(ctx, UnifiedRunRequest{
			ProjectID:      pid,
			BatchID:        "batch-std-step",
			PackID:         packs.PackIDGeneric,
			Preset:         store.HarnessUnifiedPresetStandard,
			RunMode:        store.HarnessUnifiedRunModeStep,
			WorkspaceRoot:  dir,
			Brief:          "Standard 4-phase feature",
			FourPolarRoles: &roles,
			InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{{
				ID: "std-n1", PhaseNo: 3, GuildID: "07", Title: "Build feature", TaskPrompt: "Write src/feat.go", AllowedFilesScope: "src/**",
			}},
			SpecQAFn: func(_ context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
				return SpecQAOutput{ContractID: "qc-std-1", NormalizedBrief: inv.Brief, AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Works"}}}, nil
			},
			SpecialistExecFn: func(_ context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
				p := filepath.Join(inv.WorkspaceRoot, "src", "feat.go")
				require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
				require.NoError(t, os.WriteFile(p, []byte("package src\n"), 0o644))
				return SpecialistTurnOutput{EvidenceArtifacts: []EvidenceArtifactInput{writeTestReportArtifact(t, inv.WorkspaceRoot, "std")}}, nil
			},
			GuildQAFn: func(_ context.Context, _ GuildQAInvocation) (QAResult, error) {
				return QAResult{Status: "QA_PASS", Summary: "ok"}, nil
			},
			IntegratedUATFn: func(_ context.Context, _ IntegratedUATInvocation) (IntegratedUATOutput, error) {
				return IntegratedUATOutput{Passed: true, Summary: "phase 4 uat ok"}, nil
			},
			RunRedTeamHackerFn: func(_ context.Context, _ RedTeamTurnInvocation) (RedTeamTurnOutput, error) {
				redTeamCalled.Store(true)
				return RedTeamTurnOutput{Status: RedTeamStatusPass}, nil
			},
			ReleaseMergeFn: func(_ context.Context, _ domain.ProjectID, _, rev string, _ []store.HarnessProductionDAGNode) (string, error) {
				releaseCalled.Store(true)
				return rev, nil
			},
		})
		require.NoError(t, err)

		// Step mode pauses after Phase 1, Phase 2, Phase 3 -> completes after Phase 4!
		for _, expectedPause := range []int{1, 2, 3} {
			stPaused, wErr := orch.WaitUnifiedRun(ctx, "batch-std-step")
			require.NoError(t, wErr)
			require.Equal(t, store.HarnessUnifiedStatusAwaitingStepApproval, stPaused.Status, "err=%q", stPaused.ErrorMessage)
			require.Equal(t, expectedPause, stPaused.PausedAtPhase)
			require.Equal(t, expectedPause, stPaused.CompletedPhase)

			_, cErr := orch.ContinueBatchRun(ctx, pid, "batch-std-step")
			require.NoError(t, cErr)
		}

		finalSt, err := orch.WaitUnifiedRun(ctx, "batch-std-step")
		require.NoError(t, err)
		require.Equal(t, store.HarnessUnifiedStatusCompleted, finalSt.Status)
		require.Equal(t, store.HarnessDAGPhaseNoIntegratedUAT, finalSt.CompletedPhase)
		require.False(t, redTeamCalled.Load(), "standard preset MUST stop after Phase 4 (no Red-Team)")
		require.False(t, releaseCalled.Load(), "standard preset MUST stop after Phase 4 (no Release Distill)")

		traces, err := st.ListHarnessBatchTraces(ctx, store.ListHarnessBatchTracesFilter{BatchID: "batch-std-step"})
		require.NoError(t, err)
		var pausedCount int
		for _, tr := range traces {
			if tr.StepKind == TraceStepPhasePausedStep {
				pausedCount++
			}
		}
		require.Equal(t, 3, pausedCount)
	})

	t.Run("full_studio_preset_runs_all_6_phases_with_monotonic_trace", func(t *testing.T) {
		dir := initV2TestRepo(t, "dev", map[string]string{"README.md": "full\n"})
		pid := domain.ProjectID("proj-unified-full6")
		require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
		_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
			ProjectID: pid, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
		})
		require.NoError(t, err)

		var sawPhase5, sawPhase6 atomic.Bool
		orch := &StudioDAGOrchestrator{Store: st}
		_, err = orch.StartUnifiedRun(ctx, UnifiedRunRequest{
			ProjectID:      pid,
			BatchID:        "batch-full-6",
			PackID:         packs.PackIDGeneric,
			Preset:         store.HarnessUnifiedPresetFullStudio,
			RunMode:        store.HarnessUnifiedRunModeUnattended,
			WorkspaceRoot:  dir,
			Brief:          "Full 6-phase studio run",
			FourPolarRoles: &roles,
			InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{{
				ID: "f6-n1", PhaseNo: 3, GuildID: "07", Title: "Build module", TaskPrompt: "Write src/mod.go", AllowedFilesScope: "src/**",
			}},
			SpecQAFn: func(_ context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
				return SpecQAOutput{ContractID: "qc-f6", NormalizedBrief: inv.Brief}, nil
			},
			SpecialistExecFn: func(_ context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
				p := filepath.Join(inv.WorkspaceRoot, "src", "mod.go")
				require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
				require.NoError(t, os.WriteFile(p, []byte("package src\n"), 0o644))
				return SpecialistTurnOutput{EvidenceArtifacts: []EvidenceArtifactInput{writeTestReportArtifact(t, inv.WorkspaceRoot, "f6")}}, nil
			},
			GuildQAFn: func(_ context.Context, _ GuildQAInvocation) (QAResult, error) {
				return QAResult{Status: "QA_PASS"}, nil
			},
			IntegratedUATFn: func(_ context.Context, _ IntegratedUATInvocation) (IntegratedUATOutput, error) {
				return IntegratedUATOutput{Passed: true, Summary: "uat ok"}, nil
			},
			SurfaceManifest: SurfaceManifest{ProjectID: string(pid), PlaytestRPCAddr: "127.0.0.1:19091"},
			RunRedTeamHackerFn: func(_ context.Context, _ RedTeamTurnInvocation) (RedTeamTurnOutput, error) {
				sawPhase5.Store(true)
				return RedTeamTurnOutput{Status: RedTeamStatusPass, Summary: "no vulns"}, nil
			},
			ReleaseMergeFn: func(_ context.Context, _ domain.ProjectID, _, rev string, _ []store.HarnessProductionDAGNode) (string, error) {
				sawPhase6.Store(true)
				return rev, nil
			},
		})
		require.NoError(t, err)

		finalSt, err := orch.WaitUnifiedRun(ctx, "batch-full-6")
		require.NoError(t, err)
		require.Equal(t, store.HarnessUnifiedStatusCompleted, finalSt.Status, "err=%q", finalSt.ErrorMessage)
		require.Equal(t, store.HarnessDAGPhaseNoReleaseDistill, finalSt.CompletedPhase)
		require.True(t, sawPhase5.Load())
		require.True(t, sawPhase6.Load())

		traces, err := st.ListHarnessBatchTraces(ctx, store.ListHarnessBatchTracesFilter{BatchID: "batch-full-6"})
		require.NoError(t, err)
		require.NotEmpty(t, traces)
		for i := 1; i < len(traces); i++ {
			require.Greater(t, traces[i].Seq, traces[i-1].Seq, "batch traces must have strictly monotonic seq")
		}
		require.Equal(t, TraceStepBatchStart, traces[0].StepKind)
		require.Equal(t, TraceStepBatchEnd, traces[len(traces)-1].StepKind)
	})
}

func TestUnifiedRunner_UnattendedBudgetStop_AndReplayFromFailedNode(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)
	roles := testFourPolarRolesV2()

	t.Run("unattended_budget_exceeded_halts_at_clean_boundary", func(t *testing.T) {
		dir := initV2TestRepo(t, "dev", map[string]string{"README.md": "budget\n"})
		pid := domain.ProjectID("proj-unified-budget")
		require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
		var tokens atomic.Int32
		var phase3Ran atomic.Bool
		orch := &StudioDAGOrchestrator{Store: st}
		_, err := orch.StartUnifiedRun(ctx, UnifiedRunRequest{
			ProjectID: pid, BatchID: "batch-budget", PackID: packs.PackIDGeneric,
			Preset: store.HarnessUnifiedPresetStandard, RunMode: store.HarnessUnifiedRunModeUnattended,
			WorkspaceRoot: dir, FourPolarRoles: &roles, MaxTokenBudget: 1000,
			TokenUsageFn: func(_ context.Context, _ string) int { return int(tokens.Load()) },
			InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{{
				ID: "b-n1", PhaseNo: 3, GuildID: "07", Title: "Task", TaskPrompt: "Do task", AllowedFilesScope: "src/**",
			}},
			SpecQAFn: func(_ context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
				tokens.Store(1500) // Exceeds 1000 budget right as Phase 2 finishes!
				return SpecQAOutput{ContractID: "qc-budget", NormalizedBrief: inv.Brief}, nil
			},
			SpecialistExecFn: func(_ context.Context, _ SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
				phase3Ran.Store(true)
				return SpecialistTurnOutput{}, nil
			},
		})
		require.NoError(t, err)
		finalSt, err := orch.WaitUnifiedRun(ctx, "batch-budget")
		require.NoError(t, err)
		require.Equal(t, store.HarnessUnifiedStatusBudgetExceeded, finalSt.Status)
		require.Equal(t, 1500, finalSt.TokensUsed)
		require.False(t, phase3Ran.Load())
	})

	t.Run("stop_batch_run_transitions_stopping_to_stopped_at_turn_boundary", func(t *testing.T) {
		dir := initV2TestRepo(t, "dev", map[string]string{"README.md": "stop\n"})
		pid := domain.ProjectID("proj-unified-stop")
		require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))

		entered := make(chan struct{})
		release := make(chan struct{})
		var phase4Ran atomic.Bool
		orch := &StudioDAGOrchestrator{Store: st}
		_, err := orch.StartUnifiedRun(ctx, UnifiedRunRequest{
			ProjectID: pid, BatchID: "batch-stop", PackID: packs.PackIDGeneric,
			Preset: store.HarnessUnifiedPresetStandard, RunMode: store.HarnessUnifiedRunModeUnattended,
			WorkspaceRoot: dir, FourPolarRoles: &roles,
			InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{{
				ID: "stop-n1", PhaseNo: 3, GuildID: "07", Title: "In-flight", TaskPrompt: "Work", AllowedFilesScope: "src/**",
			}},
			SpecQAFn: func(_ context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
				return SpecQAOutput{ContractID: "qc-stop", NormalizedBrief: inv.Brief}, nil
			},
			SpecialistExecFn: func(_ context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
				close(entered)
				<-release
				p := filepath.Join(inv.WorkspaceRoot, "src", "ok.go")
				require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
				require.NoError(t, os.WriteFile(p, []byte("package src\n"), 0o644))
				return SpecialistTurnOutput{EvidenceArtifacts: []EvidenceArtifactInput{writeTestReportArtifact(t, inv.WorkspaceRoot, "stop")}}, nil
			},
			GuildQAFn: func(_ context.Context, _ GuildQAInvocation) (QAResult, error) {
				return QAResult{Status: "QA_PASS"}, nil
			},
			IntegratedUATFn: func(_ context.Context, _ IntegratedUATInvocation) (IntegratedUATOutput, error) {
				phase4Ran.Store(true)
				return IntegratedUATOutput{Passed: true}, nil
			},
		})
		require.NoError(t, err)
		<-entered

		stoppingSt, err := orch.StopBatchRun(ctx, pid, "batch-stop")
		require.NoError(t, err)
		require.Equal(t, store.HarnessUnifiedStatusStopping, stoppingSt.Status)
		close(release)

		stoppedSt, err := orch.WaitUnifiedRun(ctx, "batch-stop")
		require.NoError(t, err)
		require.Equal(t, store.HarnessUnifiedStatusStopped, stoppedSt.Status)
		require.NotNil(t, stoppedSt.StoppedAt)
		require.False(t, phase4Ran.Load(), "StopBatchRun must halt cleanly before Phase 4")
	})

	t.Run("replay_from_failed_node_preserves_upstream_done_and_append_only_trace", func(t *testing.T) {
		dir := initV2TestRepo(t, "dev", map[string]string{"README.md": "replay\n"})
		pid := domain.ProjectID("proj-unified-replay")
		require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
		_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
			ProjectID: pid, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
			MaxRepairIterations: 1,
		})
		require.NoError(t, err)

		var specQACount, nodeACount, nodeBCount atomic.Int32
		var failNodeB atomic.Bool
		failNodeB.Store(true)

		orch := &StudioDAGOrchestrator{Store: st}
		_, err = orch.StartUnifiedRun(ctx, UnifiedRunRequest{
			ProjectID: pid, BatchID: "batch-replay", PackID: packs.PackIDGeneric,
			Preset: store.HarnessUnifiedPresetStandard, RunMode: store.HarnessUnifiedRunModeUnattended,
			WorkspaceRoot: dir, FourPolarRoles: &roles, DisableQuarantine: true, MaxRepairIterations: 1,
			InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{
				{ID: "node-a", PhaseNo: 3, GuildID: "01", Title: "Upstream A", TaskPrompt: "Write docs/a.md", AllowedFilesScope: "docs/**", SeqOrder: 1},
				{ID: "node-b", PhaseNo: 3, GuildID: "07", Title: "Downstream B", TaskPrompt: "Write src/b.go", DependsOnNodeIDs: []string{"node-a"}, AllowedFilesScope: "src/**", SeqOrder: 2},
			},
			SpecQAFn: func(_ context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
				specQACount.Add(1)
				return SpecQAOutput{ContractID: "qc-replay", NormalizedBrief: inv.Brief}, nil
			},
			SpecialistExecFn: func(_ context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
				if inv.Context.Node.ID == "node-a" {
					nodeACount.Add(1)
					p := filepath.Join(inv.WorkspaceRoot, "docs", "a.md")
					require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
					require.NoError(t, os.WriteFile(p, []byte("# A\n"), 0o644))
					return SpecialistTurnOutput{EvidenceArtifacts: []EvidenceArtifactInput{writeTestReportArtifact(t, inv.WorkspaceRoot, "node_a")}}, nil
				}
				nodeBCount.Add(1)
				if failNodeB.Load() {
					return SpecialistTurnOutput{}, fmt.Errorf("simulated failure on node-b")
				}
				p := filepath.Join(inv.WorkspaceRoot, "src", "b.go")
				require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
				require.NoError(t, os.WriteFile(p, []byte("package src\n"), 0o644))
				return SpecialistTurnOutput{EvidenceArtifacts: []EvidenceArtifactInput{writeTestReportArtifact(t, inv.WorkspaceRoot, "node_b")}}, nil
			},
			GuildQAFn: func(_ context.Context, _ GuildQAInvocation) (QAResult, error) {
				return QAResult{Status: "QA_PASS"}, nil
			},
			IntegratedUATFn: func(_ context.Context, _ IntegratedUATInvocation) (IntegratedUATOutput, error) {
				return IntegratedUATOutput{Passed: true, Summary: "replay uat ok"}, nil
			},
		})
		require.NoError(t, err)

		failedSt, err := orch.WaitUnifiedRun(ctx, "batch-replay")
		require.NoError(t, err)
		require.Equal(t, store.HarnessUnifiedStatusFailed, failedSt.Status)
		require.Equal(t, []string{"node-a"}, failedSt.DoneNodes)
		require.Equal(t, []string{"node-b"}, failedSt.BlockedNodes)

		preReplayTraces, err := st.ListHarnessBatchTraces(ctx, store.ListHarnessBatchTracesFilter{BatchID: "batch-replay"})
		require.NoError(t, err)
		preCount := len(preReplayTraces)
		require.Greater(t, preCount, 0)

		// Fix node-b and replay ONLY from node-b!
		failNodeB.Store(false)
		_, err = orch.ReplayBatchRun(ctx, ReplayUnifiedRunRequest{
			ProjectID: pid, BatchID: "batch-replay", FromNodeID: "node-b", ResetDownstream: true, Note: "retrying node-b",
		})
		require.NoError(t, err)

		replayedSt, err := orch.WaitUnifiedRun(ctx, "batch-replay")
		require.NoError(t, err)
		require.Equal(t, store.HarnessUnifiedStatusCompleted, replayedSt.Status, "err=%q", replayedSt.ErrorMessage)
		require.Equal(t, store.HarnessDAGPhaseNoIntegratedUAT, replayedSt.CompletedPhase)
		require.Equal(t, int32(1), specQACount.Load(), "locked QualityContract MUST be preserved across replay")
		require.Equal(t, int32(1), nodeACount.Load(), "upstream DONE node-a MUST NOT re-run on replay")
		require.Equal(t, int32(2), nodeBCount.Load(), "node-b MUST re-run once on replay")

		allTraces, err := st.ListHarnessBatchTraces(ctx, store.ListHarnessBatchTracesFilter{BatchID: "batch-replay"})
		require.NoError(t, err)
		require.Greater(t, len(allTraces), preCount, "batch traces must remain append-only")
		var sawReplay bool
		for i, tr := range allTraces {
			if i > 0 {
				require.Greater(t, tr.Seq, allTraces[i-1].Seq)
			}
			if tr.StepKind == TraceStepNodeReplay && tr.NodeID == "node-b" {
				sawReplay = true
			}
		}
		require.True(t, sawReplay, "expected NODE_REPLAY trace entry")
	})
}
