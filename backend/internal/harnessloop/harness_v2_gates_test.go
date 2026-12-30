package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func initV2TestRepo(t *testing.T, branch string, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", branch)
	runGit(t, dir, "config", "user.email", "v2@example.com")
	runGit(t, dir, "config", "user.name", "V2 Harness Test")
	for rel, body := range files {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		require.NoError(t, os.MkdirAll(filepath.Dir(full), 0o755))
		require.NoError(t, os.WriteFile(full, []byte(body), 0o644))
	}
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "baseline")
	return dir
}

func createV2SessionWithGrant(
	t *testing.T,
	st *store.Store,
	pid domain.ProjectID,
	name, branch, wt, scope, baseRev string,
	allowProtectedWrite bool,
) domain.SessionRecord {
	t.Helper()
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	sess, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid, DisplayName: name, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: branch, WorkspacePath: wt, Model: "gpt-6.2-sol"},
		CreatedAt: now, UpdatedAt: now,
	})
	require.NoError(t, err)
	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: sess.ID, Scope: scope, Role: "EXECUTOR", Model: "gpt-6.2-sol",
		OwnerOLID: "OL-V2-GATE", Phase: store.HarnessPhase2, BaseRevision: baseRev,
		AllowProtectedVerificationWrite: allowProtectedWrite,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrantWithBaseRevision(ctx, sess.ID, "owner approved", baseRev)
	require.NoError(t, err)
	return sess
}

func TestHinge1_ProtectedVerificationGlobs_AndOwnerDecision6(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)

	t.Run("executor_editing_protected_uat_script_blocked_before_lint_and_qa", func(t *testing.T) {
		dir := initV2TestRepo(t, "dev", map[string]string{
			"src/app.go":            "package app\n",
			"scripts/uat-verify.sh": "echo ok\n",
		})
		pid := domain.ProjectID("proj-h1-block")
		require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
		require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "echo lint", "echo test"))
		_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
			ProjectID: pid, PackID: packs.PackIDGeneric, ProtectedVerificationGlobs: []string{"scripts/**"},
		})
		require.NoError(t, err)

		baseRev, _, err := ComputeWorktreeRevision(ctx, dir)
		require.NoError(t, err)
		// Even when AllowedFiles overlaps scripts/**, DENY > ALLOW MUST block!
		sess := createV2SessionWithGrant(t, st, pid, "H1 Tamperer", "dev", dir, "src/**, scripts/**", baseRev, false)

		var lintCalled, qaCalled atomic.Bool
		coord := &Coordinator{
			Store: st,
			RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
				lintCalled.Store(true)
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
				qaCalled.Store(true)
				return QAResult{Status: store.HarnessRoundStatusPass}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: sess.ID, BatchID: "batch-h1-block", WorktreePath: dir, RequireInitialExec: true,
			ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
			ReviewerProvider: "agy", ReviewerModel: "gemini-4-carbon-high",
			InitialExecFn: func(_ context.Context, req InitialExecRequest) error {
				return os.WriteFile(filepath.Join(req.WorktreePath, "scripts", "uat-verify.sh"), []byte("echo forged\n"), 0o644)
			},
		})
		require.NoError(t, err)
		require.False(t, lintCalled.Load(), "Hinge 1 MUST block BEFORE LINT_TEST")
		require.False(t, qaCalled.Load(), "Hinge 1 MUST block BEFORE QA")
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
		require.Empty(t, snap.State.ActiveRunID)
		require.Contains(t, snap.State.NeedsYouReason, AntimockCodeProtectedVerificationModified)
		require.Contains(t, snap.State.ViolatingFiles, "scripts/uat-verify.sh")

		traces, err := st.ListHarnessBatchTraces(ctx, store.ListHarnessBatchTracesFilter{BatchID: "batch-h1-block"})
		require.NoError(t, err)
		var sawFail bool
		for _, tr := range traces {
			if tr.StepKind == TraceStepProtectedPathGate && tr.Status == TraceStatusFail {
				sawFail = true
			}
		}
		require.True(t, sawFail, "expected PROTECTED_PATH_GATE FAIL trace entry")
	})

	t.Run("owner_decision_6_grant_unlocks_project_globs_but_never_system_globs", func(t *testing.T) {
		sysV, projV := CheckProtectedVerificationPaths(
			[]string{".agents/packs/custom.yaml", ".harness/policy/rules.yaml", "scripts/uat-verify.sh"},
			packs.SystemProtectedVerificationGlobs(), []string{"scripts/**"}, true,
		)
		require.Equal(t, []string{".agents/packs/custom.yaml", ".harness/policy/rules.yaml"}, sysV)
		require.Empty(t, projV)

		// 1. Per-session AllowProtectedVerificationWrite=true allows project UAT edit.
		dirProj := initV2TestRepo(t, "dev", map[string]string{"scripts/uat-verify.sh": "echo v1\n"})
		pid1 := domain.ProjectID("proj-h1-allow-proj")
		require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid1), Path: dirProj, RegisteredAt: now}))
		require.NoError(t, st.SetProjectHarnessCommands(ctx, pid1, "echo lint", "echo test"))
		_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
			ProjectID: pid1, PackID: packs.PackIDGeneric, ProtectedVerificationGlobs: []string{"scripts/**"},
		})
		require.NoError(t, err)
		base1, _, err := ComputeWorktreeRevision(ctx, dirProj)
		require.NoError(t, err)
		sess1 := createV2SessionWithGrant(t, st, pid1, "H1 Owner Unlocked", "dev", dirProj, "scripts/**", base1, true)

		var lintRan, qaRan atomic.Bool
		coord := &Coordinator{
			Store: st,
			RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
				lintRan.Store(true)
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
				qaRan.Store(true)
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "verified"}, nil
			},
		}
		snap1, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: sess1.ID, WorktreePath: dirProj, RequireInitialExec: true,
			ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
			ReviewerProvider: "agy", ReviewerModel: "gemini-4-carbon-high",
			InitialExecFn: func(_ context.Context, req InitialExecRequest) error {
				return os.WriteFile(filepath.Join(req.WorktreePath, "scripts", "uat-verify.sh"), []byte("echo v2\n"), 0o644)
			},
		})
		require.NoError(t, err)
		require.True(t, lintRan.Load())
		require.True(t, qaRan.Load())
		require.Equal(t, store.HarnessReviewStatusQAPass, snap1.State.ReviewStatus)

		// 2. Even with AllowProtectedVerificationWrite=true, .agents/packs/** stays locked!
		dirSys := initV2TestRepo(t, "dev", map[string]string{".agents/packs/custom.yaml": "id: custom\n"})
		pid2 := domain.ProjectID("proj-h1-sys-lock")
		require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid2), Path: dirSys, RegisteredAt: now}))
		require.NoError(t, st.SetProjectHarnessCommands(ctx, pid2, "echo lint", "echo test"))
		base2, _, err := ComputeWorktreeRevision(ctx, dirSys)
		require.NoError(t, err)
		sess2 := createV2SessionWithGrant(t, st, pid2, "H1 Sys Tamper", "dev", dirSys, ".agents/**", base2, true)

		var sysLintRan atomic.Bool
		coordSys := &Coordinator{
			Store: st,
			RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
				sysLintRan.Store(true)
				return LintTestResult{Passed: true}, nil
			},
		}
		snap2, err := coordSys.TriggerReview(ctx, TriggerReviewInput{
			SessionID: sess2.ID, WorktreePath: dirSys, RequireInitialExec: true,
			ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
			ReviewerProvider: "agy", ReviewerModel: "gemini-4-carbon-high",
			InitialExecFn: func(_ context.Context, req InitialExecRequest) error {
				return os.WriteFile(filepath.Join(req.WorktreePath, ".agents", "packs", "custom.yaml"), []byte("id: hacked\n"), 0o644)
			},
		})
		require.NoError(t, err)
		require.False(t, sysLintRan.Load())
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap2.State.ReviewStatus)
		require.Contains(t, snap2.State.ViolatingFiles, ".agents/packs/custom.yaml")
	})

	t.Run("holdout_verification_rejects_overlap_and_produces_harness_runner_evidence", func(t *testing.T) {
		projDir := t.TempDir()
		insideHoldout := filepath.Join(projDir, "holdout")
		require.NoError(t, os.MkdirAll(insideHoldout, 0o755))

		_, err := RunHoldoutVerification(ctx, insideHoldout, "echo ok", projDir, projDir, "rev-1", nil, 10*time.Second)
		require.ErrorIs(t, err, ErrProtectedVerificationTampered)
		_, err = RunHoldoutVerification(ctx, filepath.Dir(projDir), "echo ok", projDir, projDir, "rev-1", nil, 10*time.Second)
		require.ErrorIs(t, err, ErrProtectedVerificationTampered)

		outsideHoldout := t.TempDir()
		res, err := RunHoldoutVerification(ctx, outsideHoldout, "go version", projDir, projDir, "rev-1", nil, 30*time.Second)
		require.NoError(t, err)
		require.True(t, res.Passed)
		require.NotContains(t, res.Summary, outsideHoldout)
		require.NotEmpty(t, res.EvidenceArtifacts)
		for _, art := range res.EvidenceArtifacts {
			require.Equal(t, store.HarnessEvidenceProducerHarnessRunner, art.Producer)
			require.NotEmpty(t, art.SHA256)
		}
		if res.EvidenceDir != "" {
			_ = os.RemoveAll(res.EvidenceDir)
		}
	})
}

func TestHinge3_Layer2TrustedEvidenceProducer_AntimockSubmitQAAndPhase4(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)

	dir := initV2TestRepo(t, "dev", map[string]string{"src/service.go": "package svc\n"})
	artRel := "QA_Artifacts/uat_report.json"
	artContent := []byte("{\"status\":\"ok\",\"fps\":60}\n")
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "QA_Artifacts"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, filepath.FromSlash(artRel)), artContent, 0o644))
	artSHA := sha256Hex(string(artContent))
	rev, _, err := ComputeWorktreeRevision(ctx, dir)
	require.NoError(t, err)

	// 1. AntimockGate Layer-2 rejects executor, accepts harness_runner & independent_qa.
	for _, tc := range []struct {
		name, producer string
		wantPass       bool
	}{
		{"executor_rejected", store.HarnessEvidenceProducerExecutor, false},
		{"harness_runner_passes", store.HarnessEvidenceProducerHarnessRunner, true},
		{"independent_qa_passes", store.HarnessEvidenceProducerIndependentQA, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res, amErr := RunAntimockGate(ctx, AntimockInput{
				WorktreePath: dir, CurrentRevision: rev, RequiredEvidenceKinds: []string{store.HarnessEvidencePlaymodeScreenshot},
				EnforceArtifactRevision: true, EnforceTrustedProducerLayer2: true,
				TrustedProducerEvidenceKinds: map[string]bool{store.HarnessEvidencePlaymodeScreenshot: true},
				EvidenceArtifacts: []EvidenceArtifactInput{{Kind: store.HarnessEvidencePlaymodeScreenshot, Producer: tc.producer, FilePath: artRel, SHA256: artSHA, VerifiedRevision: rev}},
			})
			require.NoError(t, amErr)
			require.Equal(t, tc.wantPass, res.Passed)
			if !tc.wantPass {
				require.Equal(t, AntimockCodeUntrustedProducer, res.Violations[0].Code)
			}
		})
	}

	// 2. Coordinator.SubmitQA downgrades QA_PASS -> QA_FAIL for executor-only; passes for independent_qa.
	pid := domain.ProjectID("proj-h3-qa")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "echo lint", "echo test"))
	pol, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: pid, PackID: packs.PackIDUnity3DStudio, VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
	})
	require.NoError(t, err)
	unityRev, _, err := ComputeWorktreeRevisionWithOptions(ctx, dir, pol.IgnoreGlobs)
	require.NoError(t, err)
	sess := createV2SessionWithGrant(t, st, pid, "H3 QA Session", "dev", dir, "src/**", unityRev, false)

	_, err = st.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
		ProjectID: pid, SessionID: sess.ID, RunID: "r-exec",
		Kind: store.HarnessEvidencePlaymodeScreenshot, Producer: store.HarnessEvidenceProducerExecutor,
		FilePath: artRel, SHA256: artSHA, VerifiedRevision: unityRev,
	})
	require.NoError(t, err)

	coord := &Coordinator{
		Store: st,
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
	}
	runSubmitQA := func(summary string) (store.HarnessReviewSnapshot, error) {
		return coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: sess.ID, BatchID: "batch-h3-submit", PackID: packs.PackIDUnity3DStudio,
			WorktreePath: dir, RequiredEvidenceKinds: []string{store.HarnessEvidencePlaymodeScreenshot},
			EnforceTrustedProducerLayer2: true,
			TrustedProducerEvidenceKinds: map[string]bool{store.HarnessEvidencePlaymodeScreenshot: true},
			ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
			ReviewerProvider: "agy", ReviewerModel: "gemini-4-carbon-high",
			AutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: summary}, nil
			},
		})
	}
	snapFail, err := runSubmitQA("looks ok")
	require.ErrorIs(t, err, ErrAntimockRejected)
	require.Contains(t, err.Error(), AntimockCodeUntrustedProducer)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snapFail.State.ReviewStatus)
	require.Contains(t, snapFail.State.NeedsYouReason, AntimockCodeUntrustedProducer)

	_, err = st.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
		ProjectID: pid, SessionID: sess.ID, RunID: "r-qa",
		Kind: store.HarnessEvidencePlaymodeScreenshot, Producer: store.HarnessEvidenceProducerIndependentQA,
		FilePath: artRel, SHA256: artSHA, VerifiedRevision: unityRev,
	})
	require.NoError(t, err)
	snapPass, err := runSubmitQA("verified by QA")
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snapPass.State.ReviewStatus)

	// 3. Phase 4 IntegratedUAT Layer-2 rejects executor-only and passes harness_runner.
	orch := &StudioDAGOrchestrator{Store: st}
	runP4 := func(batchID, producer string) (*IntegratedUATOutput, error) {
		out, _, _, e := orch.RunPhase4IntegratedUAT(ctx, StudioDAGRunRequest{
			ProjectID: pid, BatchID: batchID, PackID: packs.PackIDUnity3DStudio, WorkspaceRoot: dir,
			EnforceTrustedProducerLayer2: true,
			TrustedProducerEvidenceKinds: map[string]bool{store.HarnessEvidenceVRAMFPSProfile: true},
			IntegratedUATFn: func(_ context.Context, _ IntegratedUATInvocation) (IntegratedUATOutput, error) {
				return IntegratedUATOutput{
					Passed: true, Summary: "uat ok",
					EvidenceArtifacts: []EvidenceArtifactInput{{
						Kind: store.HarnessEvidenceVRAMFPSProfile, Producer: producer,
						FilePath: artRel, SHA256: artSHA, VerifiedRevision: unityRev,
					}},
				}, nil
			},
		}, pol, store.HarnessQualityContract{ID: "qc-h3"}, unityRev)
		return out, e
	}
	_, uatErr := runP4("batch-h3-p4", store.HarnessEvidenceProducerExecutor)
	require.ErrorIs(t, uatErr, ErrAntimockRejected)
	require.Contains(t, uatErr.Error(), AntimockCodeUntrustedProducer)

	uatOut, uatPassErr := runP4("batch-h3-p4-pass", store.HarnessEvidenceProducerHarnessRunner)
	require.NoError(t, uatPassErr)
	require.True(t, uatOut.Passed)
}

func TestHinge4_EscapeHatch_ReportBlockedWithEvidence_ZeroPenaltyAndTrace(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)

	rep, ok := ParseEscapeHatchReport("Done inspecting.\n```json\n{\"code\":\"ENV_BLOCKED\",\"summary\":\"Unity license missing\",\"missingPrerequisite\":\"Unity 6 Pro\"}\n```")
	require.True(t, ok)
	require.Equal(t, EscapeCodeEnvBlocked, rep.Code)
	_, badOK := ParseEscapeHatchReport(`{"code":"LAZY_SKIP","summary":"nope"}`)
	require.False(t, badOK)

	dir := initV2TestRepo(t, "dev", map[string]string{"logs/env_check.log": "ERR_NO_LICENSE\n"})
	pid := domain.ProjectID("proj-h4")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
	baseRev, _, err := ComputeWorktreeRevision(ctx, dir)
	require.NoError(t, err)
	sess := createV2SessionWithGrant(t, st, pid, "H4 Escape", "dev", dir, "src/**", baseRev, false)
	coord := &Coordinator{Store: st}

	_, err = coord.ReportBlockedWithEvidence(ctx, ReportBlockedWithEvidenceInput{
		SessionID: sess.ID, BatchID: "batch-h4", WorktreePath: dir,
		Report: EscapeHatchReport{Code: EscapeCodeEnvBlocked, Summary: "missing log", EvidencePaths: []string{"logs/does_not_exist.log"}},
	})
	require.Error(t, err)

	_, err = st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sess.ID, RunID: "active-run-h4", Stage: store.HarnessStageInit, Revision: baseRev,
	})
	require.NoError(t, err)

	snap, err := coord.ReportBlockedWithEvidence(ctx, ReportBlockedWithEvidenceInput{
		SessionID: sess.ID, RunID: "active-run-h4", BatchID: "batch-h4", PhaseNo: 3, WorktreePath: dir,
		Report: EscapeHatchReport{
			Code: EscapeCodeEnvBlocked, Summary: "Unity 6 license not activated",
			AttemptedSteps: []string{"unity -batchmode -quit"}, MissingPrerequisite: "Unity 6 license",
			EvidencePaths: []string{"logs/env_check.log"},
		},
	})
	require.NoError(t, err)
	require.Equal(t, ReviewStatusBlockedWithEvidence, snap.State.ReviewStatus)
	require.Empty(t, snap.State.ActiveRunID)
	require.Zero(t, snap.State.LintAttempts)
	require.Zero(t, snap.State.QAFailCount)
	require.Zero(t, snap.State.RedteamFailCount)
	require.True(t, strings.HasPrefix(snap.Rounds[len(snap.Rounds)-1].Summary, "[ENV_BLOCKED]"))

	snap2, err := coord.ReportBlockedWithEvidence(ctx, ReportBlockedWithEvidenceInput{
		SessionID: sess.ID, BatchID: "batch-h4", PhaseNo: 3, WorktreePath: dir,
		Report: EscapeHatchReport{Code: EscapeCodeSpecAmbiguous, Summary: "Conflicting pricing rules in brief"},
	})
	require.NoError(t, err)
	require.Equal(t, ReviewStatusBlockedWithEvidence, snap2.State.ReviewStatus)
	require.Zero(t, snap2.State.QAFailCount)
	require.True(t, strings.HasPrefix(snap2.Rounds[len(snap2.Rounds)-1].Summary, "[SPEC_AMBIGUOUS]"))

	traces, err := st.ListHarnessBatchTraces(ctx, store.ListHarnessBatchTracesFilter{BatchID: "batch-h4"})
	require.NoError(t, err)
	require.Len(t, traces, 2)
	require.Equal(t, TraceStepEscapeHatch, traces[0].StepKind)
	require.Equal(t, TraceStatusBlocked, traces[0].Status)
}

func TestHinge5_SliceLimits_WarnVsEnforce_AndExemptions(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := initV2TestRepo(t, "dev", map[string]string{
		"src/a.go": "package src\n",
		"src/b.go": "package src\n",
	})
	require.NoError(t, os.WriteFile(filepath.Join(dir, "src", "a.go"), []byte("package src\nvar A1 = 1\nvar A2 = 2\nvar A3 = 3\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "src", "b.go"), []byte("package src\nvar B1 = 1\nvar B2 = 2\nvar B3 = 3\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "src", "a.go.meta"), []byte("guid: sidecar\n"), 0o644))
	bigGen := strings.Repeat("// generated line\n", 40)
	for _, rel := range []string{"frontend/src/api/schema.ts", "backend/internal/httpd/apispec/openapi.yaml", "backend/internal/storage/sqlite/gen/queries.go"} {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		require.NoError(t, os.MkdirAll(filepath.Dir(full), 0o755))
		require.NoError(t, os.WriteFile(full, []byte(bigGen), 0o644))
	}

	warnRes, err := EvaluateWorktreeSliceLimits(ctx, dir, "HEAD", "", nil, DefaultAutoPairSidecarExts(), 1, 100, store.HarnessSliceEnforcementWarn)
	require.NoError(t, err)
	require.True(t, warnRes.Exceeded)
	require.Equal(t, 2, warnRes.FilesChanged)
	require.Equal(t, 6, warnRes.DiffLines)
	require.Equal(t, []string{"src/a.go", "src/b.go"}, warnRes.Files)

	enforceRes, err := EvaluateWorktreeSliceLimits(ctx, dir, "HEAD", "", nil, DefaultAutoPairSidecarExts(), 1, 100, store.HarnessSliceEnforcementEnforce)
	require.ErrorIs(t, err, ErrSliceLimitExceeded)
	require.True(t, enforceRes.Exceeded)

	_, lineErr := EvaluateWorktreeSliceLimits(ctx, dir, "HEAD", "", nil, DefaultAutoPairSidecarExts(), 5, 4, store.HarnessSliceEnforcementEnforce)
	require.ErrorIs(t, lineErr, ErrSliceLimitExceeded)
}

func TestDomainPackWiring_DropInCustomYAMLGuildsAndCommands(t *testing.T) {
	t.Parallel()
	ws := t.TempDir()
	packYAML := `apiVersion: harness.v2/pack
id: rust-embedded
displayName: Rust Embedded Firmware
legacyVerificationProfile: generic
detect:
  weight: 50
  anyFiles: ["Cargo.toml"]
workspace:
  defaultMode: WORKTREE
  protectedBranches: ["main", "master"]
verification:
  defaultCommands:
    lintCmd: cargo clippy
    testCmd: cargo test
redTeamPolicy:
  mode: loopback_http
guilds:
  - id: guild.firmware
    departmentNo: 1
    displayName: Firmware Engineers
    aliases: ["fw", "01"]
    defaultRoleTier: EXECUTOR
    allowedWriteGlobs: ["src/**"]
    allowedMcpServers: ["ao"]
`
	packPath := filepath.Join(ws, ".agents", "packs", "rust-embedded.yaml")
	require.NoError(t, os.MkdirAll(filepath.Dir(packPath), 0o755))
	require.NoError(t, os.WriteFile(packPath, []byte(packYAML), 0o644))

	pack, ok := ResolveActiveDomainPack(ws, store.HarnessProjectPolicy{PackID: "rust-embedded"}, "rust-embedded")
	require.True(t, ok)
	require.Equal(t, "rust-embedded", pack.ID)
	require.Empty(t, ResolveProjectHarnessCommandsWithPack(ws, &pack, "", "", "").TestCmd)

	require.NoError(t, os.WriteFile(filepath.Join(ws, "Cargo.toml"), []byte("[package]\nname=\"fw\"\n"), 0o644))
	withFileCmds := ResolveProjectHarnessCommandsWithPack(ws, &pack, "", "", "")
	require.Equal(t, "cargo clippy", withFileCmds.LintCmd)
	require.Equal(t, "cargo test", withFileCmds.TestCmd)

	gid, dept, ok := ResolveGuildIDForPack(&pack, "fw")
	require.True(t, ok)
	require.Equal(t, "guild.firmware", gid)
	require.Equal(t, 1, dept)
	uGID, uDept, uOK := ResolveGuildIDForPack(&pack, "07")
	require.True(t, uOK)
	require.Equal(t, store.HarnessGuildGameplayUI, uGID)
	require.Equal(t, 7, uDept)
}

func TestWriteGuard_CoordinatorWiresPackAntiPriorLintersBeforeQA(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)

	// Coordinator with unity-3d-studio pack blocks Assets/Scripts/Netcode/ and PowerShell '&&' before QA runs!
	dir := initV2TestRepo(t, "dev", map[string]string{
		"Assets/Scripts/Networking/Existing.cs": "public class Existing {}\n",
		"ProjectSettings/ProjectVersion.txt":    "6000.0\n",
	})
	pid := domain.ProjectID("proj-writeguard-coord")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: now}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "echo lint", "echo test"))
	pol, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: pid, PackID: packs.PackIDUnity3DStudio, VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
	})
	require.NoError(t, err)

	baseRev, _, err := ComputeWorktreeRevisionWithOptions(ctx, dir, pol.IgnoreGlobs)
	require.NoError(t, err)
	sess := createV2SessionWithGrant(t, st, pid, "WriteGuard Unity", "dev", dir, "Assets/Scripts/**, scripts/**", baseRev, false)

	var qaCalled atomic.Bool
	coord := &Coordinator{
		Store: st,
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
			qaCalled.Store(true)
			return QAResult{Status: store.HarnessRoundStatusPass}, nil
		},
	}

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID: sess.ID, PackID: packs.PackIDUnity3DStudio, WorktreePath: dir, RequireInitialExec: true,
		ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
		ReviewerProvider: "agy", ReviewerModel: "gemini-4-carbon-high",
		InitialExecFn: func(_ context.Context, req InitialExecRequest) error {
			badNet := filepath.Join(req.WorktreePath, "Assets", "Scripts", "Netcode", "Hallucinated.cs")
			require.NoError(t, os.MkdirAll(filepath.Dir(badNet), 0o755))
			return os.WriteFile(badNet, []byte("public class Hallucinated {}\n"), 0o644)
		},
	})
	require.NoError(t, err)
	require.False(t, qaCalled.Load(), "pack anti-prior linter MUST block before QA")
	require.NotEqual(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	require.NotEmpty(t, snap.Rounds)
	require.Contains(t, snap.Rounds[len(snap.Rounds)-1].Summary, HardBlockCodeAntiPriorLinter)

	// StudioDAGOrchestrator Path B with go-daemon pack blocks PowerShell '&&' via activePack.Verification.AntiPriorLinters.
	goDir := initV2TestRepo(t, "dev", map[string]string{
		"go.mod": "module example.com/wg\ngo 1.24\n",
	})
	goPID := domain.ProjectID("proj-writeguard-dag")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(goPID), Path: goDir, RegisteredAt: now}))
	goPol, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: goPID, PackID: packs.PackIDGoDaemon, MaxRepairIterations: 1,
	})
	require.NoError(t, err)
	qc, err := st.UpsertHarnessQualityContract(ctx, store.UpsertHarnessQualityContractInput{
		ID: "qc-wg-dag", ProjectID: goPID, BatchID: "batch-wg-dag",
		NormalizedBrief: "Verify go-daemon anti-prior linter",
		ArchitectProvider: "claude-code", ArchitectModel: "claude-opus-4-6",
	})
	require.NoError(t, err)
	dagSnap, err := st.UpsertHarnessProductionDAGNodes(ctx, goPID, "batch-wg-dag", []store.UpsertHarnessProductionDAGNodeInput{{
		ID: "node-wg-ps1", PhaseNo: 3, GuildID: store.HarnessGuildPipelineTooling,
		Title: "Add build script", TaskPrompt: "Write scripts/run.ps1", AllowedFilesScope: "scripts/**",
	}})
	require.NoError(t, err)

	orch := &StudioDAGOrchestrator{Store: st}
	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}
	var dagQACalled atomic.Bool
	_, dagErr := orch.executeSingleSpecialistNode(ctx, StudioDAGRunRequest{
		ProjectID: goPID, BatchID: "batch-wg-dag", PackID: packs.PackIDGoDaemon, WorkspaceRoot: goDir,
		SpecialistExecFn: func(_ context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
			psPath := filepath.Join(inv.WorkspaceRoot, "scripts", "run.ps1")
			require.NoError(t, os.MkdirAll(filepath.Dir(psPath), 0o755))
			require.NoError(t, os.WriteFile(psPath, []byte("go build ./... && go test ./...\n"), 0o644))
			return SpecialistTurnOutput{}, nil
		},
		GuildQAFn: func(_ context.Context, _ GuildQAInvocation) (QAResult, error) {
			dagQACalled.Store(true)
			return QAResult{Status: store.HarnessRoundStatusPass}, nil
		},
	}, goPol, roles, qc, dagSnap.Nodes[0])
	require.ErrorIs(t, dagErr, ErrAntimockRejected)
	require.Contains(t, dagErr.Error(), HardBlockCodeAntiPriorLinter)
	require.False(t, dagQACalled.Load(), "StudioDAG Path B MUST block anti-prior violation before GuildQA")
}
