package harnessloop

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// Compile-time store interface verification against *store.Store.
var (
	_ StudioDAGStore           = (*store.Store)(nil)
	_ StudioReviewStore        = (*store.Store)(nil)
	_ WorkspaceLeaseStore      = (*store.Store)(nil)
	_ ExperienceEngineStore    = (*store.Store)(nil)
	_ RedTeamEvidenceRegistrar = (*store.Store)(nil)
)

func TestStudioDAG_12CanonicalGuildsAndShiftLeftContractGuard(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	require.NoError(t, st.SeedDefaultHarnessStudioGuilds(ctx))

	// Verify all 12 Guild IDs (01..12) resolve both by numeric department code and canonical ID.
	expectedCodes := []struct {
		code    string
		guildID string
	}{
		{"01", store.HarnessGuildDesignEconomy},
		{"02", store.HarnessGuildConceptArt},
		{"03", store.HarnessGuild3DTechArt},
		{"04", store.HarnessGuildRigAnim},
		{"05", store.HarnessGuildVFXRendering},
		{"06", store.HarnessGuildAudio},
		{"07", store.HarnessGuildGameplayUI},
		{"08", store.HarnessGuildNetcodeBackend},
		{"09", store.HarnessGuildPipelineTooling},
		{"10", store.HarnessGuildQAPerfRedTeam},
		{"11", store.HarnessGuildL10nLiveOps},
		{"12", store.HarnessGuildHarnessMeta},
	}
	for i, exp := range expectedCodes {
		gid, dept, ok := ResolveCanonicalStudioGuildID(exp.code)
		require.True(t, ok, "code %s must resolve", exp.code)
		require.Equal(t, exp.guildID, gid)
		require.Equal(t, i+1, dept)

		gid2, dept2, ok2 := ResolveCanonicalStudioGuildID(exp.guildID)
		require.True(t, ok2)
		require.Equal(t, exp.guildID, gid2)
		require.Equal(t, i+1, dept2)
	}
	_, _, ok := ResolveCanonicalStudioGuildID("13")
	require.False(t, ok)

	// Phase 3 MUST refuse execution if Phase 2 QualityContract was not locked in SQLite first!
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", "dev")
	runGit(t, dir, "config", "user.email", "studio@example.com")
	runGit(t, dir, "config", "user.name", "Studio DAG")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("init\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "init")

	pid := domain.ProjectID("proj-shift-left-guard")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         dir,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))

	orch := &StudioDAGOrchestrator{Store: st}
	_, err := orch.Execute(ctx, StudioDAGRunRequest{
		ProjectID:     pid,
		BatchID:       "batch-missing-contract",
		WorkspaceRoot: dir,
		InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{
			{
				ID:                "node-1",
				GuildID:           "07",
				Title:             "Implement HUD",
				TaskPrompt:        "Create HUD controller",
				AllowedFilesScope: "Assets/Scripts/UI/**",
			},
		},
		// No SpecQAFn and no QualityContract supplied!
	})
	require.ErrorIs(t, err, ErrQualityContractRequired)

	// Mutating workspace files during Phase 1 before Phase 2 QualityContract locks MUST fail closed!
	_, err = orch.Execute(ctx, StudioDAGRunRequest{
		ProjectID:     pid,
		BatchID:       "batch-pre-contract-mutation",
		WorkspaceRoot: dir,
		IntakePlannerFn: func(ctx context.Context, projectID domain.ProjectID, batchID, brief string) ([]store.UpsertHarnessProductionDAGNodeInput, error) {
			// Sneaky write before Phase 2 contract lock:
			_ = os.WriteFile(filepath.Join(dir, "sneaky.txt"), []byte("mutated before contract\n"), 0o644)
			return []store.UpsertHarnessProductionDAGNodeInput{
				{
					ID:                "node-sneaky",
					GuildID:           "07",
					Title:             "HUD",
					TaskPrompt:        "Create HUD",
					AllowedFilesScope: "Assets/Scripts/UI/**",
				},
			}, nil
		},
		SpecQAFn: func(ctx context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
			return SpecQAOutput{NormalizedBrief: "too late"}, nil
		},
	})
	require.ErrorIs(t, err, ErrPreContractWorkspaceMutated)
}

func TestStudioDAG_EndToEnd6Phases_TopologicalMCPExperienceLeaseAntimockRedTeamDistill(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := t.TempDir()
	persistPoCDir := t.TempDir()

	// Initialize studio repo on non-protected "dev" branch.
	runGit(t, dir, "init", "-b", "dev")
	runGit(t, dir, "config", "user.email", "studio@example.com")
	runGit(t, dir, "config", "user.name", "Studio Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("Unity 6 + Blender 5.2 Studio\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "initial dev baseline")

	pid := domain.ProjectID("proj-studio-6phase")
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
	})
	require.NoError(t, err)

	// Seed 8 prior ExperienceMemories for guild.3d_techart (03) to verify top-6 injection cap,
	// plus 1 prior hit (hit_count == 1) for guild.gameplay_ui (07) on the negative-quantity pitfall
	// so resolving it in Phase 5 pushes hit_count -> 2 and triggers automatic promotion to 09 guild.pipeline_tooling!
	for i := 1; i <= 8; i++ {
		_, err := st.UpsertHarnessExperienceMemory(ctx, store.UpsertHarnessExperienceMemoryInput{
			ProjectID:         pid,
			GuildID:           store.HarnessGuild3DTechArt,
			DefectFingerprint: fmt.Sprintf("guild.3d_techart:lesson-%d", i),
			Severity:          "MAJOR",
			Symptom:           fmt.Sprintf("Mesh pitfall #%d", i),
			RootCause:         "Unapplied scale in Blender FBX/GLB export",
			GuardrailRule:     fmt.Sprintf("Apply transforms and verify manifold normals (#%d)", i),
		})
		require.NoError(t, err)
	}

	merchantExploitFinding := store.HarnessReviewFinding{
		ID:           "RT-MERCHANT-NEG",
		GuildID:      store.HarnessGuildGameplayUI,
		Severity:     "CRITICAL",
		Title:        "Negative purchase quantity mints gold",
		Description:  "Merchant UI allows negative quantity input",
		Suggestion:   "Clamp quantity >= 1 at UI and transaction boundary",
		AttackVector: "UI InputField negative integer (-50)",
	}
	priorFP := ComputeDefectFingerprint(store.HarnessGuildGameplayUI, merchantExploitFinding)
	_, err = st.UpsertHarnessExperienceMemory(ctx, store.UpsertHarnessExperienceMemoryInput{
		ProjectID:         pid,
		GuildID:           store.HarnessGuildGameplayUI,
		SourceSessionID:   "prior-sess-0",
		SourceRoundID:     "prior-round-0",
		DefectFingerprint: priorFP,
		Severity:          "CRITICAL",
		Symptom:           merchantExploitFinding.Title,
		RootCause:         merchantExploitFinding.AttackVector,
		GuardrailRule:     merchantExploitFinding.Suggestion,
	})
	require.NoError(t, err)

	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}

	coord := &Coordinator{Store: st}
	orch, err := coord.NewStudioDAGOrchestrator()
	require.NoError(t, err)

	var executionOrder []string

	res, err := orch.Execute(ctx, StudioDAGRunRequest{
		ProjectID:           pid,
		BatchID:             "batch-6phase-e2e",
		WorkspaceRoot:       dir,
		Brief:               "Build Merchant Sword prop (03) and Merchant Buy UI (07) with live PlayMode verification",
		RequestedMCPServers: []string{"ao", "blender-antigravity", "3d-qa-inspector", "unity-antigravity-v2", "cua", "forbidden-external-mcp"},
		FourPolarRoles:      &roles,
		PersistRedTeamPoCDir: persistPoCDir,
		LintCmd:             "echo lint-ok",
		TestCmd:             "echo test-ok",

		// Phase 1: Topological nodes across Phase 1..6 (03 -> 07 -> UAT -> RedTeam -> ReleaseDistill)
		InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{
			{
				ID:                "p1-intake",
				PhaseNo:           store.HarnessDAGPhaseNoIntakeDAG,
				PhaseKind:         store.HarnessDAGPhaseIntakeDAG,
				GuildID:           "12",
				Title:             "Studio DAG Intake",
				TaskPrompt:        "Decompose feature into guild nodes",
				AllowedFilesScope: ".harness/**",
			},
			{
				ID:                "p2-contract",
				PhaseNo:           store.HarnessDAGPhaseNoQualityContract,
				PhaseKind:         store.HarnessDAGPhaseQualityContract,
				GuildID:           "10",
				Title:             "Lock Shift-Left QualityContract",
				TaskPrompt:        "Define ACs and required evidence kinds",
				DependsOnNodeIDs:  []string{"p1-intake"},
				AllowedFilesScope: "READ_ONLY",
			},
			{
				ID:                "p3-mesh-03",
				PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
				PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
				GuildID:           "03", // guild.3d_techart
				Title:             "Model Merchant Sword GLB",
				TaskPrompt:        "Create sword mesh and render 6-view + wireframe + UV + 8-view sheets",
				DependsOnNodeIDs:  []string{"p2-contract"},
				AllowedFilesScope: "Assets/Art/Models/**",
			},
			{
				ID:                "p3-ui-07",
				PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
				PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
				GuildID:           "07", // guild.gameplay_ui (depends on 03!)
				Title:             "Implement Merchant Buy UI & PlayMode Test",
				TaskPrompt:        "Wire sword asset into Merchant Buy UI and capture PlayMode screenshot",
				DependsOnNodeIDs:  []string{"p3-mesh-03"},
				AllowedFilesScope: "Assets/Scripts/UI/**, Assets/Tests/PlayMode/**",
			},
			{
				ID:                "p4-uat",
				PhaseNo:           store.HarnessDAGPhaseNoIntegratedUAT,
				PhaseKind:         store.HarnessDAGPhaseIntegratedUAT,
				GuildID:           "10",
				Title:             "Integrated UAT",
				TaskPrompt:        "Verify 1080p live PlayMode UAT",
				DependsOnNodeIDs:  []string{"p3-ui-07"},
				AllowedFilesScope: "READ_ONLY",
			},
			{
				ID:                "p5-redteam",
				PhaseNo:           store.HarnessDAGPhaseNoBlackboxRedTeam,
				PhaseKind:         store.HarnessDAGPhaseBlackboxRedTeam,
				GuildID:           "10",
				Title:             "Black-Box Red-Team",
				TaskPrompt:        "Adversarial black-box probe",
				DependsOnNodeIDs:  []string{"p4-uat"},
				AllowedFilesScope: "READ_ONLY",
			},
			{
				ID:                "p6-distill",
				PhaseNo:           store.HarnessDAGPhaseNoReleaseDistill,
				PhaseKind:         store.HarnessDAGPhaseReleaseDistill,
				GuildID:           "12",
				Title:             "Release & Experience Distillation",
				TaskPrompt:        "Distill defects into ExperienceMemories and promote recurring pitfalls",
				DependsOnNodeIDs:  []string{"p5-redteam"},
				AllowedFilesScope: ".harness/**",
			},
		},

		// Phase 2: SPEC_QA locks QualityContract BEFORE any file exists in Assets/!
		SpecQAFn: func(ctx context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
			_, statErr := os.Stat(filepath.Join(dir, "Assets"))
			require.ErrorIs(t, statErr, os.ErrNotExist, "Phase 2 SPEC_QA must run before any Specialist file write")
			return SpecQAOutput{
				ContractID:      "qc-merchant-v1",
				NormalizedBrief: inv.Brief,
				AcceptanceCriteria: []store.HarnessAcceptanceCriterion{
					{
						ID:                   "AC-1",
						GuildID:              store.HarnessGuild3DTechArt,
						Title:                "Sword mesh verified with 6-view contact sheet",
						RequiredEvidenceKind: store.HarnessEvidenceContactSheet6View,
						Mandatory:            true,
					},
					{
						ID:                   "AC-2",
						GuildID:              store.HarnessGuildGameplayUI,
						Title:                "Merchant Buy UI verified in real PlayMode",
						RequiredEvidenceKind: store.HarnessEvidencePlaymodeScreenshot,
						Mandatory:            true,
					},
				},
				Rubric: map[string]any{"antiMock": "strict"},
			}, nil
		},

		// Phase 3: Specialist execution (verifying lease file, MCP filtering, top-6 memories, .meta sidecar, and AntimockGate repair)
		SpecialistExecFn: func(ctx context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
			// Signed harness_lease.json MUST exist and verify cleanly while turn is active!
			require.NotNil(t, inv.Lease)
			verifiedLease, lErr := VerifyHarnessLeaseFile(inv.Lease.LeaseFilePath, inv.Lease.RawToken, time.Now().UTC())
			require.NoError(t, lErr)
			require.Equal(t, "dev", verifiedLease.BranchName)
			require.Contains(t, strings.Join(inv.LeaseEnvVars, "\n"), HarnessLeaseEnvToken+"="+inv.Lease.RawToken)
			require.NotContains(t, inv.Context.AllowedMCPServers, "forbidden-external-mcp")

			switch inv.Context.Guild.GuildID {
			case store.HarnessGuild3DTechArt:
				executionOrder = append(executionOrder, fmt.Sprintf("03-attempt-%d", inv.Attempt))
				// Guild 03 must have top-6 cap enforced (even though 8 memories were seeded) and block "cua".
				require.Len(t, inv.Context.TopExperienceMemories, 6)
				require.Contains(t, inv.Context.AllowedMCPServers, "blender-antigravity")
				require.Contains(t, inv.Context.BlockedMCPServers, "cua")

				modelDir := filepath.Join(inv.WorkspaceRoot, "Assets", "Art", "Models")
				qaDir := filepath.Join(inv.WorkspaceRoot, "QA_Artifacts")
				require.NoError(t, os.MkdirAll(modelDir, 0o755))
				require.NoError(t, os.MkdirAll(qaDir, 0o755))
				// Write allowed asset + Unity .meta sidecar + ignored Library cache file!
				require.NoError(t, os.WriteFile(filepath.Join(modelDir, "Sword.glb"), []byte("GLB-BINARY-V1"), 0o644))
				require.NoError(t, os.WriteFile(filepath.Join(modelDir, "Sword.glb.meta"), []byte("guid: sword-03\n"), 0o644))
				require.NoError(t, os.MkdirAll(filepath.Join(inv.WorkspaceRoot, "Library", "ShaderCache"), 0o755))
				require.NoError(t, os.WriteFile(filepath.Join(inv.WorkspaceRoot, "Library", "ShaderCache", "tmp.bin"), []byte("cache"), 0o644))

				var arts []EvidenceArtifactInput
				for _, kind := range []string{
					store.HarnessEvidenceContactSheet6View,
					store.HarnessEvidenceWireframe,
					store.HarnessEvidenceUVChecker,
					store.HarnessEvidenceBlenderViewport8View,
				} {
					rel := "QA_Artifacts/03_" + kind + ".png"
					content := []byte("PNG-" + kind)
					require.NoError(t, os.WriteFile(filepath.Join(inv.WorkspaceRoot, filepath.FromSlash(rel)), content, 0o644))
					arts = append(arts, EvidenceArtifactInput{
						ACID:     "AC-1",
						GuildID:  store.HarnessGuild3DTechArt,
						Kind:     kind,
						FilePath: rel,
						SHA256:   sha256Hex(string(content)),
					})
				}
				return SpecialistTurnOutput{EvidenceArtifacts: arts}, nil

			case store.HarnessGuildGameplayUI:
				executionOrder = append(executionOrder, fmt.Sprintf("07-attempt-%d", inv.Attempt))
				require.Contains(t, inv.Context.AllowedMCPServers, "cua")
				require.Contains(t, inv.Context.BlockedMCPServers, "blender-antigravity")

				uiDir := filepath.Join(inv.WorkspaceRoot, "Assets", "Scripts", "UI")
				pmDir := filepath.Join(inv.WorkspaceRoot, "Assets", "Tests", "PlayMode")
				qaDir := filepath.Join(inv.WorkspaceRoot, "QA_Artifacts")
				require.NoError(t, os.MkdirAll(uiDir, 0o755))
				require.NoError(t, os.MkdirAll(pmDir, 0o755))
				require.NoError(t, os.MkdirAll(qaDir, 0o755))

				require.NoError(t, os.WriteFile(filepath.Join(uiDir, "MerchantPanel.cs"), []byte("public class MerchantPanel {}\n"), 0o644))
				require.NoError(t, os.WriteFile(filepath.Join(uiDir, "MerchantPanel.cs.meta"), []byte("guid: ui-07\n"), 0o644))

				if inv.Attempt == 1 {
					// Attempt 1 intentionally includes forbidden [Ignore] attribute -> AntimockGate MUST reject before GuildQA!
					require.NoError(t, os.WriteFile(
						filepath.Join(pmDir, "MerchantPlayModeTests.cs"),
						[]byte("public class MerchantPlayModeTests {\n    [UnityTest]\n    [Ignore(\"skipping for now\")]\n    public void BuySword() {}\n}\n"),
						0o644,
					))
					return SpecialistTurnOutput{}, nil
				}

				// Attempt 2 removes [Ignore] and produces real PlayMode screenshot evidence!
				require.NoError(t, os.WriteFile(
					filepath.Join(pmDir, "MerchantPlayModeTests.cs"),
					[]byte("public class MerchantPlayModeTests {\n    [UnityTest]\n    public void BuySword() {}\n}\n"),
					0o644,
				))
				shotRel := "QA_Artifacts/07_playmode.png"
				shotBytes := []byte("PNG-1920x1080-PLAYMODE-REAL")
				require.NoError(t, os.WriteFile(filepath.Join(inv.WorkspaceRoot, filepath.FromSlash(shotRel)), shotBytes, 0o644))
				return SpecialistTurnOutput{
					EvidenceArtifacts: []EvidenceArtifactInput{{
						ACID:     "AC-2",
						GuildID:  store.HarnessGuildGameplayUI,
						Kind:     store.HarnessEvidencePlaymodeScreenshot,
						FilePath: shotRel,
						SHA256:   sha256Hex(string(shotBytes)),
					}},
				}, nil
			}
			return SpecialistTurnOutput{}, nil
		},

		GuildQAFn: func(ctx context.Context, inv GuildQAInvocation) (QAResult, error) {
			executionOrder = append(executionOrder, "qa-"+inv.Guild.GuildID)
			return QAResult{Status: "QA_PASS", Summary: "Multimodal evidence & code verified"}, nil
		},

		// Phase 4: Integrated UAT
		IntegratedUATFn: func(ctx context.Context, inv IntegratedUATInvocation) (IntegratedUATOutput, error) {
			executionOrder = append(executionOrder, "p4-integrated-uat")
			perfRel := "QA_Artifacts/uat_vram_fps.json"
			perfBytes := []byte(`{"fpsP95": 62.4, "vramMb": 1420}`)
			require.NoError(t, os.WriteFile(filepath.Join(inv.WorkspaceRoot, filepath.FromSlash(perfRel)), perfBytes, 0o644))
			return IntegratedUATOutput{
				Passed:  true,
				Summary: "1080p Integrated UAT passed at 62.4 FPS",
				EvidenceArtifacts: []EvidenceArtifactInput{{
					GuildID:  store.HarnessGuildQAPerfRedTeam,
					Kind:     store.HarnessEvidenceVRAMFPSProfile,
					FilePath: perfRel,
					SHA256:   sha256Hex(string(perfBytes)),
				}},
			}, nil
		},

		// Phase 5: Black-Box Red-Team (SurfaceManifest.json ONLY in isolated temp sandbox!)
		SurfaceManifest: SurfaceManifest{
			ProjectID:       string(pid),
			PlaytestRPCAddr: "127.0.0.1:19090",
			Ports:           []int{19090},
			InputControls:   []SurfaceInputControl{{Name: "MerchantQty", Binding: "UI:InputField#qty"}},
		},
		RunRedTeamHackerFn: func(ctx context.Context, inv RedTeamTurnInvocation) (RedTeamTurnOutput, error) {
			executionOrder = append(executionOrder, fmt.Sprintf("p5-redteam-r%d", inv.RoundNo))
			entries, readErr := os.ReadDir(inv.SandboxDir)
			require.NoError(t, readErr)
			require.Len(t, entries, 1)
			require.Equal(t, SurfaceManifestFileName, entries[0].Name())

			if inv.RoundNo == 1 {
				pocPath := filepath.Join(inv.PoCOutputDir, "neg_qty_poc.png")
				pocBytes := []byte("POC-NEG-QTY-GOLD-MINT")
				require.NoError(t, os.WriteFile(pocPath, pocBytes, 0o644))
				return RedTeamTurnOutput{
					Status:  RedTeamStatusFail,
					Summary: "Reproducible negative purchase quantity exploit",
					Findings: []RedTeamRawFinding{{
						ID:              merchantExploitFinding.ID,
						GuildID:         store.HarnessGuildGameplayUI,
						Severity:        merchantExploitFinding.Severity,
						Surface:         "Merchant UI",
						Title:           merchantExploitFinding.Title,
						Description:     merchantExploitFinding.Description,
						Suggestion:      merchantExploitFinding.Suggestion,
						AttackVector:    merchantExploitFinding.AttackVector,
						PoCSteps:        []string{"Open Merchant UI", "Enter -50", "Click Buy"},
						PoCArtifactPath: pocPath,
						PoCSHA256:       sha256Hex(string(pocBytes)),
					}},
				}, nil
			}
			return RedTeamTurnOutput{
				Status:  RedTeamStatusPass,
				Summary: "3-layer clamp verified; exploit closed",
			}, nil
		},
		RedTeamRepairFn: func(ctx context.Context, order GuildRedTeamRepairOrder) (string, error) {
			executionOrder = append(executionOrder, "p5-repair-"+order.GuildID)
			require.Equal(t, store.HarnessGuildGameplayUI, order.GuildID)
			uiFile := filepath.Join(dir, "Assets", "Scripts", "UI", "MerchantPanel.cs")
			require.NoError(t, os.WriteFile(uiFile, []byte("public class MerchantPanel { public int ClampQty(int q) => q < 1 ? 1 : q; }\n"), 0o644))
			rev, _, rErr := ComputeWorktreeRevisionWithOptions(ctx, dir, DefaultUnity3DStudioIgnoreGlobs())
			require.NoError(t, rErr)
			return rev, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessDAGPhaseNoReleaseDistill, res.CompletedPhase)

	// 1. Verify strict topological & gate order:
	//    03 runs & passes QA BEFORE 07 starts; 07 attempt-1 is rejected by AntimockGate BEFORE qa-guild.gameplay_ui runs!
	require.Equal(t, []string{
		"03-attempt-1",
		"qa-guild.3d_techart",
		"07-attempt-1", // rejected by AntimockGate ([Ignore]) -> GuildQA NOT called on attempt 1!
		"07-attempt-2",
		"qa-guild.gameplay_ui",
		"p4-integrated-uat",
		"p5-redteam-r1",
		"p5-repair-guild.gameplay_ui",
		"p4-integrated-uat", // post-repair re-verification!
		"p5-redteam-r2",
	}, executionOrder)

	// 2. Verify signed harness_lease.json was immediately revoked/deleted and all SQLite mutexes released!
	_, leaseStatErr := os.Stat(filepath.Join(dir, filepath.FromSlash(HarnessLeaseRelPath)))
	require.ErrorIs(t, leaseStatErr, os.ErrNotExist)
	activeLeases, err := st.ListAllActiveHarnessResourceLeases(ctx)
	require.NoError(t, err)
	require.Empty(t, activeLeases)

	// 3. Verify Phase 6 distilled ExperienceMemories, mirrored .harness/experience/guild.gameplay_ui.md,
	//    and auto-enqueued a 09 guild.pipeline_tooling gate-promotion DAG node at hit_count == 2!
	require.NotNil(t, res.Distillation)
	cardPath := filepath.Join(dir, ".harness", "experience", store.HarnessGuildGameplayUI+".md")
	cardData, err := os.ReadFile(cardPath)
	require.NoError(t, err)
	require.Contains(t, string(cardData), "Negative purchase quantity mints gold")
	require.Contains(t, string(cardData), "PROMOTED")
	require.Contains(t, string(cardData), "hits=2")

	require.NotEmpty(t, res.Distillation.PromotedDAGNodes)
	require.Equal(t, store.HarnessGuildPipelineTooling, res.Distillation.PromotedDAGNodes[0].GuildID)
}

func TestRunPhase1IntakeDAG_MarksPreUpsertedPhase1NodesDone(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	require.NoError(t, st.SeedDefaultHarnessStudioGuilds(ctx))

	pid := domain.ProjectID("proj-preupserted-p1")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         t.TempDir(),
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))

	batchID := "batch-preupserted-p1"
	_, err := st.UpsertHarnessProductionDAGNodes(ctx, pid, batchID, []store.UpsertHarnessProductionDAGNodeInput{
		{
			ID:                "p1-intake",
			PhaseNo:           store.HarnessDAGPhaseNoIntakeDAG,
			PhaseKind:         store.HarnessDAGPhaseIntakeDAG,
			GuildID:           store.HarnessGuildHarnessMeta,
			Title:             "Studio Intake",
			TaskPrompt:        "Pre-upserted DAG intake node",
			AllowedFilesScope: ".harness/**",
			Status:            store.HarnessDAGNodePending,
		},
		{
			ID:                "p2-contract",
			PhaseNo:           store.HarnessDAGPhaseNoQualityContract,
			PhaseKind:         store.HarnessDAGPhaseQualityContract,
			GuildID:           store.HarnessGuildQAPerfRedTeam,
			Title:             "Spec QA Contract",
			TaskPrompt:        "Lock contract",
			DependsOnNodeIDs:  []string{"p1-intake"},
			AllowedFilesScope: "READ_ONLY",
			Status:            store.HarnessDAGNodePending,
		},
		{
			ID:                "p3-impl",
			PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
			PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
			GuildID:           store.HarnessGuildNetcodeBackend,
			Title:             "Implement Endpoint",
			TaskPrompt:        "Add /status endpoint",
			DependsOnNodeIDs:  []string{"p2-contract"},
			AllowedFilesScope: "main.go, main_test.go",
			Status:            store.HarnessDAGNodePending,
		},
	})
	require.NoError(t, err)

	orch := &StudioDAGOrchestrator{Store: st}
	// Pre-upserted batch run: InitialNodes is empty and IntakePlannerFn is nil.
	snap, err := orch.RunPhase1IntakeDAG(ctx, StudioDAGRunRequest{
		ProjectID: pid,
		BatchID:   batchID,
	})
	require.NoError(t, err)
	require.Len(t, snap.Nodes, 3)

	statusByID := make(map[string]string, len(snap.Nodes))
	for _, n := range snap.Nodes {
		statusByID[n.ID] = n.Status
	}
	require.Equal(t, store.HarnessDAGNodeDone, statusByID["p1-intake"], "pre-upserted Phase 1 node must be marked DONE")
	require.Equal(t, store.HarnessDAGNodePending, statusByID["p2-contract"])
	require.Equal(t, store.HarnessDAGNodePending, statusByID["p3-impl"])
	require.Equal(t, store.HarnessDAGPhaseNoQualityContract, DeriveStudioDAGCurrentPhase(snap.Nodes, false))

	// Confirm the DONE status is durably persisted in SQLite.
	persisted, err := st.GetHarnessProductionDAGNode(ctx, "p1-intake")
	require.NoError(t, err)
	require.Equal(t, store.HarnessDAGNodeDone, persisted.Status)
}
