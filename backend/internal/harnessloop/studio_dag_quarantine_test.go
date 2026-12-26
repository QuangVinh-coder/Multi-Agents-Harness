package harnessloop

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestStudioDAG_StuckNodeQuarantine_ScopedRollbackBlocksTransitiveDependentsAndSiblingsCompletePhases3To6(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := t.TempDir()

	// Initialize dev branch with a tracked baseline shader in guild 05 scope.
	runGit(t, dir, "init", "-b", "dev")
	runGit(t, dir, "config", "core.autocrlf", "false")
	runGit(t, dir, "config", "user.email", "studio@example.com")
	runGit(t, dir, "config", "user.name", "Studio Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("Overnight Studio Batch\n"), 0o644))
	baseShaderPath := filepath.Join(dir, "Assets", "Shaders", "BaseLit.shader")
	require.NoError(t, os.MkdirAll(filepath.Dir(baseShaderPath), 0o755))
	require.NoError(t, os.WriteFile(baseShaderPath, []byte("Shader \"Studio/BaseLit\" { /* clean v1 */ }\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "initial dev baseline")

	pid := domain.ProjectID("proj-overnight-quarantine")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         dir,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
		MaxRepairIterations: 2,
	})
	require.NoError(t, err)

	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-sonnet-4-5"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}

	coord := &Coordinator{Store: st}
	orch, err := coord.NewStudioDAGOrchestrator()
	require.NoError(t, err)

	seqBefore, err := st.LatestSeq(ctx)
	require.NoError(t, err)

	var (
		executedNodes []string
		freshCalls    []FreshSessionFixRequest
		uatRan        bool
		redTeamRan    bool
	)

	res, err := orch.Execute(ctx, StudioDAGRunRequest{
		ProjectID:         pid,
		BatchID:           "batch-overnight-quarantine",
		WorkspaceRoot:     dir,
		Brief:             "Overnight build: Shield prop + HUD (healthy) and broken VFX bloom chain (quarantined)",
		FourPolarRoles:    &roles,
		QuarantineOnStuck: true,
		FallbackCandidates: []store.HarnessRoleEndpoint{
			{Provider: "agy", Model: "gemini-4-carbon-high"},    // collides with QA_VERIFIER -> must be skipped
			{Provider: "claude-code", Model: "claude-opus-4-6"}, // eligible 4-polar fallback #1
		},
		LintCmd: "echo lint-ok",
		TestCmd: "echo test-ok",
		InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{
			{
				ID:                "p1-intake",
				PhaseNo:           store.HarnessDAGPhaseNoIntakeDAG,
				PhaseKind:         store.HarnessDAGPhaseIntakeDAG,
				GuildID:           "12",
				Title:             "Intake DAG",
				TaskPrompt:        "Build DAG",
				AllowedFilesScope: ".harness/**",
			},
			{
				ID:                "p2-contract",
				PhaseNo:           store.HarnessDAGPhaseNoQualityContract,
				PhaseKind:         store.HarnessDAGPhaseQualityContract,
				GuildID:           "10",
				Title:             "Lock QualityContract",
				TaskPrompt:        "Lock shift-left ACs",
				DependsOnNodeIDs:  []string{"p1-intake"},
				AllowedFilesScope: "READ_ONLY",
			},
			{
				ID:                "p3-sibling-mesh",
				PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
				PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
				GuildID:           "03",
				Title:             "Model Shield GLB",
				TaskPrompt:        "Create Shield.glb",
				DependsOnNodeIDs:  []string{"p2-contract"},
				AllowedFilesScope: "Assets/Art/Models/**",
				SeqOrder:          1,
			},
			{
				ID:                "p3-stuck-vfx",
				PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
				PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
				GuildID:           "05",
				Title:             "Broken URP Bloom Shader",
				TaskPrompt:        "Write custom URP bloom shader",
				DependsOnNodeIDs:  []string{"p2-contract"},
				AllowedFilesScope: "Assets/Shaders/**",
				SeqOrder:          2,
			},
			{
				ID:                "p3-vfx-child",
				PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
				PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
				GuildID:           "05",
				Title:             "Bloom Material Preset",
				TaskPrompt:        "Bind bloom shader to preset material",
				DependsOnNodeIDs:  []string{"p3-stuck-vfx"},
				AllowedFilesScope: "Assets/Materials/VFX/**",
				SeqOrder:          3,
			},
			{
				ID:                "p3-vfx-grandchild",
				PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
				PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
				GuildID:           "07",
				Title:             "VFX Showcase Prefab",
				TaskPrompt:        "Assemble showcase prefab using bloom material",
				DependsOnNodeIDs:  []string{"p3-vfx-child"},
				AllowedFilesScope: "Assets/Prefabs/Gameplay/**",
				SeqOrder:          4,
			},
			{
				ID:                "p3-sibling-ui",
				PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
				PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
				GuildID:           "07",
				Title:             "Shield Equip HUD",
				TaskPrompt:        "Create ShieldHUD.cs referencing Shield.glb",
				DependsOnNodeIDs:  []string{"p3-sibling-mesh"},
				AllowedFilesScope: "Assets/Scripts/UI/**",
				SeqOrder:          5,
			},
			{
				ID:                "p4-uat",
				PhaseNo:           store.HarnessDAGPhaseNoIntegratedUAT,
				PhaseKind:         store.HarnessDAGPhaseIntegratedUAT,
				GuildID:           "10",
				Title:             "Integrated UAT",
				TaskPrompt:        "Run UAT on healthy nodes",
				DependsOnNodeIDs:  []string{"p3-sibling-ui", "p3-vfx-grandchild"},
				AllowedFilesScope: "READ_ONLY",
			},
			{
				ID:                "p5-redteam",
				PhaseNo:           store.HarnessDAGPhaseNoBlackboxRedTeam,
				PhaseKind:         store.HarnessDAGPhaseBlackboxRedTeam,
				GuildID:           "10",
				Title:             "Black-Box Red-Team",
				TaskPrompt:        "Probe healthy build",
				DependsOnNodeIDs:  []string{"p4-uat"},
				AllowedFilesScope: "READ_ONLY",
			},
			{
				ID:                "p6-distill",
				PhaseNo:           store.HarnessDAGPhaseNoReleaseDistill,
				PhaseKind:         store.HarnessDAGPhaseReleaseDistill,
				GuildID:           "12",
				Title:             "Release & Distill",
				TaskPrompt:        "Distill overnight run",
				DependsOnNodeIDs:  []string{"p5-redteam"},
				AllowedFilesScope: ".harness/**",
			},
		},
		SpecQAFn: func(ctx context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
			return SpecQAOutput{
				ContractID:         "qc-overnight-v1",
				NormalizedBrief:    inv.Brief,
				AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Clean studio verification"}},
				Rubric:             map[string]any{"mode": "overnight"},
			}, nil
		},
		SpecialistExecFn: func(ctx context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
			executedNodes = append(executedNodes, fmt.Sprintf("%s#%d", inv.Context.Node.ID, inv.Attempt))
			qaDir := filepath.Join(inv.WorkspaceRoot, "QA_Artifacts")
			require.NoError(t, os.MkdirAll(qaDir, 0o755))

			switch inv.Context.Node.ID {
			case "p3-sibling-mesh":
				modelDir := filepath.Join(inv.WorkspaceRoot, "Assets", "Art", "Models")
				require.NoError(t, os.MkdirAll(modelDir, 0o755))
				require.NoError(t, os.WriteFile(filepath.Join(modelDir, "Shield.glb"), []byte("SHIELD-GLB-OK"), 0o644))
				require.NoError(t, os.WriteFile(filepath.Join(modelDir, "Shield.glb.meta"), []byte("guid: shield-03\n"), 0o644))
				var arts []EvidenceArtifactInput
				for _, kind := range inv.Context.RequiredEvidenceKinds {
					rel := "QA_Artifacts/mesh_" + kind + ".png"
					raw := []byte("PNG-" + kind)
					require.NoError(t, os.WriteFile(filepath.Join(inv.WorkspaceRoot, filepath.FromSlash(rel)), raw, 0o644))
					arts = append(arts, EvidenceArtifactInput{GuildID: inv.Context.Guild.GuildID, Kind: kind, FilePath: rel, SHA256: sha256Hex(string(raw))})
				}
				return SpecialistTurnOutput{EvidenceArtifacts: arts}, nil

			case "p3-stuck-vfx":
				// Corrupt tracked BaseLit.shader and create untracked BrokenBloom.shader + .meta inside Assets/Shaders/**!
				require.NoError(t, os.WriteFile(baseShaderPath, []byte("CORRUPTED-BY-STUCK-VFX\n"), 0o644))
				brokenBloom := filepath.Join(inv.WorkspaceRoot, "Assets", "Shaders", "BrokenBloom.shader")
				require.NoError(t, os.WriteFile(brokenBloom, []byte("PINK_ERROR_SHADER\n"), 0o644))
				require.NoError(t, os.WriteFile(brokenBloom+".meta", []byte("guid: broken-bloom\n"), 0o644))

				var arts []EvidenceArtifactInput
				for _, kind := range inv.Context.RequiredEvidenceKinds {
					rel := "QA_Artifacts/vfx_" + kind + ".png"
					raw := []byte("PNG-" + kind)
					require.NoError(t, os.WriteFile(filepath.Join(inv.WorkspaceRoot, filepath.FromSlash(rel)), raw, 0o644))
					arts = append(arts, EvidenceArtifactInput{GuildID: inv.Context.Guild.GuildID, Kind: kind, FilePath: rel, SHA256: sha256Hex(string(raw))})
				}
				return SpecialistTurnOutput{EvidenceArtifacts: arts}, nil

			case "p3-sibling-ui":
				uiDir := filepath.Join(inv.WorkspaceRoot, "Assets", "Scripts", "UI")
				require.NoError(t, os.MkdirAll(uiDir, 0o755))
				require.NoError(t, os.WriteFile(filepath.Join(uiDir, "ShieldHUD.cs"), []byte("public class ShieldHUD {}\n"), 0o644))
				require.NoError(t, os.WriteFile(filepath.Join(uiDir, "ShieldHUD.cs.meta"), []byte("guid: shield-hud\n"), 0o644))
				var arts []EvidenceArtifactInput
				for _, kind := range inv.Context.RequiredEvidenceKinds {
					rel := "QA_Artifacts/ui_" + kind + ".png"
					raw := []byte("PNG-" + kind)
					require.NoError(t, os.WriteFile(filepath.Join(inv.WorkspaceRoot, filepath.FromSlash(rel)), raw, 0o644))
					arts = append(arts, EvidenceArtifactInput{GuildID: inv.Context.Guild.GuildID, Kind: kind, FilePath: rel, SHA256: sha256Hex(string(raw))})
				}
				return SpecialistTurnOutput{EvidenceArtifacts: arts}, nil
			}
			t.Fatalf("unexpected execution of blocked downstream node %s", inv.Context.Node.ID)
			return SpecialistTurnOutput{}, nil
		},
		AutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
			return CTOResult{
				Decision: CTODecisionRetryFix,
				Reason:   "URP shader renders pink error fallback across repair attempts",
				Guidance: "Try fallback model once; quarantine if URP SRP Batcher incompatibility persists",
				Provider: roles.CTO.Provider,
				Model:    roles.CTO.Model,
			}, nil
		},
		AutoFixFreshSessionFn: func(ctx context.Context, req FreshSessionFixRequest) error {
			freshCalls = append(freshCalls, req)
			// Even the fallback model writes a broken shader so GuildQA rejects again and CTO fallback exhaustion triggers quarantine!
			if wErr := os.WriteFile(baseShaderPath, []byte("STILL-PINK-AFTER-FALLBACK\n"), 0o644); wErr != nil {
				return wErr
			}
			newRev, _, rErr := ComputeWorktreeRevisionWithOptions(ctx, req.WorktreePath, DefaultUnity3DStudioIgnoreGlobs())
			if rErr != nil {
				return rErr
			}
			for _, kind := range []string{store.HarnessEvidenceURPFilmstrip8Frame, store.HarnessEvidenceVRAMFPSProfile} {
				rel := "QA_Artifacts/vfx_fb_" + kind + ".png"
				raw := []byte("PNG-FB-" + kind)
				if wErr := os.WriteFile(filepath.Join(req.WorktreePath, filepath.FromSlash(rel)), raw, 0o644); wErr != nil {
					return wErr
				}
				if _, regErr := st.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
					ProjectID:        req.ProjectID,
					SessionID:        req.SessionID,
					RunID:            req.RunID,
					GuildID:          req.GuildID,
					Kind:             kind,
					FilePath:         rel,
					SHA256:           sha256Hex(string(raw)),
					VerifiedRevision: newRev,
				}); regErr != nil {
					return regErr
				}
			}
			return nil
		},
		GuildQAFn: func(ctx context.Context, inv GuildQAInvocation) (QAResult, error) {
			if inv.Node.ID == "p3-stuck-vfx" {
				return QAResult{
					Status:  "QA_FAIL",
					Summary: "Pink error shader detected in URP filmstrip",
					Findings: []store.HarnessReviewFinding{{
						ID:       "AC-VFX-PINK",
						GuildID:  inv.Guild.GuildID,
						Severity: "CRITICAL",
						Title:    "Pink error shader in URP filmstrip",
					}},
				}, nil
			}
			return QAResult{Status: "QA_PASS", Summary: "Healthy guild node verified"}, nil
		},
		IntegratedUATFn: func(ctx context.Context, inv IntegratedUATInvocation) (IntegratedUATOutput, error) {
			uatRan = true
			return IntegratedUATOutput{Passed: true, Summary: "Healthy Shield + HUD passed 1080p PlayMode UAT"}, nil
		},
		SurfaceManifest: SurfaceManifest{
			ProjectID:       string(pid),
			PlaytestRPCAddr: "127.0.0.1:19091",
			Ports:           []int{19091},
		},
		RunRedTeamHackerFn: func(ctx context.Context, inv RedTeamTurnInvocation) (RedTeamTurnOutput, error) {
			redTeamRan = true
			return RedTeamTurnOutput{Status: RedTeamStatusPass, Summary: "No exploit on healthy Shield + HUD"}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessDAGPhaseNoReleaseDistill, res.CompletedPhase)
	require.Equal(t, StudioDAGBatchStatusCompletedWithQuarantine, res.Status)
	require.True(t, uatRan, "Phase 4 Integrated UAT must run for healthy sibling nodes")
	require.True(t, redTeamRan, "Phase 5 Black-Box Red-Team must run for healthy sibling nodes")

	// 1. Verify CTO tried the single 4-polar-independent fallback (skipping QA's agy/gemini-4-carbon-high), then exhausted!
	require.Len(t, freshCalls, 1)
	require.Equal(t, store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"}, freshCalls[0].SelectedFallback)

	// 2. Verify direct & transitive dependents of p3-stuck-vfx NEVER executed!
	for _, entry := range executedNodes {
		require.NotContains(t, entry, "p3-vfx-child")
		require.NotContains(t, entry, "p3-vfx-grandchild")
	}

	// 3. Verify scoped rollback ONLY reverted Assets/Shaders/** and preserved 100% of sibling completed files!
	shaderAfter, err := os.ReadFile(baseShaderPath)
	require.NoError(t, err)
	require.Equal(t, "Shader \"Studio/BaseLit\" { /* clean v1 */ }\n", string(shaderAfter))
	_, err = os.Stat(filepath.Join(dir, "Assets", "Shaders", "BrokenBloom.shader"))
	require.ErrorIs(t, err, os.ErrNotExist)
	_, err = os.Stat(filepath.Join(dir, "Assets", "Shaders", "BrokenBloom.shader.meta"))
	require.ErrorIs(t, err, os.ErrNotExist)

	// Sibling 03 & 07 files MUST remain intact!
	shieldBytes, err := os.ReadFile(filepath.Join(dir, "Assets", "Art", "Models", "Shield.glb"))
	require.NoError(t, err)
	require.Equal(t, "SHIELD-GLB-OK", string(shieldBytes))
	hudBytes, err := os.ReadFile(filepath.Join(dir, "Assets", "Scripts", "UI", "ShieldHUD.cs"))
	require.NoError(t, err)
	require.Equal(t, "public class ShieldHUD {}\n", string(hudBytes))

	// 4. Verify persisted SQLite node statuses & block reasons + harness_dag_updated CDC!
	finalSnap, err := st.GetHarnessProductionDAGSnapshot(ctx, pid, "batch-overnight-quarantine")
	require.NoError(t, err)
	statusByID := map[string]store.HarnessProductionDAGNode{}
	for _, n := range finalSnap.Nodes {
		statusByID[n.ID] = n
	}

	require.Equal(t, StudioDAGNodeStatusQuarantined, statusByID["p3-stuck-vfx"].Status)
	require.Contains(t, statusByID["p3-stuck-vfx"].BlockReason, "Pink error shader")
	require.Contains(t, statusByID["p3-stuck-vfx"].BlockReason, ErrCTOFallbackExhausted.Error())

	require.Equal(t, store.HarnessDAGNodeBlocked, statusByID["p3-vfx-child"].Status)
	require.Equal(t, "upstream node p3-stuck-vfx quarantined", statusByID["p3-vfx-child"].BlockReason)

	require.Equal(t, store.HarnessDAGNodeBlocked, statusByID["p3-vfx-grandchild"].Status)
	require.Equal(t, "upstream node p3-stuck-vfx quarantined", statusByID["p3-vfx-grandchild"].BlockReason)

	for _, healthyID := range []string{"p1-intake", "p2-contract", "p3-sibling-mesh", "p3-sibling-ui", "p4-uat", "p5-redteam", "p6-distill"} {
		require.Equal(t, store.HarnessDAGNodeDone, statusByID[healthyID].Status, "healthy node %s must be DONE", healthyID)
	}

	events, err := st.EventsAfter(ctx, seqBefore, 500)
	require.NoError(t, err)
	var dagCDCEvents int
	for _, ev := range events {
		if ev.Type == cdc.EventType(store.ChangeLogEventHarnessDAGUpdated) && ev.ProjectID == string(pid) {
			dagCDCEvents++
		}
	}
	require.GreaterOrEqual(t, dagCDCEvents, 6, "expected harness_dag_updated CDC emissions across quarantine & downstream blocking")
}
